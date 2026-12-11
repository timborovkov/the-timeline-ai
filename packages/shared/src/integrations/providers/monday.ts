import { Buffer } from 'node:buffer';

import { constantTimeEqualText } from '#src/crypto/hmac.js';
import { getEnv } from '#src/env.js';
import {
  adoptMondayAccountBudget,
  observeMondayRemaining,
  reserveMondayCall,
} from '#src/integrations/monday-budget.js';
import { NATIVE_PROVIDER_LABELS } from '#src/integrations/provider-labels.js';
import { providerFetch } from '#src/integrations/request.js';
import {
  defineResourceAccess,
  type ResourceAccessContext,
} from '#src/integrations/resource-access.js';
import { exactTargetSelections } from '#src/integrations/selection-policy.js';
import {
  attachSyncContinuations,
  ProviderAuthorizationError,
  type IntegrationEvent,
  type OAuthIntegrationProvider,
  type ObjectMapping,
  type OAuthCallbackInput,
  ProviderRateLimitError as ProviderRateLimitErrorValue,
  type ProviderRateLimitError as ProviderRateLimitErrorType,
  type ProviderResource,
  type SyncContinuation,
  type SyncContext,
  type SyncPartialFailure,
  type TargetedSyncTask,
  type WebhookSubscription,
} from '#src/integrations/types.js';

const fetch = providerFetch('monday');

// Phase 11 — Monday.com provider.
//
// Idempotency for items/subitems is by lifecycle status buckets (not
// updated_at), so same-status churn reuses the raw_event. Real status
// transitions (including returns to a prior bucket) append a revision.
// Non-status webhooks (owner/due/rename) use observed:<type>:<revision>.
// Mutable surfaces (updates, docs, board schema) include a revision
// discriminator so edits/deletes mint a new immutable raw_event. Activity
// logs stay per log.id.

const AUTH_URL = 'https://auth.monday.com/oauth2/authorize';
const TOKEN_URL = 'https://auth.monday.com/oauth2/token';
const GRAPHQL_URL = 'https://api.monday.com/v2';
const API_VERSION = '2026-10';
const SCOPES = [
  'boards:read',
  'users:read',
  'updates:read',
  'docs:read',
  'account:read',
  'webhooks:read',
  'webhooks:write',
];
const BOARD_PAGE_LIMIT = 100;
const ITEM_PAGE_LIMIT = 20;
const CONVERSATION_PAGE_LIMIT = 100;
const UPDATE_PAGES_PER_RUN = 10;
const BACKFILL_CONVERSATION_EVENT_BUDGET = 100;
const BACKFILL_SUBITEM_EVENT_BUDGET = 20;
// postgres.js rejects a statement at 65,534 bind parameters. The raw_events
// insert built by writeIntegrationEvents has nine parameterized columns per
// event. Reserve bind headroom for writer changes rather than running right at
// the protocol limit; this is an event budget for the complete board write,
// not a conversation-page limit.
const POSTGRES_JS_MAX_BIND_PARAMETERS = 65_534;
const RAW_EVENT_INSERT_BINDS_PER_EVENT = 9;
const RAW_EVENT_INSERT_BIND_HEADROOM = 1_024;
export const MONDAY_BOARD_WRITER_EVENT_BUDGET = Math.floor(
  (POSTGRES_JS_MAX_BIND_PARAMETERS - RAW_EVENT_INSERT_BIND_HEADROOM) /
    RAW_EVENT_INSERT_BINDS_PER_EVENT,
);
const DOC_PAGE_LIMIT = 100;
const BLOCK_PAGE_LIMIT = 100;
const ITEM_PAGE_CURSOR_TTL_MS = 60 * 60 * 1000;
const DOC_RECONCILIATION_INTERVAL_MS = 24 * 60 * 60 * 1000;
const ACTIVITY_PAGE_LIMIT = 100;
const ACTIVITY_OVERLAP_MS = 5 * 60_000;
const MONDAY_WEBHOOK_EVENTS = [
  'create_item',
  'change_column_value',
  'change_status_column_value',
  'change_name',
  'create_update',
  'create_subitem_update',
  'edit_update',
  'delete_update',
  'create_subitem',
  'change_subitem_column_value',
  'item_archived',
  'item_deleted',
  'item_restored',
] as const;

interface MondayTokens {
  access_token: string;
  account_id?: string;
  refresh_token?: string;
  token_type?: string;
  scope?: string;
  expires_at?: number;
}

function accountTokens(tokens: MondayTokens, externalAccountId?: string | null): MondayTokens {
  return externalAccountId ? { ...tokens, account_id: externalAccountId } : tokens;
}

interface MondayIdentity {
  id?: string;
  name?: string;
}

interface MondayAccountIdentity {
  id?: string;
  slug?: string;
}

interface MondayWorkspace {
  id?: string;
  name?: string;
}

interface MondayColumn {
  id: string;
  title?: string | null;
  type?: string | null;
}

interface MondayBoard {
  id: string;
  name: string;
  type?: string | null;
  board_kind?: string | null;
  hierarchy_type?: string | null;
  updated_at?: string;
  workspace?: MondayWorkspace | null;
  columns?: MondayColumn[];
}

interface MondayColumnValue {
  id: string;
  text?: string | null;
  type?: string;
  value?: unknown;
  persons_and_teams?: MondayPeopleEntity[];
}

interface MondayPeopleEntity {
  id?: string | number;
  kind?: string | null;
  name?: string | null;
}

interface MondayGroup {
  id?: string | number;
  title?: string | null;
}

interface MondayActivityLog {
  id: string;
  event: string;
  data?: string | null;
  created_at?: string;
  user_id?: string | null;
}

interface MondayUpdate {
  id: string;
  // monday's Update.body is String!, including on records whose rendered
  // text_body is absent. Deletion is conveyed by the webhook operation, not a
  // nullable body in a later item snapshot.
  body: string;
  text_body?: string | null;
  created_at?: string;
  updated_at?: string | null;
  creator?: { id?: string; name?: string } | null;
  replies?: MondayReply[];
}

interface MondayReply {
  id: string;
  body: string;
  text_body?: string | null;
  created_at?: string;
  updated_at?: string | null;
  creator?: { id?: string; name?: string } | null;
}

interface MondayItem {
  id: string;
  name: string;
  updated_at?: string;
  url?: string;
  board?: MondayBoard | null;
  group?: MondayGroup | null;
  creator?: { id?: string; name?: string } | null;
  parent_item?: { id?: string; name?: string; board?: MondayBoard | null } | null;
  column_values?: MondayColumnValue[];
  updates?: MondayUpdate[];
  subitems?: MondayItem[];
}

interface MondayItemsPage {
  cursor?: string | null;
  items?: MondayItem[];
}

interface MondayDocBlock {
  id: string;
  type?: string | null;
  content?: unknown;
  position?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  parent_block_id?: string | null;
}

interface MondayDoc {
  id: string;
  object_id?: string;
  name: string;
  created_at?: string;
  updated_at?: string;
  url?: string;
  relative_url?: string | null;
  doc_kind?: string;
  workspace?: MondayWorkspace | null;
  workspace_id?: string | null;
  created_by?: { id?: string; name?: string } | null;
  blocks?: MondayDocBlock[];
}

interface MondayCursor {
  history_since?: string;
  activity_since?: string | undefined;
  activity_after_id?: string | undefined;
  activity_seen_ids?: string[] | undefined;
  activity_recent_logs?: { id: string; at: string }[] | undefined;
  activity_scan_kind?: 'backfill' | 'recovery' | undefined;
  activity_scan_from?: string | undefined;
  activity_scan_to?: string | undefined;
  activity_scan_page?: number | undefined;
  activity_page_seen_ids?: string[] | undefined;
  activity_backfill_complete?: boolean | undefined;
  item_backfill_complete?: boolean | undefined;
  item_since?: string | undefined;
  item_page_cursor?: string | undefined;
  item_page_cursor_created_at?: string | undefined;
  item_page_cursor_expires_at?: string | undefined;
  doc_since?: string | undefined;
  doc_last_polled_at?: string | undefined;
  /** Last observed lifecycle bucket per Monday item id. */
  item_lifecycles?: Record<string, string> | undefined;
}

const MONDAY_ITEM_LIFECYCLE_CURSOR_CAP = 5_000;

function pruneMondayItemLifecycles(
  map: Record<string, string>,
  keepIds: ReadonlySet<string>,
): Record<string, string> {
  const entries = Object.entries(map);
  if (entries.length <= MONDAY_ITEM_LIFECYCLE_CURSOR_CAP) return map;
  const next: Record<string, string> = {};
  for (const id of keepIds) {
    const value = map[id];
    if (value) next[id] = value;
  }
  for (const [id, value] of entries.slice(-Math.floor(MONDAY_ITEM_LIFECYCLE_CURSOR_CAP / 2))) {
    next[id] = value;
  }
  return next;
}

/** Monday status columns report GraphQL/webhook type `color` (or `status`). */
function isMondayStatusColumnType(type: string | null | undefined): boolean {
  return type === 'status' || type === 'color';
}

interface MondayConversationCursor {
  history_since?: string;
  update_boundary?: MondayUpdateBoundary;
  update_page_hint?: number;
  reply_next_pages?: Record<string, number>;
  legacy_update_page?: true;
}

interface MondayUpdateBoundary {
  created_at: string;
  id: string;
}

interface MondayConversationContinuation {
  itemId: string;
  updateId?: string;
}

interface HydratedMondayConversations {
  item: MondayItem;
  cursor: MondayConversationCursor;
  continuations: MondayConversationContinuation[];
}

interface MondayConversationProgress {
  cursorKey: string;
  cursor: MondayConversationCursor;
  continuations: MondayConversationContinuation[];
  shouldPersist: boolean;
}

interface MondayGraphQLError {
  message?: string;
  extensions?: {
    code?: string;
    retry_in_seconds?: number;
  };
}

interface MondayWebhookMutationResult {
  id?: string | number | null;
  board_id?: string | number | null;
}

interface NormalizedColumn {
  id: string;
  title: string;
  type: string | null;
  text: string | null;
  value: unknown;
  assignees?: MondayAssignee[];
}

interface MondayAssignee {
  id: string;
  kind: string | null;
  name: string | null;
}

interface MondayGroupMembership {
  id: string | null;
  title: string | null;
}

interface MondayItemSemantics {
  columns: NormalizedColumn[];
  group: MondayGroupMembership | null;
  assignees: (MondayAssignee & { columnId: string; columnTitle: string })[];
}

const BOARD_FIELDS = `
  id name type board_kind hierarchy_type updated_at
  workspace { id name }
  columns { id title type }
`;

const ITEM_BOARD_FIELDS = `
  id name type board_kind hierarchy_type updated_at
  columns { id title type }
`;

const CONVERSATION_FIELDS = `
  id body text_body created_at updated_at creator { id name }
`;

// Board pages carry item shells only. Asking Monday for 100 items × 100
// updates × 100 replies materializes an unbounded response before the writer
// can apply its event budget. Conversation bodies are hydrated per item below.
const ITEM_SHELL_FIELDS = `
  id name updated_at url
  group { id title }
  creator { id name }
  parent_item { id name board { ${ITEM_BOARD_FIELDS} } }
  column_values {
      id text type value
      ... on PeopleValue { persons_and_teams { id kind } }
    }
  subitems {
    id name updated_at url
    group { id title }
    board { ${ITEM_BOARD_FIELDS} }
    creator { id name }
    parent_item { id name }
    column_values {
      id text type value
      ... on PeopleValue { persons_and_teams { id kind } }
    }
  }
`;

const TARGETED_ITEM_FIELDS = `
  id name updated_at url
  group { id title }
  creator { id name }
  parent_item { id name board { ${ITEM_BOARD_FIELDS} } }
  column_values {
    id text type value
    ... on PeopleValue { persons_and_teams { id kind } }
  }
`;

const TARGETED_UPDATE_ITEM_FIELDS = `
  ${TARGETED_ITEM_FIELDS}
  updates(ids: $updateIds) { ${CONVERSATION_FIELDS} }
`;

function buildAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(AUTH_URL);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', SCOPES.join(' '));
  url.searchParams.set('state', input.state);
  return url.toString();
}

async function postForm(
  url: string,
  body: Record<string, string>,
): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new ProviderAuthorizationError('monday');
  if (!res.ok) throw new Error(`Monday token request failed: HTTP ${String(res.status)}`);
  return parseMondayJson(text);
}

function parseMondayJson(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    /* Provider bodies can contain credentials or customer content. */
  }
  throw new Error('Monday response is invalid');
}

function safeMondayGraphqlError(errors: MondayGraphQLError[]): Error {
  const messages = errors.map((error) => error.message).join('\n');
  // Fixed strings preserve the existing recovery branches without retaining provider text.
  if (isMondayUnauthorizedFieldError(new Error(messages)))
    return new Error('Monday Unauthorized field or type');
  if (
    /missing required scopes/i.test(messages) ||
    errors.some((error) => error.extensions?.code === 'missingRequiredPermissions')
  )
    return new ProviderAuthorizationError('monday');
  if (/creating webhook on subitems board isn't allowed/i.test(messages))
    return new Error("Monday creating webhook on subitems board isn't allowed");
  if (isMondayCursorError(new Error(messages)))
    return new Error('Monday cursor expired or invalid');
  if (/access (?:was )?revoked/i.test(messages)) return new Error('Monday access revoked');
  return new Error('Monday GraphQL returned errors');
}

async function gql<T>(
  tokens: MondayTokens,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  if (process.env.NODE_ENV !== 'test') {
    await reserveMondayCall(tokens.account_id, tokens.access_token);
  }
  const res = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      authorization: tokens.access_token,
      'api-version': API_VERSION,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });
  const text = await res.text();
  if (process.env.NODE_ENV !== 'test') {
    await observeMondayRemaining(tokens.account_id, tokens.access_token, res.headers);
  }
  const httpRateLimit = mondayRateLimitError(res, text);
  if (httpRateLimit) throw httpRateLimit;
  if (res.status === 401 || res.status === 403) throw new ProviderAuthorizationError('monday');
  if (!res.ok) throw new Error(`Monday GraphQL request failed: HTTP ${String(res.status)}`);
  const json = parseMondayJson(text) as { data?: T; errors?: MondayGraphQLError[] };
  if (json.errors?.length) {
    const gqlRateLimit = mondayRateLimitError(res, text, json.errors);
    if (gqlRateLimit) throw gqlRateLimit;
    if (
      json.errors.some((error) =>
        /^(UNAUTHORIZED|FORBIDDEN|AUTHENTICATION_ERROR|AuthorizationException|UserUnauthorizedException|InvalidTokenException)$/i.test(
          error.extensions?.code ?? '',
        ),
      )
    )
      throw new ProviderAuthorizationError('monday');
    throw safeMondayGraphqlError(json.errors);
  }
  if (!json.data) throw new Error('Monday GraphQL returned no data');
  return json.data;
}

