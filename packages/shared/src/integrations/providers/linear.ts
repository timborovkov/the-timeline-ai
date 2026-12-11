import { createHash } from 'node:crypto';

import { z } from 'zod';

import { verifyHmacSha256Hex } from '#src/crypto/hmac.js';
import { getEnv } from '#src/env.js';
import {
  ensureFreshOAuthTokens,
  postOAuthTokenForm,
  type OAuthTokenEndpoint,
} from '#src/integrations/oauth-tokens.js';
import { NATIVE_PROVIDER_LABELS } from '#src/integrations/provider-labels.js';
import {
  providerFetch,
  RATE_LIMIT_BODY,
  type ProviderRateLimitPolicy,
} from '#src/integrations/request.js';
import { defineResourceAccess } from '#src/integrations/resource-access.js';
import type { ResourceAccessContext } from '#src/integrations/resource-access.js';
import { exactTargetSelections } from '#src/integrations/selection-policy.js';
import {
  attachSyncContinuation,
  ProviderSyncDeferredError,
  isProviderRateLimitError,
  ProviderAuthorizationError,
} from '#src/integrations/types.js';
import type {
  IntegrationEvent,
  OAuthIntegrationProvider,
  OAuthCallbackInput,
  OAuthStartInput,
  ProviderResource,
  SyncContext,
} from '#src/integrations/types.js';
import { childLogger } from '#src/logger.js';

export const LINEAR_RATE_LIMITS: ProviderRateLimitPolicy = {
  capacityHeaders: [
    { remaining: 'x-ratelimit-requests-remaining', reset: 'x-ratelimit-requests-reset' },
    // Complexity is a per-query cost, not a request count the shared budget can spend down.
    {
      remaining: 'x-ratelimit-complexity-remaining',
      reset: 'x-ratelimit-complexity-reset',
      observe: false,
    },
  ],
  // GraphQL reports quota exhaustion as HTTP 200 with `errors`.
  limitedSuccessBody: (body) => /"errors"\s*:/.test(body) && RATE_LIMIT_BODY.test(body),
};

const fetch = providerFetch('linear', LINEAR_RATE_LIMITS);
const removedIssue = z.object({
  id: z.string().min(1),
  identifier: z.string().optional(),
  updatedAt: z.string().optional(),
  team: z.object({ id: z.string() }).nullish(),
  teamId: z.string().optional(),
});

// Phase 11 — Linear provider.
//
// OAuth 2.0 + GraphQL. Sync surface:
//   - Issues (with state, assignee, priority, project, parent identifier)
//   - Comments
//   - Projects
//   - Webhook → Issue + Comment + Project events
//
// Issue idempotency is by lifecycle bucket plus a content digest for
// same-state title/assignee/… edits. When a status bucket repeats
// (started→completed→started) the key gains `updatedAt` so the reopen is a
// new immutable raw_event. Comments and projects also key by content digest.

const log = childLogger('integrations:linear');

const AUTH_URL = 'https://linear.app/oauth/authorize';
const TOKEN_URL = 'https://api.linear.app/oauth/token';
const GRAPHQL_URL = 'https://api.linear.app/graphql';

const SCOPES = ['read'];

interface LinearTokens {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  expires_at?: number;
}

function parseTokens(
  body: Record<string, unknown>,
  now = Date.now(),
): LinearTokens & { expires_at: number } {
  // Authorization-code credentials rotate daily; never assume a year-long token.
  const expiresIn = body.expires_in;
  if (
    typeof body.access_token !== 'string' ||
    !body.access_token ||
    typeof body.refresh_token !== 'string' ||
    !body.refresh_token ||
    typeof expiresIn !== 'number' ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0 ||
    !Number.isFinite(new Date(now + expiresIn * 1000).getTime())
  )
    throw new Error('Linear token response is invalid');
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    token_type: 'Bearer',
    expires_in: expiresIn,
    expires_at: now + expiresIn * 1000,
    scope: Array.isArray(body.scope)
      ? body.scope.filter((s): s is string => typeof s === 'string').join(' ')
      : typeof body.scope === 'string'
        ? body.scope
        : SCOPES.join(' '),
  };
}

function needsTokenRefresh(tokens: LinearTokens): boolean {
  return Boolean(
    tokens.refresh_token && (!tokens.expires_at || tokens.expires_at <= Date.now() + 60_000),
  );
}