function mondayRateLimitError(
  res: Response,
  body: string,
  errors?: MondayGraphQLError[],
): ProviderRateLimitErrorType | null {
  const parsedErrors = errors ?? parseMondayErrors(body);
  const limitError = parsedErrors.find((error) => {
    const code = error.extensions?.code ?? '';
    return (
      /LIMIT|RATE|COMPLEXITY|CONCURRENCY/i.test(code) ||
      /limit|rate|complexity|concurrency/i.test(error.message ?? '')
    );
  });
  if (!limitError && res.status !== 429) return null;

  const retryAfter =
    positiveNumber(limitError?.extensions?.retry_in_seconds) ??
    parsePositiveInt(res.headers.get('retry-after')) ??
    parseRateLimitWaitSeconds(res.headers.get('ratelimit')) ??
    60;
  const retryAt = new Date(Date.now() + retryAfter * 1000);
  const rawCode = limitError?.extensions?.code ?? '';
  const code =
    /^(DAILY_LIMIT_EXCEEDED|MINUTE_LIMIT_EXCEEDED|COMPLEXITY_BUDGET_EXHAUSTED|CONCURRENCY_LIMIT_EXCEEDED|IP_RATE_LIMIT_EXCEEDED)$/i.test(
      rawCode,
    )
      ? rawCode.toUpperCase()
      : res.status === 429
        ? 'HTTP_429'
        : 'LIMIT_EXCEEDED';
  return new ProviderRateLimitErrorValue({
    provider: 'monday',
    retryAt,
    retryAfterSeconds: retryAfter,
    scope: mondayLimitScope(rawCode, limitError?.message),
    reason: code.toLowerCase(),
    message: `monday_rate_limited: Monday API ${code}; retry after ${retryAt.toISOString()}`,
  });
}

function parseMondayErrors(body: string): MondayGraphQLError[] {
  try {
    const parsed = JSON.parse(body) as { errors?: MondayGraphQLError[] };
    return Array.isArray(parsed.errors) ? parsed.errors : [];
  } catch {
    return [];
  }
}

function positiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
}

function parsePositiveInt(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseRateLimitWaitSeconds(value: string | null): number | null {
  if (!value) return null;
  const waitMatch = /(?:^|[,\s])t=(\d+)/i.exec(value);
  if (waitMatch?.[1]) return parsePositiveInt(waitMatch[1]);
  const resetMatch = /(?:^|[,\s])reset=(\d+)/i.exec(value);
  if (!resetMatch?.[1]) return null;
  const reset = parsePositiveInt(resetMatch[1]);
  if (!reset) return null;
  return reset > 1_000_000_000 ? Math.max(1, reset - Math.floor(Date.now() / 1000)) : reset;
}

function mondayLimitScope(code: string, message = ''): string {
  const value = `${code} ${message}`.toLowerCase();
  if (value.includes('daily')) return 'daily';
  if (value.includes('minute')) return 'minute';
  if (value.includes('complexity')) return 'complexity';
  if (value.includes('concurrency')) return 'concurrency';
  if (value.includes('ip')) return 'ip';
  return 'requests';
}

function isMondayUnauthorizedFieldError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    /Unauthorized field or type/i.test(error.message) ||
    /Unauthorized to load field ['"]?Query\.boards\.workspace['"]?.*missing required scopes/i.test(
      error.message,
    )
  );
}

async function fetchViewerIdentity(tokens: MondayTokens): Promise<MondayIdentity | null> {
  try {
    const data = await gql<{ me?: MondayIdentity }>(tokens, 'query { me { id name } }');
    return data.me ?? null;
  } catch (error) {
    if (!isMondayUnauthorizedFieldError(error)) throw error;
    return null;
  }
}

async function fetchAccountIdentity(tokens: MondayTokens): Promise<MondayAccountIdentity | null> {
  try {
    const data = await gql<{ account?: MondayAccountIdentity }>(
      tokens,
      'query { account { id slug } }',
    );
    return data.account ?? null;
  } catch (error) {
    if (!isMondayUnauthorizedFieldError(error)) throw error;
    return null;
  }
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function tokenExpiry(body: Record<string, unknown>): number | null {
  const expiresIn = numberValue(body.expires_in);
  return expiresIn ? Date.now() + expiresIn * 1000 : null;
}

function tokenFromBody(body: Record<string, unknown>, previous?: MondayTokens): MondayTokens {
  const access = stringValue(body.access_token);
  if (!access) throw new Error('Monday token exchange returned no access_token');
  const refreshToken =
    stringValue(body.refresh_token) ?? stringValue(body.refreshToken) ?? previous?.refresh_token;
  const tokenType = stringValue(body.token_type) ?? previous?.token_type;
  const scope = stringValue(body.scope) ?? previous?.scope;
  const accountId = stringValue(body.account_id) ?? previous?.account_id;
  const expiresAt = tokenExpiry(body);
  return {
    access_token: access,
    ...(accountId ? { account_id: accountId } : {}),
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
    ...(tokenType ? { token_type: tokenType } : {}),
    ...(scope ? { scope } : {}),
    ...(expiresAt ? { expires_at: expiresAt } : {}),
  };
}

async function refreshAccessToken(tokens: MondayTokens): Promise<MondayTokens> {
  const env = getEnv();
  if (!tokens.refresh_token || !env.MONDAY_CLIENT_ID || !env.MONDAY_CLIENT_SECRET) {
    return tokens;
  }
  const body = await postForm(TOKEN_URL, {
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
    client_id: env.MONDAY_CLIENT_ID,
    client_secret: env.MONDAY_CLIENT_SECRET,
  });
  return tokenFromBody(body, tokens);
}

async function ensureAccessToken(
  tokens: MondayTokens,
  ctx?: ResourceAccessContext,
): Promise<MondayTokens> {
  const shouldRefresh =
    Boolean(tokens.refresh_token) &&
    (!tokens.expires_at || tokens.expires_at <= Date.now() + 60_000);
  if (!shouldRefresh) return tokens;
  if (ctx?.refreshTokens)
    return (await ctx.refreshTokens(async (current) => ({
      ...(await ensureAccessToken(current as unknown as MondayTokens)),
    }))) as unknown as MondayTokens;
  const refreshed = await refreshAccessToken(tokens);
  if (
    ctx &&
    (refreshed.access_token !== tokens.access_token ||
      refreshed.refresh_token !== tokens.refresh_token ||
      refreshed.expires_at !== tokens.expires_at)
  ) {
    await ctx.persistTokens(refreshed as unknown as Record<string, unknown>);
  }
  return refreshed;
}

function dateValue(value: unknown, fallback = new Date()): Date {
  if (typeof value === 'string' && /^\d{17}$/.test(value)) {
    const millis = Math.round(Number(value) / 10_000);
    return new Date(millis);
  }
  const date = typeof value === 'string' || typeof value === 'number' ? new Date(value) : fallback;
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function parseActivityData(data?: string | null): Record<string, unknown> {
  if (!data) return {};
  try {
    const parsed = JSON.parse(data) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { raw: data };
  }
}

function mondayStatus(text?: string | null): NonNullable<ObjectMapping['status']> {
  const value = text?.startsWith('{') ? parseActivityData(text) : null;
  const label = value && typeof value === 'object' && 'label' in value ? value.label : null;
  const statusText =
    typeof label === 'string'
      ? label
      : label && typeof label === 'object' && 'text' in label && typeof label.text === 'string'
        ? label.text
        : text;
  const lowered = statusText?.trim().toLowerCase() ?? '';
  if (['done', 'complete', 'completed', 'won', 'closed won'].includes(lowered)) {
    return 'done';
  }
  if (lowered.includes('working') || lowered.includes('progress') || lowered.includes('active')) {
    return 'in_progress';
  }
  if (lowered.includes('cancel') || lowered.includes('lost')) return 'cancelled';
  return 'open';
}

function actor(
  input?: { id?: string; name?: string } | null,
): { externalId?: string; name?: string } | null {
  if (!input) return null;
  return {
    ...(input.id ? { externalId: input.id } : {}),
    ...(input.name ? { name: input.name } : {}),
  };
}

function boardMetadata(board: MondayBoard): Record<string, unknown> {
  return {
    monday_board_id: board.id,
    monday_parent_board_id: board.id,
    monday_board_name: board.name,
    monday_board_type: board.type ?? null,
    monday_board_kind: board.board_kind ?? null,
    monday_board_hierarchy_type: board.hierarchy_type ?? null,
    monday_hierarchy_type: board.hierarchy_type ?? 'classic',
    monday_workspace_id: board.workspace?.id ?? null,
    monday_workspace_name: board.workspace?.name ?? null,
  };
}

function mondayPeopleEntities(value: unknown): MondayPeopleEntity[] {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  const record = recordValue(parsed);
  const entities = record?.personsAndTeams ?? record?.persons_and_teams;
  if (!Array.isArray(entities)) return [];
  return entities.flatMap((entity) => {
    const item = recordValue(entity);
    const id = mondayIdValue(item?.id);
    return id
      ? [
          {
            id,
            kind: stringValue(item?.kind) ?? null,
            name: stringValue(item?.name),
          },
        ]
      : [];
  });
}

function isMondayPeopleColumnType(type: string | null | undefined): boolean {
  return type === 'people' || type === 'person' || type === 'team';
}

function mondayColumnAssignees(
  column: MondayColumnValue,
  columnType: string | null,
): MondayAssignee[] {
  const entities = column.persons_and_teams?.length
    ? column.persons_and_teams
    : mondayPeopleEntities(column.value);
  const legacyKind = columnType === 'person' || columnType === 'team' ? columnType : null;
  const assignees = entities.flatMap((entity) => {
    const id = mondayIdValue(entity.id);
    return id
      ? [
          {
            id,
            kind: stringValue(entity.kind)?.toLowerCase() ?? legacyKind,
            name: stringValue(entity.name),
          },
        ]
      : [];
  });
  return [
    ...new Map(
      assignees.map((assignee) => [`${assignee.kind ?? ''}:${assignee.id}`, assignee]),
    ).values(),
  ];
}

function normalizedColumns(board: MondayBoard, item: MondayItem): NormalizedColumn[] {
  const schemaById = new Map((board.columns ?? []).map((column) => [column.id, column]));
  return (item.column_values ?? []).map((column) => {
    const schema = schemaById.get(column.id);
    const type = column.type ?? schema?.type ?? null;
    const assignees = isMondayPeopleColumnType(type) ? mondayColumnAssignees(column, type) : [];
    return {
      id: column.id,
      title: schema?.title ?? column.id,
      type,
      text: column.text ?? null,
      value: column.value ?? null,
      ...(assignees.length ? { assignees } : {}),
    };
  });
}

function mondayGroupMembership(item: MondayItem): MondayGroupMembership | null {
  const id = mondayIdValue(item.group?.id);
  const title = stringValue(item.group?.title);
  return id || title ? { id, title } : null;
}

function mondayItemSemantics(board: MondayBoard, item: MondayItem): MondayItemSemantics {
  const columns = normalizedColumns(board, item);
  return {
    columns,
    group: mondayGroupMembership(item),
    assignees: columns.flatMap((column) =>
      (column.assignees ?? []).map((assignee) => ({
        ...assignee,
        columnId: column.id,
        columnTitle: column.title,
      })),
    ),
  };
}

function mondayItemSemanticMetadata(semantics: MondayItemSemantics): Record<string, unknown> {
  return {
    ...(semantics.group ? { monday_group: semantics.group } : {}),
    ...(semantics.assignees.length ? { monday_assignees: semantics.assignees } : {}),
  };
}

function mondayColumnDisplayValue(column: NormalizedColumn): string | null {
  if (column.text) return column.text;
  if (!isMondayPeopleColumnType(column.type) || !column.assignees?.length) return null;
  return column.assignees
    .map((assignee) => assignee.name ?? `${assignee.kind ?? 'member'} ${assignee.id}`)
    .join(', ');
}

function isSemanticallyImportantMondayColumn(column: NormalizedColumn): boolean {
  if (
    isMondayStatusColumnType(column.type) ||
    column.type === 'date' ||
    column.type === 'priority' ||
    isMondayPeopleColumnType(column.type)
  ) {
    return true;
  }
  return /\b(?:owner|assignee|due(?: date)?|deadline|priority|group)\b/iu.test(column.title);
}

function mondayItemColumnLines(columns: NormalizedColumn[]): string[] {
  const textualColumns = columns.flatMap((column) => {
    const value = mondayColumnDisplayValue(column);
    return value ? [{ column, value }] : [];
  });
  const importantColumns = textualColumns.filter(({ column }) =>
    isSemanticallyImportantMondayColumn(column),
  );
  const genericColumns = textualColumns
    .filter(({ column }) => !isSemanticallyImportantMondayColumn(column))
    .slice(0, 12);
  return [...importantColumns, ...genericColumns].map(
    ({ column, value }) =>
      `${isMondayStatusColumnType(column.type) ? 'Status' : column.title}: ${value}`,
  );
}

function mondayRecordMap(
  board: MondayBoard,
  item: MondayItem,
  kind: 'item' | 'subitem',
  itemBoard: MondayBoard = board,
  hierarchyDepth = kind === 'subitem' ? 1 : 0,
): ObjectMapping {
  const semantics = mondayItemSemantics(itemBoard, item);
  const status = semantics.columns.find((column) => isMondayStatusColumnType(column.type));
  const parent = item.parent_item;
  return {
    type: 'task',
    canonicalName: `Monday ${kind} ${item.id}: ${item.name}`,
    displayTitle: item.name,
    externalId: item.id,
    status: mondayStatus(status?.text),
    aliases: [item.id, `monday:${item.id}`],
    ...(item.url ? { url: item.url } : {}),
    metadata: {
      monday_record_kind: kind,
      ...boardMetadata(board),
      monday_item_board_id: itemBoard.id,
      monday_item_board_name: itemBoard.name,
      monday_item_id: item.id,
      monday_item_name: item.name,
      monday_parent_item_id: parent?.id ?? null,
      monday_parent_item_name: parent?.name ?? null,
      monday_hierarchy_depth: hierarchyDepth,
      ...mondayItemSemanticMetadata(semantics),
      monday_columns: semantics.columns,
    },
  };
}

function boardSchemaEvent(board: MondayBoard): IntegrationEvent {
  const occurredAt = dateValue(board.updated_at);
  return {
    dedupKey: `monday:board-schema:${board.id}:${occurredAt.toISOString()}`,
    provider: 'monday',
    externalObjectId: board.id,
    eventType: 'board.schema',
    occurredAt,
    contentText: [
      `Monday board schema: ${board.name}`,
      ...(board.columns ?? []).map(
        (column) => `Column: ${column.title ?? column.id} (${column.type ?? 'unknown'})`,
      ),
    ].join('\n'),
    extra: { ...boardMetadata(board), columns: board.columns ?? [] },
    objectMap: {
      type: 'other',
      canonicalName: `Monday board ${board.id}: ${board.name}`,
      displayTitle: board.name,
      externalId: `board:${board.id}`,
      metadata: {
        monday_record_kind: 'board',
        ...boardMetadata(board),
        columns: board.columns ?? [],
      },
    },
  };
}

function activityEvent(board: MondayBoard, log: MondayActivityLog): IntegrationEvent {
  const data = parseActivityData(log.data);
  const itemId = stringValue(data.pulse_id) ?? stringValue(data.item_id) ?? `${board.id}:${log.id}`;
  const itemName = stringValue(data.pulse_name) ?? stringValue(data.item_name);
  const columnTitle = stringValue(data.column_title) ?? stringValue(data.column_id);
  const occurredAt = dateValue(log.created_at);
  const eventType =
    log.event === 'create_pulse'
      ? 'item.created'
      : log.event.includes('status')
        ? 'status.changed'
        : log.event.includes('person')
          ? 'owner.changed'
          : 'item.updated';
  const title = itemName ?? `Monday record ${itemId}`;
  return {
    dedupKey: `monday:activity:${board.id}:${log.id}`,
    provider: 'monday',
    externalObjectId: itemId,
    externalEventId: log.id,
    eventType,
    occurredAt,
    actor: log.user_id ? { externalId: log.user_id } : null,
    contentText: [
      `Monday ${eventType.replace('.', ' ')} on ${board.name}: ${title}`,
      columnTitle ? `Column: ${columnTitle}` : null,
      stringValue(data.value) ? `Value: ${stringValue(data.value)}` : null,
    ]
      .filter(Boolean)
      .join('\n'),
    extra: {
      ...boardMetadata(board),
      monday_item_id: itemId,
      monday_activity_event: log.event,
      monday_activity_data: data,
    },
    objectMap: {
      type: 'task',
      canonicalName: `Monday record ${itemId}: ${title}`,
      displayTitle: title,
      externalId: itemId,
      status: mondayStatus(stringValue(data.value)),
      aliases: [itemId, `monday:${itemId}`],
      metadata: {
        monday_record_kind: 'activity-record',
        ...boardMetadata(board),
        monday_item_id: itemId,
      },
    },
  };
}

function itemEvent(
  board: MondayBoard,
  item: MondayItem,
  kind: 'item' | 'subitem',
  itemBoard: MondayBoard = board,
  hierarchyDepth = kind === 'subitem' ? 1 : 0,
  previousLifecycle: string | null = null,
): IntegrationEvent {
  const occurredAt = dateValue(item.updated_at);
  const semantics = mondayItemSemantics(itemBoard, item);
  const status = mondayStatus(
    semantics.columns.find((column) => isMondayStatusColumnType(column.type))?.text,
  );
  const transitioned = previousLifecycle !== null && previousLifecycle !== status;
  return {
    dedupKey: transitioned
      ? `monday:${kind}:${board.id}:${item.id}:${status}:${occurredAt.toISOString()}`
      : `monday:${kind}:${board.id}:${item.id}:${status}`,
    provider: 'monday',
    signalClass: 'captured_work',
    externalObjectId: item.id,
    eventType: kind === 'subitem' ? 'subitem.updated' : 'item.updated',
    occurredAt,
    actor: actor(item.creator),
    contentText: [
      `Monday ${kind} updated on ${board.name}: ${item.name}`,
      item.parent_item?.name ? `Parent: ${item.parent_item.name}` : null,
      semantics.group ? `Group: ${semantics.group.title ?? semantics.group.id}` : null,
      ...mondayItemColumnLines(semantics.columns),
    ]
      .filter(Boolean)
      .join('\n'),
    extra: {
      ...boardMetadata(board),
      monday_item_board_id: itemBoard.id,
      monday_item_board_name: itemBoard.name,
      monday_item_id: item.id,
      monday_parent_item_id: item.parent_item?.id ?? null,
      monday_hierarchy_depth: hierarchyDepth,
      external_url: item.url ?? null,
      ...mondayItemSemanticMetadata(semantics),
      columns: semantics.columns,
    },
    objectMap: mondayRecordMap(board, item, kind, itemBoard, hierarchyDepth),
  };
}

function updateEvent(
  board: MondayBoard,
  item: MondayItem,
  update: MondayUpdate,
  kind: 'item' | 'subitem',
  itemBoard: MondayBoard = board,
  hierarchyDepth = kind === 'subitem' ? 1 : 0,
): IntegrationEvent {
  const operation = mondayConversationOperationForRecord(update);
  const occurredAt = dateValue(update.updated_at ?? update.created_at);
  const body = mondayConversationText(update);
  return {
    dedupKey: `monday:update:${item.id}:${update.id}:${occurredAt.toISOString()}`,
    provider: 'monday',
    signalClass: 'finding',
    externalObjectId: item.id,
    externalEventId: update.id,
    eventType: `update.${operation}`,
    occurredAt,
    actor: actor(update.creator),
    contentText: [`Monday update on ${item.name}`, body].filter(Boolean).join(': '),
    extra: {
      ...boardMetadata(board),
      monday_item_board_id: itemBoard.id,
      monday_item_board_name: itemBoard.name,
      monday_item_id: item.id,
      monday_item_name: item.name,
      monday_record_kind: kind,
      monday_parent_item_id: item.parent_item?.id ?? null,
      monday_parent_item_name: item.parent_item?.name ?? null,
      monday_hierarchy_depth: hierarchyDepth,
      monday_update_id: update.id,
      monday_parent_update_id: null,
      monday_conversation_kind: 'update',
      monday_conversation_operation: operation,
      external_url: item.url ?? null,
      ...mondayConversationMetadata(update),
    },
    objectMap: mondayRecordMap(board, item, kind, itemBoard, hierarchyDepth),
  };
}

function replyEvent(
  board: MondayBoard,
  item: MondayItem,
  update: MondayUpdate,
  reply: MondayReply,
  kind: 'item' | 'subitem',
  itemBoard: MondayBoard = board,
  hierarchyDepth = kind === 'subitem' ? 1 : 0,
): IntegrationEvent {
  const operation = mondayConversationOperationForRecord(reply);
  const occurredAt = dateValue(reply.updated_at ?? reply.created_at);
  const body = mondayConversationText(reply);
  return {
    dedupKey: `monday:reply:${item.id}:${update.id}:${reply.id}:${occurredAt.toISOString()}`,
    provider: 'monday',
    externalObjectId: item.id,
    externalEventId: reply.id,
    eventType: `reply.${operation}`,
    occurredAt,
    actor: actor(reply.creator),
    contentText: [`Monday reply on ${item.name} to update ${update.id}`, body]
      .filter(Boolean)
      .join(': '),
    extra: {
      ...boardMetadata(board),
      monday_item_board_id: itemBoard.id,
      monday_item_board_name: itemBoard.name,
      monday_item_id: item.id,
      monday_item_name: item.name,
      monday_record_kind: kind,
      monday_parent_item_id: item.parent_item?.id ?? null,
      monday_parent_item_name: item.parent_item?.name ?? null,
      monday_hierarchy_depth: hierarchyDepth,
      monday_update_id: update.id,
      monday_reply_id: reply.id,
      monday_parent_update_id: update.id,
      monday_conversation_kind: 'reply',
      monday_conversation_operation: operation,
      external_url: item.url ?? null,
      ...mondayConversationMetadata(reply),
    },
    objectMap: mondayRecordMap(board, item, kind, itemBoard, hierarchyDepth),
  };
}

function mondayConversationMetadata(input: {
  body: string;
  text_body?: string | null;
  created_at?: string;
  updated_at?: string | null;
  creator?: { id?: string; name?: string } | null;
}): Record<string, string | null> {
  return {
    monday_conversation_body: input.body,
    monday_conversation_text_body: input.text_body ?? null,
    monday_conversation_created_at: input.created_at ?? null,
    monday_conversation_updated_at: input.updated_at ?? null,
    monday_conversation_author_id: input.creator?.id ?? null,
    monday_conversation_author_name: input.creator?.name ?? null,
  };
}

function mondayConversationText(input: { body: string; text_body?: string | null }): string | null {
  const textBody = stringValue(input.text_body);
  if (textBody) return textBody;
  const body = stringValue(input.body);
  if (!body) return null;
  return mondayHtmlToText(body) || null;
}

function mondayConversationOperationForRecord(input: {
  created_at?: string;
  updated_at?: string | null;
}): 'observed' | 'created' | 'updated' {
  if (!input.created_at || !input.updated_at) return 'observed';
  const createdAt = new Date(input.created_at);
  const updatedAt = new Date(input.updated_at);
  if (Number.isNaN(createdAt.getTime()) || Number.isNaN(updatedAt.getTime())) return 'observed';
  if (updatedAt.getTime() === createdAt.getTime()) return 'created';
  return updatedAt.getTime() > createdAt.getTime() ? 'updated' : 'observed';
}

function mondayHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function docTextFromBlocks(blocks: MondayDocBlock[] | undefined): string {
  if (!blocks?.length) return '';
  return blocks
    .map((block) => {
      const content = block.content;
      if (typeof content === 'string') return content;
      return JSON.stringify(content ?? {});
    })
    .join('\n');
}

function docMarkdown(doc: MondayDoc): string {
  return [`# ${doc.name}`, '', docTextFromBlocks(doc.blocks)].filter(Boolean).join('\n');
}

function docEvent(doc: MondayDoc): IntegrationEvent {
  const occurredAt = dateValue(doc.updated_at ?? doc.created_at);
  const text = docTextFromBlocks(doc.blocks);
  return {
    dedupKey: `monday:doc:${doc.id}:${occurredAt.toISOString()}`,
    provider: 'monday',
    externalObjectId: doc.id,
    eventType: 'doc.updated',
    occurredAt,
    actor: actor(doc.created_by),
    contentText: [`Monday doc updated: ${doc.name}`, text].filter(Boolean).join('\n'),
    extra: {
      monday_doc_id: doc.id,
      monday_doc_object_id: doc.object_id ?? null,
      monday_workspace_id: doc.workspace_id ?? doc.workspace?.id ?? null,
      monday_workspace_name: doc.workspace?.name ?? null,
      external_url: doc.url ?? null,
      doc_kind: doc.doc_kind ?? null,
      blocks: doc.blocks ?? [],
    },
    objectMap: {
      type: 'document',
      canonicalName: `Monday doc ${doc.id}: ${doc.name}`,
      displayTitle: doc.name,
      externalId: `doc:${doc.id}`,
      ...(doc.url ? { url: doc.url } : {}),
      metadata: {
        monday_record_kind: 'doc',
        monday_doc_id: doc.id,
        monday_doc_object_id: doc.object_id ?? null,
        monday_workspace_id: doc.workspace_id ?? doc.workspace?.id ?? null,
        monday_workspace_name: doc.workspace?.name ?? null,
      },
    },
  };
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function mondayWebhookTextValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.trim() ? value : null;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function mondayIdValue(value: unknown): string | null {
  return stringValue(value) ?? (numberValue(value) !== null ? String(numberValue(value)) : null);
}

function mondayWebhookOccurredAt(event: Record<string, unknown>): Date {
  const triggerTime = stringValue(event.triggerTime);
  if (triggerTime) return dateValue(triggerTime);
  const changedAt = numberValue(event.changedAt);
  if (changedAt) return new Date(changedAt * 1000);
  return new Date();
}

function mondayWebhookEventType(rawType: string, isSubitem = false, isReply = false): string {
  if (rawType === 'create_pulse' || rawType === 'create_item') {
    return isSubitem ? 'subitem.created' : 'item.created';
  }
  if (rawType === 'create_update' || rawType === 'create_subitem_update') {
    return isReply ? 'reply.created' : 'update.created';
  }
  if (rawType === 'edit_update') return isReply ? 'reply.updated' : 'update.updated';
  if (rawType === 'delete_update') return isReply ? 'reply.deleted' : 'update.deleted';
  if (rawType === 'create_subitem') return 'subitem.created';
  if (rawType.includes('status')) return 'status.changed';
  if (rawType.includes('column')) return 'column.changed';
  if (rawType === 'change_name') return 'item.renamed';
  if (rawType === 'item_archived') return 'item.archived';
  if (rawType === 'item_deleted') return 'item.deleted';
  if (rawType === 'item_restored') return 'item.restored';
  return rawType || 'item.updated';
}

/**
 * Only status-column webhooks should derive lifecycle buckets from `value`.
 * Owner/priority/date/rename payloads often stringify to text that
 * `mondayStatus` misreads as `open`, which would mint the wrong dedup key
 * and overwrite artifact status during reconciliation.
 *
 * Monday status columns report `columnType: "color"` in webhook payloads
 * (fixtures + docs); custom ids/titles like `phase`/`Phase` still count.
 */
function isMondayStatusColumnWebhook(event: Record<string, unknown>): boolean {
  const rawType = stringValue(event.type) ?? '';
  if (rawType.includes('status')) return true;
  const columnType = stringValue(event.columnType);
  if (isMondayStatusColumnType(columnType)) return true;
  const columnId = stringValue(event.columnId);
  if (columnId && /^status\b/i.test(columnId)) return true;
  const columnTitle = stringValue(event.columnTitle);
  return Boolean(columnTitle && /\bstatus\b/i.test(columnTitle));
}

function mondayWebhookLifecycleStatus(
  event: Record<string, unknown>,
  rawType: string,
  valueText: string | null,
): NonNullable<ObjectMapping['status']> | null {
  if (rawType === 'item_deleted' || rawType === 'item_archived') return 'cancelled';
  if (rawType === 'item_restored') return 'open';
  if (isMondayStatusColumnWebhook(event)) return mondayStatus(valueText);
  if (rawType === 'create_pulse' || rawType === 'create_item' || rawType === 'create_subitem') {
    return 'open';
  }
  return null;
}

/** Dedup bucket for item webhooks — archive/delete stay distinct from open. */
function mondayWebhookLifecycleBucket(
  event: Record<string, unknown>,
  rawType: string,
  valueText: string | null,
): string {
  if (rawType === 'item_deleted') return 'deleted';
  if (rawType === 'item_archived') return 'archived';
  return mondayWebhookLifecycleStatus(event, rawType, valueText) ?? 'observed';
}

function mondayWebhookUpdateDedupKey(input: {
  itemId: string;
  updateId: string;
  rawType: string;
  triggerUuid: string | null;
  occurredAt: Date;
}): string {
  const revision = input.triggerUuid ?? input.occurredAt.toISOString();
  return `monday:update:${input.itemId}:${input.updateId}:${input.rawType}:${revision}`;
}

/**
 * Non-lifecycle item webhooks (owner/due/rename/…) use an observed revision key
 * so each change mints a new immutable raw_event. Duplicate deliveries reuse the
 * same triggerUuid (or occurredAt fallback). Status/archive/create stay on
 * lifecycle buckets; when previousValue shows a real status transition the key
 * gains a revision so open→done→open does not collide with the first open.
 */
function mondayWebhookItemDedupKey(input: {
  kind: 'item' | 'subitem';
  boardId: string;
  itemId: string;
  lifecycleBucket: string;
  previousLifecycleBucket: string | null;
  rawType: string;
  triggerUuid: string | null;
  occurredAt: Date;
}): string {
  const revision = input.triggerUuid ?? input.occurredAt.toISOString();
  if (input.lifecycleBucket === 'observed') {
    return `monday:${input.kind}:${input.boardId}:${input.itemId}:observed:${input.rawType}:${revision}`;
  }
  if (input.previousLifecycleBucket && input.previousLifecycleBucket !== input.lifecycleBucket) {
    return `monday:${input.kind}:${input.boardId}:${input.itemId}:${input.lifecycleBucket}:${revision}`;
  }
  return `monday:${input.kind}:${input.boardId}:${input.itemId}:${input.lifecycleBucket}`;
}

function mondayWebhookEvent(payload: unknown): IntegrationEvent[] {
  const event = recordValue(recordValue(payload)?.event);
  if (!event) return [];
  const itemBoardId = mondayIdValue(event.boardId);
  if (!itemBoardId) return [];
  const parentBoardId = mondayIdValue(event.parentItemBoardId);
  const boardId = parentBoardId ?? itemBoardId;
  const parentItemId = mondayIdValue(event.parentItemId);
  const rawType = stringValue(event.type) ?? 'item.updated';
  const isSubitem = parentBoardId !== null || parentItemId !== null || rawType.includes('subitem');
  const replyId = mondayIdValue(event.replyId);
  const eventType = mondayWebhookEventType(rawType, isSubitem, Boolean(replyId));
  const itemId =
    mondayIdValue(event.pulseId) ??
    mondayIdValue(event.itemId) ??
    mondayIdValue(event.parentItemId) ??
    boardId;
  const itemName = stringValue(event.pulseName) ?? stringValue(event.itemName);
  const updateId = mondayIdValue(event.updateId);
  const subscriptionId = mondayIdValue(event.subscriptionId);
  const triggerUuid = stringValue(event.triggerUuid);
  const occurredAt = mondayWebhookOccurredAt(event);
  const columnTitle = stringValue(event.columnTitle) ?? stringValue(event.columnId);
  const valueText = mondayWebhookTextValue(event.value);
  const previousValueText = mondayWebhookTextValue(event.previousValue);
  const title = itemName ?? `Monday item ${itemId}`;
  const status = mondayWebhookLifecycleStatus(event, rawType, valueText);
  const previousLifecycleBucket =
    isMondayStatusColumnWebhook(event) && previousValueText
      ? mondayStatus(previousValueText)
      : null;
  const kind = isSubitem ? 'subitem' : 'item';
  const isUpdateEvent =
    updateId !== null &&
    (rawType === 'create_update' ||
      rawType === 'edit_update' ||
      rawType === 'delete_update' ||
      eventType.startsWith('update.'));
  const lifecycleBucket = mondayWebhookLifecycleBucket(event, rawType, valueText);
  return [
    {
      dedupKey:
        isUpdateEvent && updateId
          ? mondayWebhookUpdateDedupKey({
              itemId,
              updateId,
              rawType,
              triggerUuid,
              occurredAt,
            })
          : mondayWebhookItemDedupKey({
              kind,
              boardId,
              itemId,
              lifecycleBucket,
              previousLifecycleBucket,
              rawType,
              triggerUuid,
              occurredAt,
            }),
      provider: 'monday',
      externalObjectId: updateId ? `${itemId}:update:${updateId}` : itemId,
      externalEventId: triggerUuid ?? updateId ?? subscriptionId ?? null,
      eventType,
      occurredAt,
      actor: mondayIdValue(event.userId) ? { externalId: mondayIdValue(event.userId) ?? '' } : null,
      contentText: [
        `Monday ${eventType.replace('.', ' ')} on board ${boardId}: ${title}`,
        columnTitle ? `Column: ${columnTitle}` : null,
        valueText ? `Value: ${valueText}` : null,
        previousValueText ? `Previous: ${previousValueText}` : null,
      ]
        .filter(Boolean)
        .join('\n'),
      extra: {
        monday_board_id: boardId,
        monday_parent_board_id: boardId,
        monday_item_board_id: itemBoardId,
        monday_item_id: itemId,
        monday_parent_item_id: parentItemId,
        monday_hierarchy_depth: isSubitem ? 1 : 0,
        monday_update_id: updateId ?? null,
        monday_reply_id: replyId ?? null,
        monday_webhook_type: rawType,
        monday_subscription_id: subscriptionId ?? null,
        monday_trigger_uuid: triggerUuid ?? null,
        monday_column_id: stringValue(event.columnId),
        monday_column_title: columnTitle,
        monday_column_type: stringValue(event.columnType),
        monday_group_id: stringValue(event.groupId),
      },
      objectMap: {
        type: updateId ? 'other' : 'task',
        canonicalName: `Monday record ${itemId}: ${title}`,
        displayTitle: title,
        externalId: itemId,
        aliases: [itemId, `monday:${itemId}`],
        ...(status ? { status } : {}),
        metadata: {
          monday_record_kind: isSubitem ? 'subitem' : 'webhook-record',
          monday_board_id: boardId,
          monday_parent_board_id: boardId,
          monday_item_board_id: itemBoardId,
          monday_item_id: itemId,
          monday_parent_item_id: parentItemId,
          monday_hierarchy_depth: isSubitem ? 1 : 0,
        },
      },
      ...(rawType === 'delete_update' && updateId
        ? {
            sourceTombstone: {
              kind: 'monday_conversation',
              updateId,
              ...(replyId ? { replyId } : {}),
              reason: replyId
                ? 'monday_reply_deleted_at_source'
                : 'monday_update_deleted_at_source',
            },
          }
        : {}),
    },
  ];
}

function mondayWebhookBoardId(payload: unknown): string | null {
  const event = recordValue(recordValue(payload)?.event);
  return event ? (mondayIdValue(event.parentItemBoardId) ?? mondayIdValue(event.boardId)) : null;
}

function mondayWebhookItemId(payload: unknown): string | null {
  const event = recordValue(recordValue(payload)?.event);
  if (!event) return null;
  return (
    mondayIdValue(event.pulseId) ?? mondayIdValue(event.itemId) ?? mondayIdValue(event.parentItemId)
  );
}

function mondayWebhookUpdateId(payload: unknown): string | null {
  const event = recordValue(recordValue(payload)?.event);
  return event ? mondayIdValue(event.updateId) : null;
}

function mondayWebhookReplyId(payload: unknown): string | null {
  const event = recordValue(recordValue(payload)?.event);
  return event ? mondayIdValue(event.replyId) : null;
}

function mondayWebhookUrl(): string {
  const env = getEnv();
  if (!env.MONDAY_WEBHOOK_SECRET) {
    throw new Error('MONDAY_WEBHOOK_SECRET not configured');
  }
  const url = new URL('/api/webhooks/monday', env.AUTH_URL);
  url.searchParams.set('token', env.MONDAY_WEBHOOK_SECRET);
  const rendered = url.toString();
  if (rendered.length > 255) {
    throw new Error('Monday webhook URL exceeds provider 255 character limit');
  }
  return rendered;
}

/** Monday cannot sign deliveries, so the subscription URL carries the shared webhook token. */
export function verifyMondayWebhookToken(token: string | null, secret: string): boolean {
  return Boolean(token) && constantTimeEqualText(token ?? '', secret);
}

function mondayWebhookKey(subscription: {
  resourceKind: string;
  externalResourceId: string;
  eventType: string;
}): string {
  return `${subscription.resourceKind}\x00${subscription.externalResourceId}\x00${subscription.eventType}`;
}

function isMondaySubitemsWebhookError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /creating webhook on subitems board isn't allowed/i.test(error.message)
  );
}

async function createMondayWebhook(
  tokens: MondayTokens,
  boardId: string,
  eventType: (typeof MONDAY_WEBHOOK_EVENTS)[number],
  url: string,
): Promise<WebhookSubscription> {
  const data = await gql<{ create_webhook?: MondayWebhookMutationResult }>(
    tokens,
    `mutation CreateTimelineMondayWebhook($boardId: ID!, $url: String!, $event: WebhookEventType!) {
      create_webhook(board_id: $boardId, url: $url, event: $event) {
        id
        board_id
      }
    }`,
    { boardId, url, event: eventType },
  );
  const id = mondayIdValue(data.create_webhook?.id);
  if (!id) throw new Error('Monday create_webhook returned no id');
  return {
    externalSubscriptionId: id,
    resourceKind: 'monday.board',
    externalResourceId: boardId,
    eventType,
    expiresAt: null,
  };
}

async function deleteMondayWebhook(tokens: MondayTokens, subscriptionId: string): Promise<void> {
  await gql<{ delete_webhook?: MondayWebhookMutationResult }>(
    tokens,
    `mutation DeleteTimelineMondayWebhook($id: ID!) {
      delete_webhook(id: $id) {
        id
        board_id
      }
    }`,
    { id: subscriptionId },
  );
}

async function fetchBoard(tokens: MondayTokens, boardId: string): Promise<MondayBoard | null> {
  const query = (includeWorkspace: boolean) => `query ($ids: [ID!]) {
    boards(ids: $ids) {
      id name type board_kind hierarchy_type updated_at
      ${includeWorkspace ? 'workspace { id name }' : ''}
      columns { id title type }
    }
  }`;
  let data: { boards: MondayBoard[] };
  try {
    data = await gql<{ boards: MondayBoard[] }>(tokens, query(true), { ids: [boardId] });
  } catch (error) {
    if (!isMondayUnauthorizedFieldError(error)) throw error;
    data = await gql<{ boards: MondayBoard[] }>(tokens, query(false), { ids: [boardId] });
  }
  return data.boards[0] ?? null;
}

async function fetchItemWithBoard(
  tokens: MondayTokens,
  itemId: string,
  updateId?: string,
): Promise<{ item: MondayItem; board: MondayBoard } | null> {
  const query = updateId
    ? `query ($itemIds: [ID!], $updateIds: [ID!]) {
      items(ids: $itemIds) {
        ${TARGETED_UPDATE_ITEM_FIELDS}
        board {
          ${BOARD_FIELDS}
        }
      }
    }`
    : `query ($itemIds: [ID!]) {
      items(ids: $itemIds) {
        ${TARGETED_ITEM_FIELDS}
        board {
          ${BOARD_FIELDS}
        }
      }
    }`;
  const data = await gql<{ items: MondayItem[] }>(tokens, query, {
    itemIds: [itemId],
    ...(updateId ? { updateIds: [updateId] } : {}),
  });
  const item = data.items[0];
  const board = item?.board ?? null;
  if (!item || !board) return null;
  return { item, board };
}

async function fetchItemUpdatesPage(
  tokens: MondayTokens,
  itemId: string,
  page: number,
): Promise<MondayUpdate[]> {
  const data = await gql<{ items: Pick<MondayItem, 'updates'>[] }>(
    tokens,
    `query ($itemIds: [ID!], $limit: Int!, $page: Int!) {
      items(ids: $itemIds) {
        updates(limit: $limit, page: $page) {
          ${CONVERSATION_FIELDS}
        }
      }
    }`,
    { itemIds: [itemId], limit: CONVERSATION_PAGE_LIMIT, page },
  );
  return data.items[0]?.updates ?? [];
}

async function fetchUpdateRepliesPage(
  tokens: MondayTokens,
  itemId: string,
  updateId: string,
  page: number,
): Promise<MondayReply[]> {
  const data = await gql<{ items: Pick<MondayItem, 'updates'>[] }>(
    tokens,
    `query ($itemIds: [ID!], $updateIds: [ID!], $limit: Int!, $page: Int!) {
      items(ids: $itemIds) {
        updates(ids: $updateIds) {
          replies(limit: $limit, page: $page) { ${CONVERSATION_FIELDS} }
        }
      }
    }`,
    {
      itemIds: [itemId],
      updateIds: [updateId],
      limit: CONVERSATION_PAGE_LIMIT,
      page,
    },
  );
  return data.items[0]?.updates?.[0]?.replies ?? [];
}

function positiveConversationPage(value: unknown, minimum: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= minimum
    ? value
    : undefined;
}

function mondayConversationCursor(value: unknown): MondayConversationCursor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  const replies = input.reply_next_pages;
  const replyNextPages =
    replies && typeof replies === 'object' && !Array.isArray(replies)
      ? Object.fromEntries(
          Object.entries(replies).flatMap(([updateId, page]) => {
            const nextPage = positiveConversationPage(page, 1);
            return nextPage ? [[updateId, nextPage]] : [];
          }),
        )
      : {};
  const updateBoundary = mondayUpdateBoundary(input.update_boundary);
  const updatePageHint = positiveConversationPage(input.update_page_hint, 1);
  const legacyUpdatePage = positiveConversationPage(input.update_next_page, 2);
  return {
    ...(typeof input.history_since === 'string' && { history_since: input.history_since }),
    ...(updateBoundary ? { update_boundary: updateBoundary } : {}),
    ...(updatePageHint ? { update_page_hint: updatePageHint } : {}),
    ...(Object.keys(replyNextPages).length > 0 ? { reply_next_pages: replyNextPages } : {}),
    ...(legacyUpdatePage ? { legacy_update_page: true } : {}),
  };
}