async function refreshAccessToken(tokens: LinearTokens): Promise<LinearTokens> {
  const env = getEnv();
  if (
    !env.LINEAR_CLIENT_ID ||
    !env.LINEAR_CLIENT_SECRET ||
    !tokens.refresh_token ||
    !needsTokenRefresh(tokens)
  )
    return tokens;
  const now = Date.now();
  const body = await postOAuthTokenForm(tokenEndpoint, {
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
    client_id: env.LINEAR_CLIENT_ID,
    client_secret: env.LINEAR_CLIENT_SECRET,
  });
  return { ...tokens, ...parseTokens(body, now) };
}

/** Linear rotates the refresh token on every refresh, so refreshing without persistence would lose it. */
function ensureAccessToken(
  tokens: LinearTokens,
  ctx?: ResourceAccessContext,
): Promise<LinearTokens> {
  return ensureFreshOAuthTokens(tokens, ctx, {
    needsRefresh: (current) => {
      const env = getEnv();
      return (
        Boolean(env.LINEAR_CLIENT_ID && env.LINEAR_CLIENT_SECRET) && needsTokenRefresh(current)
      );
    },
    refresh: refreshAccessToken,
    withoutPersistence: 'throw',
    persistenceRequiredMessage: 'Linear token refresh requires credential persistence',
    persistUnchanged: true,
  });
}

const tokenEndpoint: OAuthTokenEndpoint = {
  provider: 'linear',
  fetch,
  url: TOKEN_URL,
  isAuthorizationFailure: (status) => status === 400 || status === 401,
  failureMessage: (status) => `Linear token request failed (${String(status)})`,
  parseSuccess: (text) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('Linear token response is invalid');
    return parsed as Record<string, unknown>;
  },
};

async function gql<T>(
  tokens: LinearTokens,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tokens.access_token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401) throw new ProviderAuthorizationError('linear');
    throw new Error(`Linear GraphQL request failed (${String(res.status)})`);
  }
  const json = JSON.parse(text) as { data?: T; errors?: { message: string }[] };
  if (json.errors && json.errors.length > 0) {
    throw new Error('Linear GraphQL returned errors');
  }
  if (!json.data) throw new Error('Linear GraphQL returned no data');
  return json.data;
}

interface LinearIssueNode {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  url: string;
  updatedAt: string;
  priority?: number | null;
  priorityLabel?: string | null;
  state: { id: string; name: string; type: string };
  assignee?: { id: string; name: string; email?: string | null } | null;
  team: { id: string; key: string; name: string };
  project?: { id: string; name: string } | null;
  parent?: { id: string; identifier: string } | null;
}

interface LinearCommentNode {
  id: string;
  body: string;
  url: string;
  updatedAt: string;
  user?: { id: string; name: string; email?: string | null } | null;
  issue: { id: string; identifier: string; title: string };
}

interface LinearProjectNode {
  id: string;
  name: string;
  description?: string | null;
  url: string;
  updatedAt: string;
  state: string;
  targetDate?: string | null;
  startDate?: string | null;
  lead?: { id: string; name: string } | null;
}

interface LinearCursor {
  updated_after?: string;
  /** Last observed team and lifecycle bucket per issue. Older cursors contain only the bucket. */
  issue_statuses?: Record<string, string>;
}

const LINEAR_ISSUE_STATUS_CURSOR_CAP = 5_000;

function pruneIssueStatuses(
  map: Record<string, string>,
  keepIds: ReadonlySet<string>,
): Record<string, string> {
  const entries = Object.entries(map);
  if (entries.length <= LINEAR_ISSUE_STATUS_CURSOR_CAP) return map;
  const next: Record<string, string> = {};
  for (const id of keepIds) {
    const value = map[id];
    if (value) next[id] = value;
  }
  // Always retain a recent suffix so reopen detection survives a cap prune.
  for (const [id, value] of entries.slice(-Math.floor(LINEAR_ISSUE_STATUS_CURSOR_CAP / 2))) {
    next[id] = value;
  }
  return next;
}

const ISSUE_FIELDS = `
  id identifier title description url updatedAt priority priorityLabel
  state { id name type }
  assignee { id name email }
  team { id key name }
  project { id name }
  parent { id identifier }
`;