function hasMondayConversationCursor(cursor: MondayConversationCursor): boolean {
  if (cursor.update_boundary || cursor.update_page_hint || cursor.legacy_update_page) return true;
  return Object.keys(cursor.reply_next_pages ?? {}).length > 0;
}

function mondayUpdateBoundary(value: unknown): MondayUpdateBoundary | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const id = stringValue(input.id);
  const createdAt = stringValue(input.created_at);
  if (!id || !createdAt) return undefined;
  const createdAtDate = new Date(createdAt);
  if (Number.isNaN(createdAtDate.getTime())) return undefined;
  return { created_at: createdAtDate.toISOString(), id };
}

function mondayUpdateBoundaryForRecord(update: MondayUpdate): MondayUpdateBoundary {
  const createdAt = stringValue(update.created_at);
  const createdAtDate = createdAt ? new Date(createdAt) : null;
  if (!createdAtDate || Number.isNaN(createdAtDate.getTime())) {
    throw new Error(`monday_update_boundary_missing_created_at:${update.id}`);
  }
  return { created_at: createdAtDate.toISOString(), id: update.id };
}

function mondayUpdateBoundaryForPage(updates: MondayUpdate[]): MondayUpdateBoundary {
  const lastUpdate = updates.at(-1);
  if (!lastUpdate) throw new Error('monday_update_boundary_empty_page');
  return mondayUpdateBoundaryForRecord(lastUpdate);
}

function compareMondayIds(left: string, right: string): number {
  if (/^\d+$/u.test(left) && /^\d+$/u.test(right)) {
    const normalizedLeft = left.replace(/^0+(?=\d)/u, '');
    const normalizedRight = right.replace(/^0+(?=\d)/u, '');
    return (
      normalizedLeft.length - normalizedRight.length ||
      normalizedLeft.localeCompare(normalizedRight)
    );
  }
  return left.localeCompare(right);
}

function mondayUpdateIsOlderThanBoundary(
  update: MondayUpdate,
  boundary: MondayUpdateBoundary,
): boolean {
  const updateBoundary = mondayUpdateBoundaryForRecord(update);
  const timestampDifference =
    new Date(updateBoundary.created_at).getTime() - new Date(boundary.created_at).getTime();
  return (
    timestampDifference < 0 ||
    (timestampDifference === 0 && compareMondayIds(updateBoundary.id, boundary.id) < 0)
  );
}

function mondayConversationCursorKey(boardId: string, itemId: string): string {
  return `monday.conversation:${boardId}:${itemId}`;
}

async function hydrateConversationPages<T>(input: {
  initial: T[];
  nextPage?: number;
  fetchPage: (page: number) => Promise<T[]>;
  /** Values from later pages that may be added in this raw-event write. */
  maxAdditionalValues?: number;
}): Promise<{ values: T[]; nextPage: number | undefined }> {
  const values = [...input.initial];
  let page = input.nextPage ?? (values.length === CONVERSATION_PAGE_LIMIT ? 2 : undefined);
  if (!page) return { values, nextPage: undefined };

  let remaining = input.maxAdditionalValues ?? Number.POSITIVE_INFINITY;
  for (;;) {
    // Every provider page contains at most this many reply events. Do not
    // fetch a page we cannot persist whole: the saved page cursor makes the
    // next selected-board/item continuation replay exactly that page.
    if (remaining < CONVERSATION_PAGE_LIMIT) return { values, nextPage: page };
    const next = await input.fetchPage(page);
    if (next.length > remaining) return { values, nextPage: page };
    values.push(...next);
    if (next.length < CONVERSATION_PAGE_LIMIT) return { values, nextPage: undefined };
    remaining -= next.length;
    page += 1;
  }
}

function initialConversationEventCount(
  updates: MondayUpdate[],
  replyNextPages: Record<string, number>,
): number {
  return updates.reduce(
    (total, update) => total + 1 + (replyNextPages[update.id] ? 0 : (update.replies?.length ?? 0)),
    0,
  );
}

async function hydrateItemConversations(
  tokens: MondayTokens,
  item: MondayItem,
  cursor: MondayConversationCursor = {},
  options: { includeUpdatePages?: boolean; maxConversationEvents?: number } = {},
): Promise<HydratedMondayConversations> {
  const includeUpdatePages = options.includeUpdatePages ?? true;
  let remaining = options.maxConversationEvents ?? MONDAY_BOARD_WRITER_EVENT_BUDGET;
  const updateBoundaryBefore = cursor.update_boundary;
  let replyNextPages = { ...(cursor.reply_next_pages ?? {}) };
  const continuations: MondayConversationContinuation[] = [];
  const hydratedUpdates: MondayUpdate[] = [];

  const hydrateReplies = async (updates: MondayUpdate[]) => {
    const initialCount = initialConversationEventCount(updates, replyNextPages);
    if (initialCount > remaining) return false;
    remaining -= initialCount;

    for (const update of updates) {
      const replyCursorBefore = replyNextPages[update.id];
      const initialReplies = replyCursorBefore ? [] : (update.replies ?? []);
      const replyPages = await hydrateConversationPages({
        initial: initialReplies,
        ...(replyCursorBefore
          ? { nextPage: replyCursorBefore }
          : update.replies === undefined
            ? { nextPage: 1 }
            : {}),
        fetchPage: (page) => fetchUpdateRepliesPage(tokens, item.id, update.id, page),
        maxAdditionalValues: remaining,
      });
      remaining -= replyPages.values.length - initialReplies.length;
      if (replyPages.nextPage) {
        replyNextPages[update.id] = replyPages.nextPage;
        // A previous page cursor can remain unchanged when earlier records
        // consumed this batch's writer budget. It still needs a durable job;
        // otherwise the cursor would be saved with no recovery continuation.
        continuations.push({ itemId: item.id, updateId: update.id });
      } else {
        const { [update.id]: _completedReplyCursor, ...remainingReplyNextPages } = replyNextPages;
        replyNextPages = remainingReplyNextPages;
      }
      hydratedUpdates.push({ ...update, replies: replyPages.values });
    }
    return true;
  };

  // A selected-update continuation only advances that update's reply pages;
  // preserve any separate item-level update boundary until its generic
  // selected-board continuation consumes it. Legacy numeric pages are not
  // preserved: their safe migration is a replay from the newest page.
  let updateBoundary: MondayUpdateBoundary | undefined = includeUpdatePages
    ? undefined
    : updateBoundaryBefore;
  let updatePageHint: number | undefined = includeUpdatePages ? undefined : cursor.update_page_hint;
  if (!includeUpdatePages) {
    const updates = item.updates ?? [];
    if (!(await hydrateReplies(updates))) {
      continuations.push(...updates.map((update) => ({ itemId: item.id, updateId: update.id })));
    }
  } else {
    let page =
      updateBoundaryBefore && cursor.update_page_hint
        ? Math.max(1, cursor.update_page_hint - 1)
        : 1;
    let updates = item.updates;
    let boundaryCrossed = !updateBoundaryBefore;
    let lastCoveredBoundary = updateBoundaryBefore;
    let pagesRead = 0;
    for (;;) {
      // A shell has no conversation payload yet. Do not ask Monday for a
      // 100-update page when this writer cannot persist that page whole; the
      // exact item continuation below will hydrate it in a fresh safe budget.
      if (updates === undefined && remaining < CONVERSATION_PAGE_LIMIT) {
        updateBoundary = lastCoveredBoundary;
        updatePageHint = page;
        continuations.push({ itemId: item.id });
        break;
      }
      const providerPage = updates ?? (await fetchItemUpdatesPage(tokens, item.id, page));
      pagesRead++;
      if (providerPage.length === 0) break;
      let pageUpdates = providerPage;
      if (!boundaryCrossed && updateBoundaryBefore) {
        const boundaryIndex = providerPage.findIndex(
          (update) => update.id === updateBoundaryBefore.id,
        );
        if (boundaryIndex >= 0) {
          boundaryCrossed = true;
          pageUpdates = providerPage.slice(boundaryIndex + 1);
        } else {
          pageUpdates = providerPage.filter((update) =>
            mondayUpdateIsOlderThanBoundary(update, updateBoundaryBefore),
          );
          if (pageUpdates.length > 0) boundaryCrossed = true;
        }
      }
      if (pageUpdates.length === 0) {
        if (providerPage.length < CONVERSATION_PAGE_LIMIT) break;
        page += 1;
        if (pagesRead >= UPDATE_PAGES_PER_RUN) {
          updateBoundary = lastCoveredBoundary;
          updatePageHint = page;
          continuations.push({ itemId: item.id });
          break;
        }
        updates = undefined;
        continue;
      }
      if (!(await hydrateReplies(pageUpdates))) {
        // Do not split an update page. A selected-update continuation can
        // write each deferred record (and its reply history) independently,
        // while the item cursor continues after the last covered stable
        // update boundary.
        continuations.push(
          ...pageUpdates.map((update) => ({ itemId: item.id, updateId: update.id })),
        );
        if (providerPage.length === CONVERSATION_PAGE_LIMIT) {
          updateBoundary = mondayUpdateBoundaryForPage(pageUpdates);
          updatePageHint = page + 1;
          continuations.push({ itemId: item.id });
        }
        break;
      }
      lastCoveredBoundary = mondayUpdateBoundaryForPage(pageUpdates);
      if (providerPage.length < CONVERSATION_PAGE_LIMIT) break;
      page += 1;
      if (remaining === 0) {
        updateBoundary = lastCoveredBoundary;
        updatePageHint = page;
        continuations.push({ itemId: item.id });
        break;
      }
      if (pagesRead >= UPDATE_PAGES_PER_RUN) {
        updateBoundary = lastCoveredBoundary;
        updatePageHint = page;
        continuations.push({ itemId: item.id });
        break;
      }
      updates = undefined;
    }
  }

  const nextCursor: MondayConversationCursor = {
    ...(updateBoundary ? { update_boundary: updateBoundary } : {}),
    ...(updatePageHint ? { update_page_hint: updatePageHint } : {}),
    ...(Object.keys(replyNextPages).length > 0 ? { reply_next_pages: replyNextPages } : {}),
  };
  return {
    item: { ...item, updates: hydratedUpdates },
    cursor: nextCursor,
    continuations,
  };
}

async function hydrateItemConversationsForSync(
  tokens: MondayTokens,
  boardId: string,
  item: MondayItem,
  ctx: SyncContext,
  options?: { includeUpdatePages?: boolean; maxConversationEvents?: number },
): Promise<HydratedMondayConversations & { progress: MondayConversationProgress }> {
  const cursorKey = mondayConversationCursorKey(boardId, item.id);
  const saved = mondayConversationCursor(await ctx.loadCursor(cursorKey));
  const previous = ctx.historySince && saved.history_since !== ctx.historySince ? {} : saved;
  const hydrated = await hydrateItemConversations(tokens, item, previous, options);
  return {
    ...hydrated,
    progress: {
      cursorKey,
      cursor: { ...hydrated.cursor, ...(ctx.historySince && { history_since: ctx.historySince }) },
      continuations: hydrated.continuations,
      shouldPersist:
        hasMondayConversationCursor(saved) || hasMondayConversationCursor(hydrated.cursor),
    },
  };
}

async function persistMondayConversationProgress(
  ctx: SyncContext,
  boardId: string,
  progress: MondayConversationProgress[],
): Promise<void> {
  await Promise.all(
    progress
      .filter((entry) => entry.shouldPersist)
      .map(async (entry) => {
        const continuations = mondayConversationContinuationTargets(boardId, [entry]);
        if (continuations.length > 0 && ctx.saveCursorWithContinuations) {
          await ctx.saveCursorWithContinuations(entry.cursorKey, entry.cursor, continuations);
          return;
        }
        await ctx.saveCursor(entry.cursorKey, entry.cursor);
      }),
  );
}

function mondayConversationContinuationTargets(
  boardId: string,
  progress: MondayConversationProgress[],
  additional: MondayConversationContinuation[] = [],
): SyncContinuation[] {
  const targets = new Map<string, SyncContinuation>();
  const continuations = [...progress.flatMap((entry) => entry.continuations), ...additional];
  for (const continuation of continuations) {
    const externalId = [boardId, continuation.itemId, continuation.updateId]
      .filter((value): value is string => Boolean(value))
      .join(':');
    targets.set(externalId, { resourceType: 'monday.item', externalId });
  }
  return [...targets.values()];
}

async function saveMondayCursorCheckpoint(
  ctx: SyncContext,
  resourceType: string,
  cursor: unknown,
  continuations: SyncContinuation[],
): Promise<void> {
  if (continuations.length > 0 && ctx.saveCursorWithContinuations) {
    await ctx.saveCursorWithContinuations(resourceType, cursor, continuations);
    return;
  }
  await ctx.saveCursor(resourceType, cursor);
}

async function fetchInitialItemsPage(
  tokens: MondayTokens,
  boardId: string,
  updatedSince?: string,
  allItems = false,
): Promise<MondayItemsPage> {
  const updatedSinceDate = updatedSince ? dateValue(updatedSince, new Date(0)) : null;
  const updatedSinceDay =
    updatedSinceDate && updatedSinceDate.getTime() > 0
      ? updatedSinceDate.toISOString().slice(0, 10)
      : null;
  const updatedSinceCompareValue = updatedSinceDay ? ['EXACT', updatedSinceDay] : null;
  const queryParams = updatedSinceCompareValue
    ? `, query_params: {
          rules: [{
            column_id: "__last_updated__",
            compare_value: $updatedSinceCompareValue,
            operator: greater_than_or_equals,
            compare_attribute: "UPDATED_AT"
          }]
        }`
    : '';
  const hierarchyScope = allItems ? ', hierarchy_scope_config: "allItems"' : '';
  const query = updatedSinceCompareValue
    ? `query ($ids: [ID!], $limit: Int!, $updatedSinceCompareValue: CompareValue!) {
        boards(ids: $ids) {
          items_page(limit: $limit${hierarchyScope}${queryParams}) {
            cursor
            items { ${ITEM_SHELL_FIELDS} }
          }
        }
      }`
    : `query ($ids: [ID!], $limit: Int!) {
        boards(ids: $ids) {
          items_page(limit: $limit${hierarchyScope}) {
            cursor
            items { ${ITEM_SHELL_FIELDS} }
          }
        }
      }`;
  const data = await gql<{ boards: { items_page?: MondayItemsPage }[] }>(tokens, query, {
    ids: [boardId],
    limit: ITEM_PAGE_LIMIT,
    ...(updatedSinceCompareValue ? { updatedSinceCompareValue } : {}),
  });
  return data.boards[0]?.items_page ?? {};
}

async function fetchNextItemsPage(tokens: MondayTokens, cursor: string): Promise<MondayItemsPage> {
  const data = await gql<{ next_items_page?: MondayItemsPage }>(
    tokens,
    `query ($cursor: String!, $limit: Int!) {
      next_items_page(cursor: $cursor, limit: $limit) {
        cursor
        items { ${ITEM_SHELL_FIELDS} }
      }
    }`,
    { cursor, limit: ITEM_PAGE_LIMIT },
  );
  return data.next_items_page ?? {};
}

function isMondayCursorError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (/(?:cursor).*(?:expired|invalid)/iu.test(error.message) ||
      /(?:expired|invalid).*(?:cursor)/iu.test(error.message))
  );
}

async function fetchBoardItemsBatch(
  tokens: MondayTokens,
  boardId: string,
  input: {
    updatedSince?: string;
    pageCursor?: string;
    allItems?: boolean;
  },
): Promise<{ items: MondayItem[]; nextCursor?: string; restarted?: boolean }> {
  let page: MondayItemsPage;
  let restarted = false;
  if (input.pageCursor) {
    try {
      page = await fetchNextItemsPage(tokens, input.pageCursor);
    } catch (error) {
      if (!isMondayCursorError(error)) throw error;
      page = await fetchInitialItemsPage(tokens, boardId, input.updatedSince, input.allItems);
      restarted = true;
    }
  } else {
    page = await fetchInitialItemsPage(tokens, boardId, input.updatedSince, input.allItems);
  }
  return {
    items: page.items ?? [],
    ...(page.cursor ? { nextCursor: page.cursor } : {}),
    ...(restarted ? { restarted: true } : {}),
  };
}