const COMMENT_FIELDS = `
  id body url updatedAt
  user { id name email }
  issue { id identifier title }
`;

const PROJECT_FIELDS = `
  id name description url updatedAt state targetDate startDate
  lead { id name }
`;

async function paginate<T extends { updatedAt: string }>(
  tokens: LinearTokens,
  build: (after: string | null) => { query: string; variables: Record<string, unknown> },
  read: (data: unknown) => {
    nodes: T[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  },
  onPage: (nodes: T[]) => Promise<void>,
  progress: {
    ctx: SyncContext;
    key: string;
    teamIds: string[];
    state?: () => Record<string, unknown>;
  },
  cap = 10,
): Promise<string> {
  let saved = (await progress.ctx.loadCursor(`${progress.key}.page`)) as {
    after?: string;
    complete?: boolean;
    since?: string | null;
    latest?: string;
    selectionKey?: string;
  };
  const selectionKey = [...progress.teamIds].sort().join(',') + (progress.ctx.historySince ?? '');
  if ((saved.after || saved.complete) && saved.selectionKey !== selectionKey) saved = {};
  if (saved.complete) return saved.latest ?? '';
  let after: string | null = saved.after ?? null;
  let latest = saved.latest ?? '';
  const firstTeam = progress.teamIds[0];
  if (!firstTeam) throw new Error('linear_missing_selected_team');
  const continuation = {
    resourceType: 'linear.team',
    externalId: firstTeam,
    surface: progress.key,
  };
  let since: string | null | undefined = saved.since;
  try {
    for (let i = 0; i < cap; i++) {
      const built = build(after);
      if (since === undefined)
        since = typeof built.variables.since === 'string' ? built.variables.since : null;
      if (since !== null) built.variables.since = since;
      const data = await gql<unknown>(tokens, built.query, built.variables);
      const page = read(data);
      if (page.nodes.length > 0) await onPage(page.nodes);
      for (const node of page.nodes) if (node.updatedAt > latest) latest = node.updatedAt;
      if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) {
        await progress.ctx.saveCursor(`${progress.key}.page`, {
          complete: true,
          since,
          latest,
          selectionKey,
          ...progress.state?.(),
        });
        return latest;
      }
      after = page.pageInfo.endCursor;
      const checkpoint = { after, since, latest, selectionKey, ...progress.state?.() };
      await progress.ctx.saveCursor(`${progress.key}.page`, checkpoint);
    }
    throw new ProviderSyncDeferredError([continuation]);
  } catch (error) {
    if (error instanceof Error) throw attachSyncContinuation(error, continuation);
    throw error;
  }
}

function linearPriorityLabel(
  n: number | null | undefined,
): 'low' | 'medium' | 'high' | 'urgent' | null {
  // Linear: 0=No priority, 1=Urgent, 2=High, 3=Medium, 4=Low
  switch (n) {
    case 1:
      return 'urgent';
    case 2:
      return 'high';
    case 3:
      return 'medium';
    case 4:
      return 'low';
    default:
      return null;
  }
}

function linearStatus(stateType: string): 'open' | 'in_progress' | 'done' | 'cancelled' {
  switch (stateType) {
    case 'started':
      return 'in_progress';
    case 'completed':
      return 'done';
    case 'canceled':
      return 'cancelled';
    default:
      return 'open';
  }
}

function linearIssueRevisionDigest(
  node: Pick<
    LinearIssueNode,
    'title' | 'description' | 'priority' | 'assignee' | 'project' | 'parent' | 'team'
  >,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        title: node.title,
        description: node.description ?? null,
        priority: node.priority ?? null,
        assignee: node.assignee?.id ?? null,
        project: node.project?.id ?? null,
        parent: node.parent?.id ?? null,
        team: node.team.id,
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

function linearIssueDedupKey(
  node: Pick<
    LinearIssueNode,
    | 'id'
    | 'updatedAt'
    | 'state'
    | 'title'
    | 'description'
    | 'priority'
    | 'assignee'
    | 'project'
    | 'parent'
    | 'team'
  >,
  opts?: { forceTransition?: boolean },
): string {
  const status = linearStatus(node.state.type);
  if (opts?.forceTransition) {
    return `linear:issue:${node.id}:${status}:${node.updatedAt}`;
  }
  const revision = linearIssueRevisionDigest(node);
  return `linear:issue:${node.id}:${status}:${revision}`;
}

function linearCommentBodyDigest(body: string): string {
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
}

function issueToEvent(
  node: LinearIssueNode,
  opts?: { forceTransition?: boolean },
): IntegrationEvent {
  const actor: { externalId?: string; name?: string; email?: string } | null = node.assignee
    ? {
        externalId: node.assignee.id,
        name: node.assignee.name,
        ...(node.assignee.email ? { email: node.assignee.email } : {}),
      }
    : null;
  const stateType = node.state.type;
  let eventType = 'issue.updated';
  if (stateType === 'completed' || stateType === 'canceled') eventType = `issue.${stateType}`;
  const priority = linearPriorityLabel(node.priority);
  return {
    dedupKey: linearIssueDedupKey(node, opts),
    provider: 'linear',
    signalClass: 'captured_work',
    externalObjectId: node.id,
    externalEventId: node.updatedAt,
    eventType,
    occurredAt: new Date(node.updatedAt),
    actor,
    contentText: `Linear ${node.identifier}: ${node.title}${node.description ? `\n\n${node.description}` : ''}`,
    extra: {
      linear: {
        kind: 'issue',
        identifier: node.identifier,
        url: node.url,
        state: { name: node.state.name, type: node.state.type, id: node.state.id },
        priority: node.priority ?? null,
        priority_label: node.priorityLabel ?? null,
        team: { key: node.team.key, name: node.team.name, id: node.team.id },
        project: node.project ?? null,
        parent: node.parent ?? null,
      },
    },
    objectMap: {
      type: 'task',
      canonicalName: `${node.identifier}: ${node.title}`,
      displayTitle: node.title,
      externalId: node.id,
      status: linearStatus(stateType),
      priority,
      url: node.url,
      aliases: [node.identifier],
      metadata: {
        linear_record_kind: 'issue',
        linear_identifier: node.identifier,
        linear_team_id: node.team.id,
        linear_team_key: node.team.key,
        linear_project_id: node.project?.id ?? null,
      },
    },
  };
}

function commentToEvent(node: LinearCommentNode): IntegrationEvent {
  const actor: { externalId?: string; name?: string; email?: string } | null = node.user
    ? {
        externalId: node.user.id,
        name: node.user.name,
        ...(node.user.email ? { email: node.user.email } : {}),
      }
    : null;
  const bodyDigest = linearCommentBodyDigest(node.body);
  return {
    dedupKey: `linear:comment:${node.id}:${bodyDigest}`,
    provider: 'linear',
    signalClass: 'finding',
    externalObjectId: `${node.issue.id}#comment:${node.id}`,
    externalEventId: node.updatedAt,
    eventType: 'comment.updated',
    occurredAt: new Date(node.updatedAt),
    actor,
    contentText: `Linear ${node.issue.identifier} comment: ${node.body}`,
    extra: {
      linear: {
        kind: 'comment',
        url: node.url,
        issue: node.issue,
      },
    },
  };
}

function linearProjectRevisionDigest(
  node: Pick<LinearProjectNode, 'name' | 'description' | 'lead' | 'startDate' | 'targetDate'>,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        name: node.name,
        description: node.description ?? null,
        lead: node.lead?.id ?? null,
        startDate: node.startDate ?? null,
        targetDate: node.targetDate ?? null,
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

function projectToEvent(node: LinearProjectNode): IntegrationEvent {
  const actor: { externalId?: string; name?: string } | null = node.lead
    ? { externalId: node.lead.id, name: node.lead.name }
    : null;
  const revision = linearProjectRevisionDigest(node);
  return {
    dedupKey: `linear:project:${node.id}:${node.state}:${revision}`,
    provider: 'linear',
    signalClass: 'pulse',
    externalObjectId: node.id,
    externalEventId: node.updatedAt,
    eventType: `project.${node.state}`,
    occurredAt: new Date(node.updatedAt),
    actor,
    contentText: `Linear project "${node.name}"${node.description ? `\n\n${node.description}` : ''}`,
    extra: {
      linear: {
        kind: 'project',
        url: node.url,
        state: node.state,
        start_date: node.startDate ?? null,
        target_date: node.targetDate ?? null,
      },
    },
    objectMap: {
      type: 'project',
      canonicalName: node.name,
      externalId: node.id,
      status:
        node.state === 'completed' ? 'done' : node.state === 'canceled' ? 'cancelled' : 'open',
      url: node.url,
      metadata: {
        linear_record_kind: 'project',
        linear_state: node.state,
        linear_start_date: node.startDate ?? null,
        linear_target_date: node.targetDate ?? null,
      },
    },
  };
}

function buildAuthorizeUrl(input: OAuthStartInput): string {
  const env = getEnv();
  if (!env.LINEAR_CLIENT_ID) throw new Error('LINEAR_CLIENT_ID not configured');
  const url = new URL(AUTH_URL);
  url.searchParams.set('client_id', env.LINEAR_CLIENT_ID);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', SCOPES.join(','));
  url.searchParams.set('state', input.state);
  url.searchParams.set('actor', 'application');
  return url.toString();
}

function teamHistoryFilter(
  ctx: SyncContext,
  ids: string[],
  scope: (ids: string) => string,
): string[] {
  if (!ctx.forSource || !ctx.historySince) return [];
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const floor = ctx.forSource('linear.team', id).historySince ?? ctx.historySince;
    const group = groups.get(floor) ?? [];
    group.push(id);
    groups.set(floor, group);
  }
  if ([...groups.keys()].every((floor) => floor === ctx.historySince)) return [];
  return [
    'or: [' +
      [...groups]
        .map(
          ([floor, teams]) =>
            '{ ' +
            scope(JSON.stringify(teams)) +
            ', updatedAt: { gte: ' +
            JSON.stringify(floor) +
            ' } }',
        )
        .join(', ') +
      ']',
  ];
}

async function paginateIssues(
  tokens: LinearTokens,
  since: string | null,
  teamIds: string[],
  ctx: SyncContext,
  issueStatuses: Record<string, string>,
): Promise<{ latest: string; issueStatuses: Record<string, string> }> {
  let latest = since ?? '';
  const pageState = (await ctx.loadCursor('linear.issues.page')) as {
    issue_statuses?: Record<string, string>;
  };
  let statuses = { ...issueStatuses, ...pageState.issue_statuses };
  const filterClauses: string[] = [];
  if (since) filterClauses.push('updatedAt: { gt: $since }');
  if (teamIds.length > 0) filterClauses.push('team: { id: { in: $teamIds } }');
  filterClauses.push(...teamHistoryFilter(ctx, teamIds, (ids) => `team: { id: { in: ${ids} } }`));
  const filter = filterClauses.length > 0 ? `filter: { ${filterClauses.join(', ')} },` : '';
  const argSig = ['$after: String'];
  if (since) argSig.push('$since: DateTimeOrDuration!');
  if (teamIds.length > 0) argSig.push('$teamIds: [ID!]!');
  const query = `query Issues(${argSig.join(', ')}) {
    issues(first: 50, after: $after, ${filter} orderBy: updatedAt) {
      nodes { ${ISSUE_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }`;
  const pagedLatest = await paginate<LinearIssueNode>(
    tokens,
    (after) => {
      const v: Record<string, unknown> = { after };
      if (since) v.since = new Date(Date.parse(since) - 1000).toISOString();
      if (teamIds.length > 0) v.teamIds = teamIds;
      return { query, variables: v };
    },
    (data) =>
      (
        data as {
          issues: {
            nodes: LinearIssueNode[];
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
          };
        }
      ).issues,
    async (nodes) => {
      const touched = new Set<string>();
      await ctx.writeEvents(
        nodes.map((node) => {
          const previous = statuses[node.id];
          const status = linearStatus(node.state.type);
          const teamStatus = node.team.id + ':' + status;
          const event = issueToEvent(node, {
            forceTransition:
              previous !== undefined && previous !== status && previous !== teamStatus,
          });
          statuses[node.id] = teamStatus;
          touched.add(node.id);
          return event;
        }),
      );
      for (const n of nodes) if (n.updatedAt > latest) latest = n.updatedAt;
      statuses = pruneIssueStatuses(statuses, touched);
    },
    { ctx, key: 'linear.issues', teamIds, state: () => ({ issue_statuses: statuses }) },
  );
  return { latest: pagedLatest > latest ? pagedLatest : latest, issueStatuses: statuses };
}

async function paginateComments(
  tokens: LinearTokens,
  since: string | null,
  teamIds: string[],
  ctx: SyncContext,
): Promise<string> {
  let latest = since ?? '';
  const filterClauses: string[] = [];
  if (since) filterClauses.push('updatedAt: { gt: $since }');
  if (teamIds.length > 0) filterClauses.push('issue: { team: { id: { in: $teamIds } } }');
  filterClauses.push(
    ...teamHistoryFilter(ctx, teamIds, (ids) => `issue: { team: { id: { in: ${ids} } } }`),
  );
  const filter = filterClauses.length > 0 ? `filter: { ${filterClauses.join(', ')} },` : '';
  const argSig = ['$after: String'];
  if (since) argSig.push('$since: DateTimeOrDuration!');
  if (teamIds.length > 0) argSig.push('$teamIds: [ID!]!');
  const query = `query Comments(${argSig.join(', ')}) {
    comments(first: 50, after: $after, ${filter} orderBy: updatedAt) {
      nodes { ${COMMENT_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }`;
  const pagedLatest = await paginate<LinearCommentNode>(
    tokens,
    (after) => {
      const v: Record<string, unknown> = { after };
      if (since) v.since = new Date(Date.parse(since) - 1000).toISOString();
      if (teamIds.length > 0) v.teamIds = teamIds;
      return { query, variables: v };
    },
    (data) =>
      (
        data as {
          comments: {
            nodes: LinearCommentNode[];
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
          };
        }
      ).comments,
    async (nodes) => {
      await ctx.writeEvents(nodes.map(commentToEvent));
      for (const n of nodes) if (n.updatedAt > latest) latest = n.updatedAt;
    },
    { ctx, key: 'linear.comments', teamIds },
  );
  return pagedLatest > latest ? pagedLatest : latest;
}

async function paginateProjects(
  tokens: LinearTokens,
  since: string | null,
  teamIds: string[],
  ctx: SyncContext,
): Promise<string> {
  let latest = since ?? '';
  const filterClauses: string[] = [];
  if (since) filterClauses.push('updatedAt: { gt: $since }');
  if (teamIds.length > 0) filterClauses.push('accessibleTeams: { id: { in: $teamIds } }');
  filterClauses.push(
    ...teamHistoryFilter(ctx, teamIds, (ids) => `accessibleTeams: { id: { in: ${ids} } }`),
  );
  const filter = filterClauses.length > 0 ? `filter: { ${filterClauses.join(', ')} },` : '';
  const argSig = ['$after: String'];
  if (since) argSig.push('$since: DateTimeOrDuration!');
  if (teamIds.length > 0) argSig.push('$teamIds: [ID!]!');
  const query = `query Projects(${argSig.join(', ')}) {
    projects(first: 50, after: $after, ${filter} orderBy: updatedAt) {
      nodes { ${PROJECT_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }`;
  const pagedLatest = await paginate<LinearProjectNode>(
    tokens,
    (after) => {
      const v: Record<string, unknown> = { after };
      if (since) v.since = new Date(Date.parse(since) - 1000).toISOString();
      if (teamIds.length > 0) v.teamIds = teamIds;
      return { query, variables: v };
    },
    (data) =>
      (
        data as {
          projects: {
            nodes: LinearProjectNode[];
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
          };
        }
      ).projects,
    async (nodes) => {
      await ctx.writeEvents(nodes.map(projectToEvent));
      for (const n of nodes) if (n.updatedAt > latest) latest = n.updatedAt;
    },
    { ctx, key: 'linear.projects', teamIds },
  );
  return pagedLatest > latest ? pagedLatest : latest;
}

export function verifyLinearSignature(body: string, signature: string | null): boolean {
  const env = getEnv();
  if (!env.LINEAR_WEBHOOK_SECRET || !signature || !/^[a-f0-9]{64}$/.test(signature)) return false;
  return verifyHmacSha256Hex(env.LINEAR_WEBHOOK_SECRET, body, signature);
}

export const linearProvider: OAuthIntegrationProvider = {
  id: 'linear',
  displayLabel: NATIVE_PROVIDER_LABELS.linear,
  syncSelectionPolicy: {
    recovery: 'shared_cursor',
    resolveTarget(selections, target) {
      if (target.reason === 'provider_pagination_continuation') return selections;
      return exactTargetSelections(selections, target);
    },
  },

  // eslint-disable-next-line @typescript-eslint/require-await
  async startOAuth(input) {
    return { authorizeUrl: buildAuthorizeUrl(input) };
  },

  async handleOAuthCallback(input: OAuthCallbackInput) {
    const env = getEnv();
    if (!env.LINEAR_CLIENT_ID || !env.LINEAR_CLIENT_SECRET) {
      throw new Error('LINEAR_CLIENT_ID / LINEAR_CLIENT_SECRET not configured');
    }
    const body = await postOAuthTokenForm(tokenEndpoint, {
      grant_type: 'authorization_code',
      code: input.code,
      client_id: env.LINEAR_CLIENT_ID,
      client_secret: env.LINEAR_CLIENT_SECRET,
      redirect_uri: input.redirectUri,
    });
    const tokens = parseTokens(body);
    // externalAccountId MUST be the stable Linear org id so reconnects
    // upsert on the existing integration row. A random fallback would
    // silently produce duplicate integrations every reconnect — fail
    // the OAuth flow instead and let the user retry.
    let orgName: string;
    let orgId: string;
    try {
      const data = await gql<{
        viewer: { organization: { id: string; name: string }; email: string };
      }>(tokens, `query { viewer { organization { id name } email } }`);
      orgName = `Linear — ${data.viewer.organization.name}`;
      orgId = data.viewer.organization.id;
    } catch (err) {
      if (isProviderRateLimitError(err)) throw err;
      log.warn({ err }, 'failed to fetch linear viewer');
      throw new Error(
        'linear_viewer_lookup_failed: could not resolve the authenticated org id from viewer — reconnect and try again',
      );
    }
    return {
      externalAccountId: orgId,
      displayName: orgName,
      scopes: SCOPES,
      tokens: tokens as unknown as Record<string, unknown>,
      accessTokenExpiresAt: new Date(tokens.expires_at),
    };
  },

  ...defineResourceAccess({
    async browseResources(_integration, tokens, ctx): Promise<ProviderResource[]> {
      // Paginate `teams`. Linear caps a single page at 100; without
      // following `pageInfo.endCursor` orgs with >100 teams would have
      // teams beyond page 1 silently dropped — and PUT /selections rejects
      // anything outside this set. Cap at 20 pages = 2000 teams (well past
      // any realistic Linear org).
      const linearTokens = await ensureAccessToken(tokens as LinearTokens, ctx);
      const all: { id: string; name: string; key: string }[] = [];
      let after: string | null = null;
      const seen = new Set<string>();
      for (;;) {
        const variables: Record<string, unknown> = { after };
        const query = `query Teams($after: String) {
        teams(first: 100, after: $after) {
          nodes { id name key }
          pageInfo { hasNextPage endCursor }
        }
      }`;
        const data = await gql<{
          teams: {
            nodes: { id: string; name: string; key: string }[];
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
          };
        }>(linearTokens, query, variables);
        all.push(...data.teams.nodes);
        if (!data.teams.pageInfo.hasNextPage)
          return all.map((t) => ({
            externalId: t.id,
            label: `${t.name} (${t.key})`,
            kind: 'linear.team',
          }));
        if (!data.teams.pageInfo.endCursor || seen.has(data.teams.pageInfo.endCursor))
          throw new Error('Linear team pagination cursor is invalid');
        after = data.teams.pageInfo.endCursor;
        seen.add(after);
      }
    },
  }),

  async backfill({ tokens, selections, ctx }) {
    const teamIds = selections.filter((s) => s.kind === 'linear.team').map((s) => s.externalId);
    // Opt-in only: an integration with no linear.team selections syncs
    // nothing. Without this guard, paginate* drops the team filter when
    // teamIds is empty and pulls the entire org — inconsistent with the
    // webhook path (which drops empty-selection events).
    if (teamIds.length === 0) return;
    const linearTokens = await ensureAccessToken(tokens as LinearTokens, ctx);
    const cursor = (await ctx.loadCursor('linear.issues')) as LinearCursor;
    const issues = await paginateIssues(
      linearTokens,
      ctx.historySince ?? null,
      teamIds,
      ctx,
      cursor.issue_statuses ?? {},
    );
    const latestComments = await paginateComments(
      linearTokens,
      ctx.historySince ?? null,
      teamIds,
      ctx,
    );
    const latestProjects = await paginateProjects(
      linearTokens,
      ctx.historySince ?? null,
      teamIds,
      ctx,
    );
    if (issues.latest) {
      await ctx.saveCursor('linear.issues', {
        updated_after: issues.latest,
        issue_statuses: issues.issueStatuses,
      });
    }
    if (latestComments) await ctx.saveCursor('linear.comments', { updated_after: latestComments });
    if (latestProjects) await ctx.saveCursor('linear.projects', { updated_after: latestProjects });
    for (const key of ['linear.issues', 'linear.comments', 'linear.projects'])
      await ctx.saveCursor(`${key}.page`, {});
  },

  async incrementalSync({ tokens, selections, ctx }) {
    const teamIds = selections.filter((s) => s.kind === 'linear.team').map((s) => s.externalId);
    if (teamIds.length === 0) return;
    const linearTokens = await ensureAccessToken(tokens as LinearTokens, ctx);
    const fallback = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const issuesCursor = (await ctx.loadCursor('linear.issues')) as LinearCursor;
    const commentsCursor = (await ctx.loadCursor('linear.comments')) as LinearCursor;
    const projectsCursor = (await ctx.loadCursor('linear.projects')) as LinearCursor;
    const issuesSince = issuesCursor.updated_after ?? fallback;
    const commentsSince = commentsCursor.updated_after ?? fallback;
    const projectsSince = projectsCursor.updated_after ?? fallback;
    const issues = await paginateIssues(
      linearTokens,
      issuesSince,
      teamIds,
      ctx,
      issuesCursor.issue_statuses ?? {},
    );
    const latestComments = await paginateComments(linearTokens, commentsSince, teamIds, ctx);
    const latestProjects = await paginateProjects(linearTokens, projectsSince, teamIds, ctx);
    await ctx.saveCursor('linear.issues', {
      updated_after: issues.latest || issuesSince,
      issue_statuses: issues.issueStatuses,
    });
    await ctx.saveCursor('linear.comments', { updated_after: latestComments || commentsSince });
    await ctx.saveCursor('linear.projects', { updated_after: latestProjects || projectsSince });
    for (const key of ['linear.issues', 'linear.comments', 'linear.projects'])
      await ctx.saveCursor(`${key}.page`, {});
  },

  // eslint-disable-next-line @typescript-eslint/require-await
  async handleWebhook({ payload }) {
    const p = payload as {
      action?: string;
      type?: string;
      data?: Record<string, unknown>;
      updatedFrom?: Record<string, unknown>;
      createdAt?: string;
    };
    if (!p.data) return [];
    switch (p.type) {
      case 'Issue': {
        if (p.action === 'remove') {
          const parsed = removedIssue.safeParse(p.data);
          if (!parsed.success) return [];
          const node = parsed.data;
          const teamId = node.team?.id ?? node.teamId;
          const removedAt = p.createdAt ?? node.updatedAt;
          if (!teamId || !removedAt || !Number.isFinite(Date.parse(removedAt))) return [];
          return [
            {
              provider: 'linear',
              signalClass: 'captured_work',
              eventType: 'issue.removed',
              externalObjectId: node.id,
              externalEventId: removedAt,
              occurredAt: new Date(removedAt),
              dedupKey: 'linear:issue:' + node.id + ':removed:' + removedAt,
              contentText: 'Removed Linear issue ' + (node.identifier ?? node.id),
              extra: {
                linear: { kind: 'issue', team: { id: teamId }, identifier: node.identifier },
              },
            },
          ];
        }
        const node = p.data as unknown as LinearIssueNode;
        if (!node.id || !node.updatedAt) return [];
        const updatedFrom = p.updatedFrom;
        const forceTransition =
          p.action === 'restore' ||
          Boolean(
            updatedFrom &&
            ['stateId', 'state', 'teamId', 'archivedAt'].some((key) =>
              Object.hasOwn(updatedFrom, key),
            ),
          );
        return [issueToEvent(node, { forceTransition })];
      }
      case 'Comment': {
        const node = p.data as unknown as LinearCommentNode;
        if (!node.id || !node.updatedAt) return [];
        return [commentToEvent(node)];
      }
      case 'Project': {
        const node = p.data as unknown as LinearProjectNode;
        if (!node.id || !node.updatedAt) return [];
        return [projectToEvent(node)];
      }
      default:
        return [];
    }
  },
};