async function fetchActivityLogsPage(
  tokens: MondayTokens,
  boardId: string,
  from: string,
  to: string,
  page: number,
): Promise<MondayActivityLog[]> {
  const data = await gql<{ boards: { activity_logs?: MondayActivityLog[] }[] }>(
    tokens,
    `query ($ids: [ID!], $from: ISO8601DateTime!, $to: ISO8601DateTime!, $limit: Int!, $page: Int!) {
      boards(ids: $ids) {
        activity_logs(from: $from, to: $to, limit: $limit, page: $page) { id event data created_at user_id }
      }
    }`,
    { ids: [boardId], from, to, limit: ACTIVITY_PAGE_LIMIT, page },
  );
  return data.boards[0]?.activity_logs ?? [];
}

async function fetchDocPage(
  tokens: MondayTokens,
  docId: string,
  page: number,
): Promise<MondayDoc | null> {
  const data = await gql<{ docs: MondayDoc[] }>(
    tokens,
    `query ($ids: [ID!], $blockLimit: Int!, $blockPage: Int!) {
      docs(ids: $ids) {
        id object_id name doc_kind created_at updated_at url relative_url workspace_id
        workspace { id name }
        created_by { id name }
        blocks(limit: $blockLimit, page: $blockPage) {
          id type content position created_at updated_at parent_block_id
        }
      }
    }`,
    { ids: [docId], blockLimit: BLOCK_PAGE_LIMIT, blockPage: page },
  );
  return data.docs[0] ?? null;
}

async function fetchDoc(tokens: MondayTokens, docId: string): Promise<MondayDoc | null> {
  const first = await fetchDocPage(tokens, docId, 1);
  if (!first) return null;
  const blocks = [...(first.blocks ?? [])];
  let previousPageBlockCount = first.blocks?.length ?? 0;
  for (let page = 2; page <= 100 && previousPageBlockCount === BLOCK_PAGE_LIMIT; page++) {
    const next = await fetchDocPage(tokens, docId, page);
    const nextBlocks = next?.blocks ?? [];
    blocks.push(...nextBlocks);
    previousPageBlockCount = nextBlocks.length;
  }
  return { ...first, blocks };
}

function docReconciliationDue(cursor: MondayCursor, now = Date.now()): boolean {
  if (!cursor.doc_last_polled_at) return true;
  const lastPolledAt = new Date(cursor.doc_last_polled_at);
  if (Number.isNaN(lastPolledAt.getTime())) return true;
  return now - lastPolledAt.getTime() >= DOC_RECONCILIATION_INTERVAL_MS;
}

function usableItemPageCursor(cursor: MondayCursor, now = Date.now()): string | undefined {
  if (!cursor.item_page_cursor) return undefined;
  if (!cursor.item_page_cursor_expires_at) return cursor.item_page_cursor;
  const expiresAt = new Date(cursor.item_page_cursor_expires_at);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now) return undefined;
  return cursor.item_page_cursor;
}

async function syncWorkDoc(
  tokens: MondayTokens,
  docId: string,
  cursor: MondayCursor,
  ctx: SyncContext,
): Promise<void> {
  const doc = await fetchDoc(tokens, docId);
  const polledAt = new Date().toISOString();
  if (!doc) {
    await ctx.saveCursor(`monday.doc:${docId}`, {
      ...cursor,
      doc_last_polled_at: polledAt,
    });
    return;
  }
  const event = docEvent(doc);
  if (ctx.historySince && event.occurredAt.getTime() < Date.parse(ctx.historySince)) return;
  const eventIds = await ctx.writeEvents([event]);
  const docSince = event.occurredAt.toISOString();
  if (ctx.harvestDocument && (eventIds.length > 0 || cursor.doc_since !== docSince)) {
    await ctx.harvestDocument({
      filename: `${doc.name}.md`,
      contentType: 'text/markdown',
      body: Buffer.from(docMarkdown(doc), 'utf8'),
      externalId: `monday.doc:${doc.id}`,
      metadata: {
        monday_doc_id: doc.id,
        monday_doc_object_id: doc.object_id ?? null,
        monday_workspace_id: doc.workspace_id ?? doc.workspace?.id ?? null,
        integration_provider: 'monday',
      },
    });
  }
  await ctx.saveCursor(`monday.doc:${docId}`, {
    ...cursor,
    doc_since: docSince,
    doc_last_polled_at: polledAt,
  });
}

async function syncTargetedItem(
  tokens: MondayTokens,
  boardId: string,
  itemId: string,
  ctx: SyncContext,
  target?: { updateId?: string; replyId?: string; surface?: string },
): Promise<{ resourceType: string; externalId: string }[]> {
  const result = await fetchItemWithBoard(tokens, itemId, target?.updateId);
  if (!result) {
    await ctx.recordAudit('targeted_item_missing', { boardId, itemId });
    return [];
  }
  const { board: itemBoard, item: sourceItem } = result;
  const hydrated = await hydrateItemConversationsForSync(tokens, boardId, sourceItem, ctx, {
    // An update-id webhook has already narrowed the provider response to the
    // one update; its persisted reply cursor is still resumed below.
    includeUpdatePages:
      !target?.updateId && (target?.surface === 'conversation_continuation' || !target?.surface),
    maxConversationEvents: target?.updateId ? 200 : BACKFILL_CONVERSATION_EVENT_BUDGET,
  });
  const item = hydrated.item;
  const parentBoard = item.parent_item?.board ?? null;
  const board =
    itemBoard.id === boardId ? itemBoard : parentBoard?.id === boardId ? parentBoard : null;
  if (!board) {
    await ctx.recordAudit('targeted_item_board_mismatch', {
      expectedBoardId: boardId,
      actualBoardId: itemBoard.id,
      parentBoardId: parentBoard?.id ?? null,
      itemId,
    });
    return [];
  }
  const kind = item.parent_item?.id ? 'subitem' : 'item';
  const cursor = (await ctx.loadCursor(`monday.item:${boardId}:${itemId}`)) as MondayCursor;
  let itemLifecycles = { ...(cursor.item_lifecycles ?? {}) };
  const touchedItemIds = new Set<string>();
  const previous = itemLifecycles[item.id] ?? null;
  const itemEvents = recordEvents(
    board,
    item,
    kind,
    itemBoard,
    kind === 'subitem' ? 1 : 0,
    previous,
  );
  itemLifecycles[item.id] = mondayItemLifecycleStatus(itemBoard, item);
  touchedItemIds.add(item.id);
  const subitems =
    kind === 'item' && target?.surface === 'manual_full_item'
      ? await hydratedSubitemEvents(
          tokens,
          board,
          item,
          boardId,
          ctx,
          Math.min(
            BACKFILL_SUBITEM_EVENT_BUDGET,
            MONDAY_BOARD_WRITER_EVENT_BUDGET - itemEvents.length,
          ),
          itemLifecycles,
          touchedItemIds,
        )
      : { events: [], progress: [], continuations: [] };
  const events = [...itemEvents, ...subitems.events];
  itemLifecycles = pruneMondayItemLifecycles(itemLifecycles, touchedItemIds);
  await ctx.writeEvents(events);
  const progress = [hydrated.progress, ...subitems.progress];
  await persistMondayConversationProgress(ctx, boardId, progress);
  const latestItem = events
    .map((event) => event.occurredAt.toISOString())
    .sort()
    .at(-1);
  await ctx.saveCursor(`monday.item:${boardId}:${itemId}`, {
    item_since: latestItem ?? new Date().toISOString(),
    item_lifecycles: itemLifecycles,
  });
  return mondayConversationContinuationTargets(boardId, progress, subitems.continuations);
}

async function recoverBoardActivity(
  tokens: MondayTokens,
  boardId: string,
  cursor: MondayCursor,
  ctx: SyncContext,
): Promise<boolean> {
  const now = new Date();
  const previous = cursor.activity_since
    ? dateValue(cursor.activity_since, new Date(now.getTime() - DOC_RECONCILIATION_INTERVAL_MS))
    : new Date(now.getTime() - DOC_RECONCILIATION_INTERVAL_MS);
  const resuming = cursor.activity_scan_kind === 'recovery';
  const from =
    resuming && cursor.activity_scan_from
      ? cursor.activity_scan_from
      : new Date(Math.max(0, previous.getTime() - ACTIVITY_OVERLAP_MS)).toISOString();
  const to = resuming && cursor.activity_scan_to ? cursor.activity_scan_to : now.toISOString();
  const page = resuming ? (cursor.activity_scan_page ?? 1) : 1;
  const logs = await fetchActivityLogsPage(tokens, boardId, from, to, page);
  const recentLogs = new Map(
    (cursor.activity_recent_logs ?? []).map((entry) => [entry.id, entry.at]),
  );
  if (cursor.activity_after_id) {
    recentLogs.set(cursor.activity_after_id, cursor.activity_since ?? previous.toISOString());
  }
  for (const id of cursor.activity_seen_ids ?? []) {
    recentLogs.set(id, cursor.activity_since ?? previous.toISOString());
  }
  const pageSeen = new Set(resuming ? (cursor.activity_page_seen_ids ?? []) : []);
  const scanFloor = dateValue(from).getTime();
  const fresh = logs
    .filter(
      (log) =>
        dateValue(log.created_at, previous).getTime() >= scanFloor &&
        !recentLogs.has(log.id) &&
        !pageSeen.has(log.id),
    )
    .sort(
      (a, b) =>
        dateValue(a.created_at, previous).getTime() - dateValue(b.created_at, previous).getTime() ||
        a.id.localeCompare(b.id),
    );
  const board = fresh.length > 0 ? await fetchBoard(tokens, boardId) : null;
  let activityCount = 0;
  for (const log of fresh) {
    if (pageSeen.has(log.id)) continue;
    if (board) await ctx.writeEvents([activityEvent(board, log)]);
    const data = parseActivityData(log.data);
    const itemId = stringValue(data.pulse_id) ?? stringValue(data.item_id);
    if (itemId) {
      await syncTargetedItem(tokens, boardId, itemId, ctx, { surface: 'activity_recovery' });
    }
    pageSeen.add(log.id);
    const logTime = dateValue(log.created_at, previous).toISOString();
    recentLogs.set(log.id, logTime);
    activityCount++;
    await ctx.saveCursor(`monday.board:${boardId}`, {
      ...cursor,
      activity_scan_kind: 'recovery',
      activity_scan_from: from,
      activity_scan_to: to,
      activity_scan_page: page,
      activity_page_seen_ids: [...pageSeen],
      activity_recent_logs: [...recentLogs].map(([id, at]) => ({ id, at })),
    });
  }
  const hasMore = logs.length === ACTIVITY_PAGE_LIMIT;
  if (hasMore) {
    await ctx.saveCursor(`monday.board:${boardId}`, {
      ...cursor,
      activity_scan_kind: 'recovery',
      activity_scan_from: from,
      activity_scan_to: to,
      activity_scan_page: page + 1,
      activity_page_seen_ids: [],
      activity_recent_logs: [...recentLogs].map(([id, at]) => ({ id, at })),
    });
  } else {
    const overlapFloor = dateValue(to).getTime() - ACTIVITY_OVERLAP_MS;
    for (const [id, at] of recentLogs) {
      if (dateValue(at, new Date(0)).getTime() < overlapFloor) recentLogs.delete(id);
    }
    await ctx.saveCursor(`monday.board:${boardId}`, {
      ...cursor,
      activity_since: to,
      activity_after_id: undefined,
      activity_scan_kind: undefined,
      activity_scan_from: undefined,
      activity_scan_to: undefined,
      activity_scan_page: undefined,
      activity_page_seen_ids: undefined,
      activity_recent_logs: [...recentLogs].map(([id, at]) => ({ id, at })),
    });
  }
  await ctx.recordAudit('monday_board_recovered', {
    boardId,
    activityCount,
    page,
    hasMore,
  });
  return hasMore;
}

async function fetchDocsPage(tokens: MondayTokens, page: number): Promise<MondayDoc[]> {
  const data = await gql<{ docs: MondayDoc[] }>(
    tokens,
    `query ($limit: Int!, $page: Int!) {
      docs(limit: $limit, page: $page, order_by: used_at) {
        id object_id name doc_kind created_at updated_at url relative_url workspace_id
        workspace { id name }
      }
    }`,
    { limit: DOC_PAGE_LIMIT, page },
  );
  return data.docs;
}

async function listDocs(tokens: MondayTokens): Promise<MondayDoc[]> {
  const docs: MondayDoc[] = [];
  const seenPages = new Set<string>();
  for (let page = 1; ; page++) {
    const batch = await fetchDocsPage(tokens, page);
    const pageKey = JSON.stringify(batch.map((item) => item.id));
    if (seenPages.has(pageKey)) throw new Error('Repeated monday resource page');
    seenPages.add(pageKey);
    docs.push(...batch);
    if (batch.length < DOC_PAGE_LIMIT) return docs;
  }
}

async function selectedDocMetadata(
  tokens: MondayTokens,
  ids: string[],
): Promise<Map<string, Pick<MondayDoc, 'id' | 'updated_at'>>> {
  const result = new Map<string, Pick<MondayDoc, 'id' | 'updated_at'>>();
  for (let index = 0; index < ids.length; index += DOC_PAGE_LIMIT) {
    const data = await gql<{ docs: Pick<MondayDoc, 'id' | 'updated_at'>[] }>(
      tokens,
      `query ($ids: [ID!]) { docs(ids: $ids) { id updated_at } }`,
      { ids: ids.slice(index, index + DOC_PAGE_LIMIT) },
    );
    for (const doc of data.docs) result.set(doc.id, doc);
  }
  return result;
}

async function fetchBoardsPage(
  tokens: MondayTokens,
  page: number,
  includeWorkspace: boolean,
): Promise<{ boards: MondayBoard[]; includeWorkspace: boolean }> {
  const query = (includeWorkspace: boolean) => `query ($limit: Int!, $page: Int!) {
    boards(limit: $limit, page: $page, hierarchy_types: [classic, multi_level]) {
      id name type board_kind hierarchy_type
      ${includeWorkspace ? 'workspace { id name }' : ''}
    }
  }`;
  let data: { boards: MondayBoard[] };
  try {
    data = await gql<{ boards: MondayBoard[] }>(tokens, query(includeWorkspace), {
      limit: BOARD_PAGE_LIMIT,
      page,
    });
  } catch (error) {
    if (!includeWorkspace || !isMondayUnauthorizedFieldError(error)) throw error;
    data = await gql<{ boards: MondayBoard[] }>(tokens, query(false), {
      limit: BOARD_PAGE_LIMIT,
      page,
    });
    return { boards: data.boards, includeWorkspace: false };
  }
  return { boards: data.boards, includeWorkspace };
}

async function listBoards(tokens: MondayTokens): Promise<MondayBoard[]> {
  const boards: MondayBoard[] = [];
  let includeWorkspace = true;
  const seenPages = new Set<string>();
  for (let page = 1; ; page++) {
    const result = await fetchBoardsPage(tokens, page, includeWorkspace);
    includeWorkspace = result.includeWorkspace;
    const batch = result.boards;
    const pageKey = JSON.stringify(batch.map((item) => item.id));
    if (seenPages.has(pageKey)) throw new Error('Repeated monday resource page');
    seenPages.add(pageKey);
    boards.push(...batch);
    if (batch.length < BOARD_PAGE_LIMIT) return boards;
  }
}

function isSubitemsBoard(board: MondayBoard): boolean {
  if (board.type) return board.type === 'sub_items_board';
  if (board.board_kind) return board.board_kind === 'sub_items_board';
  return board.name.trim().toLowerCase().startsWith('subitems of ');
}

function mondayItemLifecycleStatus(itemBoard: MondayBoard, item: MondayItem): string {
  return mondayStatus(
    mondayItemSemantics(itemBoard, item).columns.find((column) =>
      isMondayStatusColumnType(column.type),
    )?.text,
  );
}

function recordEvents(
  board: MondayBoard,
  item: MondayItem,
  kind: 'item' | 'subitem',
  itemBoard: MondayBoard = board,
  hierarchyDepth = kind === 'subitem' ? 1 : 0,
  previousLifecycle: string | null = null,
): IntegrationEvent[] {
  return [
    itemEvent(board, item, kind, itemBoard, hierarchyDepth, previousLifecycle),
    ...(item.updates ?? []).flatMap((update) => [
      updateEvent(board, item, update, kind, itemBoard, hierarchyDepth),
      ...(update.replies ?? []).map((reply) =>
        replyEvent(board, item, update, reply, kind, itemBoard, hierarchyDepth),
      ),
    ]),
  ];
}

async function hydratedSubitemEvents(
  tokens: MondayTokens,
  board: MondayBoard,
  item: MondayItem,
  boardId: string,
  ctx: SyncContext,
  maxEvents = MONDAY_BOARD_WRITER_EVENT_BUDGET,
  itemLifecycles: Record<string, string> = {},
  touchedItemIds: Set<string> = new Set<string>(),
): Promise<{
  events: IntegrationEvent[];
  progress: MondayConversationProgress[];
  continuations: MondayConversationContinuation[];
}> {
  const events: IntegrationEvent[] = [];
  const progress: MondayConversationProgress[] = [];
  const continuations: MondayConversationContinuation[] = [];
  let hydratedCount = 0;
  for (const subitem of item.subitems ?? []) {
    const remaining = maxEvents - events.length;
    if (remaining < 1 || hydratedCount >= maxEvents) {
      continuations.push({ itemId: subitem.id });
      continue;
    }
    hydratedCount++;
    const hydrated = await hydrateItemConversationsForSync(tokens, boardId, subitem, ctx, {
      maxConversationEvents: remaining - 1,
    });
    const subBoard = hydrated.item.board ?? board;
    const previousSub = itemLifecycles[hydrated.item.id] ?? null;
    const subitemEvents = recordEvents(board, hydrated.item, 'subitem', subBoard, 1, previousSub);
    if (subitemEvents.length > remaining) {
      // The hydrator only emits complete conversation pages, so this is a
      // defensive fallback for future item event shapes.
      continuations.push({ itemId: subitem.id });
      continue;
    }
    itemLifecycles[hydrated.item.id] = mondayItemLifecycleStatus(subBoard, hydrated.item);
    touchedItemIds.add(hydrated.item.id);
    events.push(...subitemEvents);
    progress.push(hydrated.progress);
  }
  return { events, progress, continuations };
}

function mondayHierarchyDepth(item: MondayItem, itemsById: Map<string, MondayItem>): number {
  let depth = 0;
  let current: MondayItem | undefined = item;
  const seen = new Set<string>();
  while (current?.parent_item?.id && !seen.has(current.id)) {
    seen.add(current.id);
    depth += 1;
    current = itemsById.get(current.parent_item.id);
  }
  return depth;
}

function mondaySyncFailure(resource: string, surface: string, error: unknown): SyncPartialFailure {
  return {
    resource,
    surface,
    error: error instanceof Error ? error.message : String(error),
  };
}

function rethrowMondayRateLimit(error: unknown): void {
  if (error instanceof ProviderRateLimitErrorValue) throw error;
}

async function syncBoard(
  tokens: MondayTokens,
  boardId: string,
  cursor: MondayCursor,
  options: { incremental: boolean; ctx: SyncContext },
): Promise<{
  events: IntegrationEvent[];
  cursor: MondayCursor;
  conversationProgress: MondayConversationProgress[];
  continuations: MondayConversationContinuation[];
  stats: {
    boardId: string;
    hierarchyType: string;
    parentItemCount: number;
    subitemCount: number;
    updateCount: number;
    activityCount: number;
    eventCount: number;
    hasMoreItems: boolean;
    hasMoreActivity: boolean;
    cursorRestarted: boolean;
  };
}> {
  const board = await fetchBoard(tokens, boardId);
  if (!board) {
    return {
      events: [],
      cursor,
      conversationProgress: [],
      continuations: [],
      stats: {
        boardId,
        hierarchyType: 'unknown',
        parentItemCount: 0,
        subitemCount: 0,
        updateCount: 0,
        activityCount: 0,
        eventCount: 0,
        hasMoreItems: false,
        hasMoreActivity: false,
        cursorRestarted: false,
      },
    };
  }
  if (options.ctx.historySince && cursor.history_since !== options.ctx.historySince) {
    cursor = { item_lifecycles: cursor.item_lifecycles };
  }
  const resumingBackfill = options.incremental && cursor.activity_scan_kind === 'backfill';
  const from =
    (resumingBackfill ? cursor.activity_scan_from : undefined) ??
    (options.incremental ? cursor.activity_since : undefined) ??
    options.ctx.historySince ??
    new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const to = (resumingBackfill ? cursor.activity_scan_to : undefined) ?? new Date().toISOString();
  const activityComplete = resumingBackfill && cursor.activity_backfill_complete;
  const itemsComplete = resumingBackfill && cursor.item_backfill_complete;
  const pageCursor = usableItemPageCursor(cursor);
  const itemInput = {
    ...(options.incremental && !resumingBackfill && cursor.item_since
      ? { updatedSince: cursor.item_since }
      : options.ctx.historySince
        ? { updatedSince: options.ctx.historySince }
        : {}),
    ...(pageCursor ? { pageCursor } : {}),
    ...(board.hierarchy_type === 'multi_level' ? { allItems: true } : {}),
  };
  const [activityLogs, itemBatch] = await Promise.all([
    activityComplete
      ? Promise.resolve([])
      : fetchActivityLogsPage(
          tokens,
          boardId,
          from,
          to,
          resumingBackfill ? (cursor.activity_scan_page ?? 1) : 1,
        ),
    itemsComplete
      ? Promise.resolve<{
          items: MondayItem[];
          nextCursor?: string;
          restarted?: boolean;
        }>({ items: [] })
      : fetchBoardItemsBatch(tokens, boardId, itemInput),
  ]);
  const recentActivity = new Map(
    resumingBackfill
      ? (cursor.activity_recent_logs ?? []).map((entry) => [entry.id, entry.at])
      : [],
  );
  const overlapFloor = dateValue(to).getTime() - ACTIVITY_OVERLAP_MS;
  for (const log of activityLogs) {
    const at = dateValue(log.created_at, new Date(0));
    if (at.getTime() >= overlapFloor) recentActivity.set(log.id, at.toISOString());
  }
  const items = itemBatch.items;
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const schemaEvent = boardSchemaEvent(board);
  const activityCursorTime = cursor.activity_since
    ? new Date(cursor.activity_since).getTime()
    : Number.NaN;
  const allActivityEntries = activityLogs
    .map((log) => ({ log, event: activityEvent(board, log) }))
    .filter(({ log, event }) => {
      if (Number.isNaN(activityCursorTime)) return true;
      const occurredAt = event.occurredAt.getTime();
      if (occurredAt > activityCursorTime) return true;
      if (occurredAt < activityCursorTime) return false;
      return !cursor.activity_after_id || log.id.localeCompare(cursor.activity_after_id) > 0;
    })
    .sort(
      (left, right) =>
        left.event.occurredAt.getTime() - right.event.occurredAt.getTime() ||
        left.log.id.localeCompare(right.log.id),
    );
  const activityEntries = allActivityEntries.slice(0, MONDAY_BOARD_WRITER_EVENT_BUDGET - 1);
  const activityEvents = activityEntries.map(({ event }) => event);
  const hasMoreActivity =
    !activityComplete &&
    (activityLogs.length === ACTIVITY_PAGE_LIMIT ||
      activityEntries.length < allActivityEntries.length);
  let itemLifecycles = { ...(cursor.item_lifecycles ?? {}) };
  const touchedItemIds = new Set<string>();
  const itemEvents: IntegrationEvent[] = [];
  const conversationProgress: MondayConversationProgress[] = [];
  const continuations: MondayConversationContinuation[] = [];
  let subitemEventBudget = BACKFILL_SUBITEM_EVENT_BUDGET;
  for (const sourceItem of items) {
    const remaining =
      MONDAY_BOARD_WRITER_EVENT_BUDGET - 1 - activityEvents.length - itemEvents.length;
    if (remaining < 1) {
      continuations.push({ itemId: sourceItem.id });
      continue;
    }
    const hydrated = await hydrateItemConversationsForSync(
      tokens,
      boardId,
      sourceItem,
      options.ctx,
      { maxConversationEvents: Math.min(remaining - 1, BACKFILL_CONVERSATION_EVENT_BUDGET) },
    );
    const item = hydrated.item;
    const kind = item.parent_item?.id ? 'subitem' : 'item';
    const itemBoard = item.board ?? board;
    const previous = itemLifecycles[item.id] ?? null;
    const sourceItemEvents = recordEvents(
      board,
      item,
      kind,
      itemBoard,
      mondayHierarchyDepth(item, itemsById),
      previous,
    );
    if (sourceItemEvents.length > remaining) {
      continuations.push({ itemId: sourceItem.id });
      continue;
    }
    itemEvents.push(...sourceItemEvents);
    itemLifecycles[item.id] = mondayItemLifecycleStatus(itemBoard, item);
    touchedItemIds.add(item.id);
    conversationProgress.push(hydrated.progress);
    if (board.hierarchy_type !== 'multi_level') {
      const subitems = await hydratedSubitemEvents(
        tokens,
        board,
        item,
        boardId,
        options.ctx,
        Math.min(
          subitemEventBudget,
          MONDAY_BOARD_WRITER_EVENT_BUDGET - 1 - activityEvents.length - itemEvents.length,
        ),
        itemLifecycles,
        touchedItemIds,
      );
      itemEvents.push(...subitems.events);
      subitemEventBudget -= subitems.events.length;
      conversationProgress.push(...subitems.progress);
      continuations.push(...subitems.continuations);
    }
  }
  itemLifecycles = pruneMondayItemLifecycles(itemLifecycles, touchedItemIds);
  const events = [schemaEvent, ...activityEvents, ...itemEvents];
  const flattenedRecords =
    board.hierarchy_type === 'multi_level'
      ? items
      : items.flatMap((item) => [item, ...(item.subitems ?? [])]);
  const latestItem = itemEvents
    .map((event) => event.occurredAt.toISOString())
    .sort()
    .at(-1);
  return {
    events,
    conversationProgress,
    continuations,
    stats: {
      boardId,
      hierarchyType: board.hierarchy_type ?? 'classic',
      parentItemCount: flattenedRecords.filter((item) => !item.parent_item?.id).length,
      subitemCount: flattenedRecords.filter((item) => Boolean(item.parent_item?.id)).length,
      updateCount: itemEvents.filter((event) => event.extra?.monday_conversation_kind === 'update')
        .length,
      activityCount: activityEvents.length,
      eventCount: events.length,
      hasMoreItems: Boolean(itemBatch.nextCursor),
      hasMoreActivity,
      cursorRestarted: Boolean(itemBatch.restarted),
    },
    cursor: {
      ...(options.ctx.historySince && { history_since: options.ctx.historySince }),
      activity_since: hasMoreActivity ? cursor.activity_since : to,
      ...(hasMoreActivity && cursor.activity_after_id
        ? { activity_after_id: cursor.activity_after_id }
        : {}),
      activity_recent_logs: [...recentActivity].map(([id, at]) => ({ id, at })),
      ...(hasMoreActivity || Boolean(itemBatch.nextCursor)
        ? {
            activity_scan_kind: 'backfill' as const,
            ...(hasMoreActivity
              ? {
                  activity_scan_from: from,
                  activity_scan_to: to,
                  activity_scan_page: (resumingBackfill ? (cursor.activity_scan_page ?? 1) : 1) + 1,
                }
              : { activity_backfill_complete: true }),
            ...(!itemBatch.nextCursor ? { item_backfill_complete: true } : {}),
          }
        : {}),
      item_since: itemBatch.nextCursor
        ? cursor.item_since
        : (latestItem ?? cursor.item_since ?? to),
      item_lifecycles: itemLifecycles,
      ...(itemBatch.nextCursor
        ? {
            item_page_cursor: itemBatch.nextCursor,
            item_page_cursor_created_at:
              pageCursor && !itemBatch.restarted ? (cursor.item_page_cursor_created_at ?? to) : to,
            item_page_cursor_expires_at:
              pageCursor && !itemBatch.restarted
                ? (cursor.item_page_cursor_expires_at ??
                  new Date(Date.now() + ITEM_PAGE_CURSOR_TTL_MS).toISOString())
                : new Date(Date.now() + ITEM_PAGE_CURSOR_TTL_MS).toISOString(),
          }
        : {}),
    },
  };
}

export const mondayProvider: OAuthIntegrationProvider = {
  id: 'monday',
  displayLabel: NATIVE_PROVIDER_LABELS.monday,
  syncSelectionPolicy: {
    recovery: 'all',
    resolveTarget(selections, target) {
      if (target.resourceType === 'monday.webhook')
        return [{ kind: target.resourceType, externalId: target.externalId }];
      const exact = exactTargetSelections(selections, target);
      if (exact.length > 0) return exact;
      if (target.resourceType === 'monday.item') {
        const [boardId, itemId] = target.externalId.split(':');
        if (
          boardId &&
          itemId &&
          selections.some(
            (selection) => selection.kind === 'monday.board' && selection.externalId === boardId,
          )
        )
          return [{ kind: 'monday.board', externalId: boardId }];
      }
      return [];
    },
  },

  // eslint-disable-next-line @typescript-eslint/require-await
  async startOAuth(input) {
    const env = getEnv();
    if (!env.MONDAY_CLIENT_ID) throw new Error('MONDAY_CLIENT_ID not configured');
    return {
      authorizeUrl: buildAuthorizeUrl({
        clientId: env.MONDAY_CLIENT_ID,
        redirectUri: input.redirectUri,
        state: input.state,
      }),
    };
  },

  async handleOAuthCallback(input: OAuthCallbackInput) {
    const env = getEnv();
    if (!env.MONDAY_CLIENT_ID || !env.MONDAY_CLIENT_SECRET) {
      throw new Error('MONDAY_CLIENT_ID / MONDAY_CLIENT_SECRET not configured');
    }
    const body = await postForm(TOKEN_URL, {
      grant_type: 'authorization_code',
      client_id: env.MONDAY_CLIENT_ID,
      client_secret: env.MONDAY_CLIENT_SECRET,
      code: input.code,
      redirect_uri: input.redirectUri,
    });
    const tokens = tokenFromBody(body);
    const account = await fetchAccountIdentity(tokens);
    if (!tokens.account_id && account?.id && process.env.NODE_ENV !== 'test') {
      await adoptMondayAccountBudget(account.id, tokens.access_token);
      tokens.account_id = account.id;
    }
    const me = await fetchViewerIdentity(tokens);
    const externalAccountId = mondayIdValue(account?.id) ?? mondayIdValue(body.account_id);
    if (!externalAccountId)
      throw new Error('Monday account identity unavailable; reconnect required');
    if (!tokens.account_id && process.env.NODE_ENV !== 'test') {
      await adoptMondayAccountBudget(externalAccountId, tokens.access_token);
    }
    return {
      externalAccountId,
      displayName: `Monday.com — ${account?.slug ?? me?.name ?? externalAccountId}`,
      scopes: SCOPES,
      tokens: { ...tokens, account_id: externalAccountId },
    };
  },

  ...defineResourceAccess({
    async browseResources(integration, tokens, ctx): Promise<ProviderResource[]> {
      const mondayTokens = await ensureAccessToken(
        accountTokens(tokens as MondayTokens, integration.externalAccountId),
        ctx,
      );
      const boards = (await listBoards(mondayTokens))
        .filter((board) => !isSubitemsBoard(board))
        .map((board) => ({
          externalId: board.id,
          label: board.workspace?.name ? `${board.workspace.name} / ${board.name}` : board.name,
          kind: 'monday.board',
          searchText: [
            board.name,
            board.workspace?.name,
            board.board_kind,
            'monday monday.com board items records pulses updates columns subitems',
          ]
            .filter(Boolean)
            .join(' '),
        }));
      const docs = await listDocs(mondayTokens).catch((error: unknown) => {
        if (isMondayUnauthorizedFieldError(error)) return [];
        throw error;
      });
      return [
        ...boards,
        ...docs.map((doc) => ({
          externalId: doc.id,
          label: doc.workspace?.name ? `${doc.workspace.name} / ${doc.name}` : doc.name,
          kind: 'monday.doc',
          searchText: [
            doc.name,
            doc.workspace?.name,
            doc.doc_kind,
            'monday monday.com workdoc workdocs doc document cited evidence',
          ]
            .filter(Boolean)
            .join(' '),
        })),
      ];
    },
  }),

  async backfill({ integration, tokens, selections, ctx }) {
    const mondayTokens = await ensureAccessToken(
      accountTokens(tokens as MondayTokens, integration.externalAccountId),
      ctx,
    );
    const root = ctx;
    const partialFailures: SyncPartialFailure[] = [];
    const continuations: SyncContinuation[] = [];
    for (const selection of selections.filter((item) => item.kind === 'monday.board')) {
      const ctx = root.forSource?.(selection.kind, selection.externalId) ?? root;
      try {
        const cursor = (await ctx.loadCursor(
          `monday.board:${selection.externalId}`,
        )) as MondayCursor;
        const result = await syncBoard(mondayTokens, selection.externalId, cursor, {
          incremental: false,
          ctx,
        });
        await ctx.writeEvents(result.events);
        await persistMondayConversationProgress(
          ctx,
          selection.externalId,
          result.conversationProgress,
        );
        await ctx.recordAudit('monday_board_synced', result.stats);
        const boardContinuations: SyncContinuation[] = [
          ...(result.stats.hasMoreItems || result.stats.hasMoreActivity
            ? [{ resourceType: 'monday.board', externalId: selection.externalId }]
            : []),
          ...mondayConversationContinuationTargets(
            selection.externalId,
            result.conversationProgress,
            result.continuations,
          ),
        ];
        await saveMondayCursorCheckpoint(
          ctx,
          `monday.board:${selection.externalId}`,
          result.cursor,
          boardContinuations,
        );
        continuations.push(...boardContinuations);
      } catch (error) {
        if (error instanceof ProviderRateLimitErrorValue) {
          throw attachSyncContinuations(error, [
            ...continuations,
            {
              resourceType: 'monday.board',
              externalId: selection.externalId,
              surface: 'backfill_restart',
            },
          ]);
        }
        rethrowMondayRateLimit(error);
        partialFailures.push(
          mondaySyncFailure(`monday.board:${selection.externalId}`, 'board', error),
        );
      }
    }
    for (const selection of selections.filter((item) => item.kind === 'monday.doc')) {
      const ctx = root.forSource?.(selection.kind, selection.externalId) ?? root;
      try {
        const cursor = (await ctx.loadCursor(`monday.doc:${selection.externalId}`)) as MondayCursor;
        await syncWorkDoc(mondayTokens, selection.externalId, cursor, ctx);
      } catch (error) {
        if (error instanceof ProviderRateLimitErrorValue) {
          throw attachSyncContinuations(error, [
            ...continuations,
            {
              resourceType: 'monday.doc',
              externalId: selection.externalId,
              surface: 'backfill_restart',
            },
          ]);
        }
        rethrowMondayRateLimit(error);
        partialFailures.push(
          mondaySyncFailure(`monday.doc:${selection.externalId}`, 'document', error),
        );
      }
    }
    if (partialFailures.length === 0 && continuations.length === 0) return undefined;
    return {
      ...(partialFailures.length > 0 ? { partialFailures } : {}),
      ...(continuations.length > 0 ? { continuations } : {}),
    };
  },

  async incrementalSync({ integration, tokens, selections, ctx, target }) {
    const mondayTokens = await ensureAccessToken(
      accountTokens(tokens as MondayTokens, integration.externalAccountId),
      ctx,
    );
    if (target?.resourceType === 'monday.item') {
      const [boardId, itemId, updateId, replyId] = target.externalId.split(':');
      if (boardId && itemId) {
        const continuations = await syncTargetedItem(
          mondayTokens,
          boardId,
          itemId,
          ctx.forSource?.('monday.board', boardId) ?? ctx,
          {
            ...(updateId ? { updateId } : {}),
            ...(replyId ? { replyId } : {}),
            ...(target.reason === 'provider_pagination_continuation' && !target.surface
              ? { surface: 'conversation_continuation' }
              : target.surface
                ? { surface: target.surface }
                : {}),
          },
        );
        return continuations.length > 0 ? { continuations } : undefined;
      }
      return;
    }
    const root = ctx;
    const partialFailures: SyncPartialFailure[] = [];
    const continuations: SyncContinuation[] = [];
    for (const selection of selections.filter(
      (item) =>
        item.kind === 'monday.board' &&
        (!target ||
          (target.resourceType === 'monday.board' && target.externalId === item.externalId)),
    )) {
      const ctx = root.forSource?.(selection.kind, selection.externalId) ?? root;
      try {
        const cursor = (await ctx.loadCursor(
          `monday.board:${selection.externalId}`,
        )) as MondayCursor;
        if (
          cursor.activity_scan_kind === 'backfill' ||
          (target?.reason === 'provider_pagination_continuation' &&
            (!target.surface || target.surface === 'backfill_restart'))
        ) {
          const result = await syncBoard(mondayTokens, selection.externalId, cursor, {
            incremental: target?.surface !== 'backfill_restart',
            ctx,
          });
          await ctx.writeEvents(result.events);
          await persistMondayConversationProgress(
            ctx,
            selection.externalId,
            result.conversationProgress,
          );
          const boardContinuations: SyncContinuation[] = [
            ...(result.stats.hasMoreItems || result.stats.hasMoreActivity
              ? [{ resourceType: 'monday.board', externalId: selection.externalId }]
              : []),
            ...mondayConversationContinuationTargets(
              selection.externalId,
              result.conversationProgress,
              result.continuations,
            ),
          ];
          await saveMondayCursorCheckpoint(
            ctx,
            `monday.board:${selection.externalId}`,
            result.cursor,
            boardContinuations,
          );
          continuations.push(...boardContinuations);
        } else {
          const hasMore = await recoverBoardActivity(
            mondayTokens,
            selection.externalId,
            cursor,
            ctx,
          );
          if (hasMore) {
            continuations.push({
              resourceType: 'monday.board',
              externalId: selection.externalId,
              surface: 'activity_recovery',
            });
          }
        }
      } catch (error) {
        rethrowMondayRateLimit(error);
        partialFailures.push(
          mondaySyncFailure(`monday.board:${selection.externalId}`, 'board', error),
        );
      }
    }
    const dueDocs: { selection: { kind: string; externalId: string }; cursor: MondayCursor }[] = [];
    for (const selection of selections.filter(
      (item) =>
        item.kind === 'monday.doc' &&
        (!target ||
          (target.resourceType === 'monday.doc' && target.externalId === item.externalId)),
    )) {
      const cursor = (await ctx.loadCursor(`monday.doc:${selection.externalId}`)) as MondayCursor;
      if (docReconciliationDue(cursor) || target?.surface === 'backfill_restart') {
        dueDocs.push({ selection, cursor });
      }
    }
    if (target?.resourceType === 'monday.doc' && target.surface === 'backfill_restart') {
      for (const { selection, cursor } of dueDocs) {
        await syncWorkDoc(
          mondayTokens,
          selection.externalId,
          cursor,
          ctx.forSource?.(selection.kind, selection.externalId) ?? ctx,
        );
      }
      return;
    }
    const docMetadata = dueDocs.length
      ? await selectedDocMetadata(
          mondayTokens,
          dueDocs.map(({ selection }) => selection.externalId),
        )
      : new Map<string, MondayDoc>();
    for (const { selection, cursor } of dueDocs) {
      try {
        const metadata = docMetadata.get(selection.externalId);
        if (metadata && cursor.doc_since !== metadata.updated_at) {
          await syncWorkDoc(
            mondayTokens,
            selection.externalId,
            cursor,
            ctx.forSource?.(selection.kind, selection.externalId) ?? ctx,
          );
        } else {
          await ctx.saveCursor(`monday.doc:${selection.externalId}`, {
            ...cursor,
            doc_last_polled_at: new Date().toISOString(),
          });
        }
      } catch (error) {
        rethrowMondayRateLimit(error);
        partialFailures.push(
          mondaySyncFailure(`monday.doc:${selection.externalId}`, 'document', error),
        );
      }
    }
    if (partialFailures.length === 0 && continuations.length === 0) return undefined;
    return {
      ...(partialFailures.length > 0 ? { partialFailures } : {}),
      ...(continuations.length > 0 ? { continuations } : {}),
    };
  },

  // eslint-disable-next-line @typescript-eslint/require-await
  async handleWebhook({ integration, payload }) {
    const events = mondayWebhookEvent(payload);
    const boardId = mondayWebhookBoardId(payload);
    const itemId = mondayWebhookItemId(payload);
    const updateId = mondayWebhookUpdateId(payload);
    const replyId = mondayWebhookReplyId(payload);
    const syncTasks: TargetedSyncTask[] = [];
    if (
      boardId &&
      events[0]?.eventType !== 'update.deleted' &&
      events[0]?.eventType !== 'reply.deleted'
    ) {
      syncTasks.push({
        integrationId: integration.id,
        teamId: integration.teamId,
        triggeredBy: 'webhook',
        resourceType: itemId ? 'monday.item' : 'monday.board',
        externalId: itemId
          ? [boardId, itemId, updateId, replyId].filter(Boolean).join(':')
          : boardId,
        ...(events[0]?.eventType ? { surface: events[0].eventType } : {}),
        reason: itemId ? 'monday_item_webhook' : 'monday_board_webhook',
      });
    }
    return {
      events,
      syncTasks,
      ...(events.some((event) => event.sourceTombstone)
        ? { syncTaskDisposition: 'handled' as const }
        : {}),
    };
  },

  async provisionWebhooks({ integration, tokens, selections, existingSubscriptions, ctx }) {
    const mondayTokens = await ensureAccessToken(
      accountTokens(tokens as MondayTokens, integration.externalAccountId),
      ctx,
    );
    const url = mondayWebhookUrl();
    const existingByKey = new Map(
      (existingSubscriptions ?? [])
        .filter((subscription) => subscription.externalSubscriptionId)
        .map((subscription) => [mondayWebhookKey(subscription), subscription]),
    );
    const active: WebhookSubscription[] = [];
    const boardIds = [
      ...new Set(
        selections
          .filter((selection) => selection.kind === 'monday.board')
          .map((selection) => selection.externalId),
      ),
    ];
    for (const boardId of boardIds) {
      const existingForBoard = MONDAY_WEBHOOK_EVENTS.map((eventType) =>
        existingByKey.get(
          mondayWebhookKey({
            resourceKind: 'monday.board',
            externalResourceId: boardId,
            eventType,
          }),
        ),
      );
      if (existingForBoard.every((subscription) => subscription?.externalSubscriptionId)) {
        active.push(...existingForBoard.filter((subscription) => subscription !== undefined));
        continue;
      }
      const board = await fetchBoard(mondayTokens, boardId);
      if (!board || isSubitemsBoard(board)) continue;
      const boardSubscriptions: WebhookSubscription[] = [];
      let rejectedSubitemsBoard = false;
      for (const eventType of MONDAY_WEBHOOK_EVENTS) {
        const desired = {
          resourceKind: 'monday.board',
          externalResourceId: boardId,
          eventType,
        };
        const existing = existingByKey.get(mondayWebhookKey(desired));
        if (existing) {
          boardSubscriptions.push({
            ...desired,
            externalSubscriptionId: existing.externalSubscriptionId ?? null,
          });
          continue;
        }
        let created: WebhookSubscription;
        try {
          created = await createMondayWebhook(mondayTokens, boardId, eventType, url);
        } catch (error) {
          if (!isMondaySubitemsWebhookError(error)) throw error;
          rejectedSubitemsBoard = true;
          break;
        }
        await ctx?.persistWebhookSubscription(created);
        boardSubscriptions.push(created);
      }
      if (!rejectedSubitemsBoard) active.push(...boardSubscriptions);
    }
    return active;
  },

  async deprovisionWebhook({ integration, tokens, subscription, ctx }) {
    const subscriptionId = subscription.externalSubscriptionId;
    if (!subscriptionId) return;
    const mondayTokens = await ensureAccessToken(
      accountTokens(tokens as MondayTokens, integration.externalAccountId),
      ctx,
    );
    await deleteMondayWebhook(mondayTokens, subscriptionId);
  },
};
