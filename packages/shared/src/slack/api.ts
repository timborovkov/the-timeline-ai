import { deferChatDelivery } from '#src/conversation-surfaces/deferred-delivery.js';
import { getEnv } from '#src/env.js';
import { retryAtFromHeaders } from '#src/http/request-budget.js';
import { providerApplicationKey } from '#src/integrations/provider-descriptors.js';
import {
  currentProviderRequestContext,
  providerFetch,
  withProviderRequestContext,
  type ProviderRateLimitPolicy,
} from '#src/integrations/request.js';
import type { SlackFile } from '#src/slack/types.js';
/** Shared by the Slack chat client and native Slack sync, which spend the same app budgets. */
export const SLACK_RATE_LIMITS: ProviderRateLimitPolicy = {
  returnLimitedResponses: true,
  limitedSuccessBody: (body) => /"error"\s*:\s*"ratelimited"/.test(body),
  operation: (url) =>
    url.hostname === 'slack.com' && url.pathname.startsWith('/api/')
      ? url.pathname.split('/').at(-1)
      : undefined,
  pacedOperations: new Set(['conversations.history', 'conversations.replies']),
};

const externalFetch = providerFetch('slack', SLACK_RATE_LIMITS);

function slackFetch(
  input: string | URL,
  init?: RequestInit,
  maxResponseBytes = 8 * 1024 * 1024,
): Promise<Response> {
  return externalFetch(input, init, { maxResponseBytes, timeoutMs: 30_000 });
}

export interface SlackConversation {
  id: string;
  name?: string;
  is_channel?: boolean;
  is_group?: boolean;
  is_im?: boolean;
  is_mpim?: boolean;
  is_member?: boolean;
}

export interface SlackUserProfile {
  id: string;
  name?: string;
  real_name?: string;
  profile?: {
    email?: string;
    image_72?: string;
    real_name?: string;
    display_name?: string;
  };
}

export interface SlackResponse {
  ok: boolean;
  error?: string;
  response_metadata?: { next_cursor?: string };
}

function deterministicSlackApiResponse(method: string): SlackResponse | undefined {
  if (process.env.NODE_ENV === 'production' || process.env.E2E_DETERMINISTIC_SLACK_API !== '1') {
    return undefined;
  }
  if (method === 'conversations.list') {
    return {
      ok: true,
      channels: [
        { id: 'C_E2E_LAUNCH', name: 'launch', is_channel: true, is_member: true },
        { id: 'C_E2E_SUPPORT', name: 'support', is_channel: true, is_member: true },
        { id: 'C_E2E_PRIVATE', name: 'private-plans', is_group: true, is_member: false },
      ],
    } as SlackResponse;
  }
  if (method === 'conversations.info') {
    return {
      ok: true,
      channel: { id: 'C_E2E_SUPPORT', name: 'support', is_channel: true, is_member: true },
    } as SlackResponse;
  }
  return undefined;
}

async function responseBufferWithLimit(res: Response, maxBytes?: number): Promise<Buffer> {
  if (maxBytes !== undefined) {
    const len = res.headers.get('content-length');
    if (len) {
      const n = Number.parseInt(len, 10);
      if (Number.isFinite(n) && n > maxBytes) throw new Error('file_oversize');
    }
  }

  if (res.body === null) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (maxBytes !== undefined && buf.length > maxBytes) throw new Error('file_oversize');
    return buf;
  }

  const reader: Pick<
    ReadableStreamDefaultReader<Uint8Array>,
    'read' | 'cancel' | 'releaseLock'
  > = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (maxBytes !== undefined && total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('file_oversize');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

type SlackFormBody = Record<string, string | number | boolean | undefined>;

/**
 * One Slack Web API form call. Slack signals rate limits either as HTTP 429 or as
 * `error: "ratelimited"`; `rateLimited` maps both to the caller's own error type.
 */
export async function callSlackWebApi<T extends SlackResponse>(input: {
  transport: (url: string, init: RequestInit) => Promise<Response>;
  token: string;
  method: string;
  body: SlackFormBody;
  rateLimited: (res: Response) => Error;
}): Promise<T> {
  const res = await input.transport(`https://slack.com/api/${input.method}`, {
    method: 'POST',
    headers: {
      ...(input.token ? { authorization: `Bearer ${input.token}` } : {}),
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(
      Object.entries(input.body).flatMap(([key, value]) =>
        value === undefined ? [] : ([[key, String(value)]] as [string, string][]),
      ),
    ).toString(),
  });
  if (res.status === 429) throw input.rateLimited(res);
  const json = (await res.json()) as T;
  if (json.error === 'ratelimited') throw input.rateLimited(res);
  if (!res.ok || !json.ok)
    throw new Error(`Slack ${input.method} failed: ${json.error ?? res.status}`);
  return json;
}

export class SlackApi {
  private readonly token: string;
  private readonly accountId: string | undefined;
  private readonly deferRateLimits: boolean;
  constructor(token: string, accountId?: string, deferRateLimits = true) {
    this.token = token;
    this.accountId = accountId;
    this.deferRateLimits = deferRateLimits;
  }

  private async call<T extends SlackResponse>(method: string, body: SlackFormBody): Promise<T> {
    const deterministic = deterministicSlackApiResponse(method);
    if (deterministic) return deterministic as T;

    const inherited = currentProviderRequestContext();
    const accountId =
      this.accountId ?? (inherited?.provider === 'slack' ? inherited.externalAccountId : undefined);
    const response = await withProviderRequestContext(
      {
        provider: 'slack',
        purpose:
          inherited?.provider === 'slack'
            ? inherited.purpose
            : method === 'oauth.v2.access'
              ? 'setup'
              : 'chat',
        appKey: providerApplicationKey('slack', getEnv()),
        ...(accountId ? { externalAccountId: accountId } : {}),
      },
      () =>
        callSlackWebApi<T>({
          transport: (url, init) =>
            slackFetch(url, init).catch((error: unknown) => {
              if (error instanceof Error && 'retryAt' in error) throw error;
              if (method === 'chat.postMessage')
                throw Object.assign(new Error('Slack delivery outcome unknown'), {
                  code: 'delivery_outcome_unknown',
                  cause: error,
                });
              throw error;
            }),
          token: this.token,
          method,
          body,
          rateLimited: (res) =>
            Object.assign(new Error('Slack rate limited'), {
              retryAt: retryAtFromHeaders(res.headers),
            }),
        }),
    );
    return response;
  }

  async oauthV2Access(input: {
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
  }): Promise<SlackOAuthAccessResponse> {
    const grant = await this.call<SlackOAuthAccessResponse>('oauth.v2.access', {
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
    });
    // Identity-only grants are consumed immediately and store no access token.
    if (grant.access_token) assertSlackPersistentGrant(grant);
    return grant;
  }

  async authTest(): Promise<{
    ok: true;
    team_id: string;
    user_id: string;
    bot_id?: string;
    url?: string;
  }> {
    return this.call('auth.test', {});
  }

  async usersInfo(user: string): Promise<SlackUserProfile | null> {
    const res = await this.call<SlackResponse & { user?: SlackUserProfile }>('users.info', {
      user,
    });
    return res.user ?? null;
  }

  async conversationsInfo(channel: string): Promise<SlackConversation | null> {
    const res = await this.call<SlackResponse & { channel?: SlackConversation }>(
      'conversations.info',
      { channel },
    );
    return res.channel ?? null;
  }

  async conversationsList(types = 'public_channel,private_channel'): Promise<SlackConversation[]> {
    const out: SlackConversation[] = [];
    let cursor: string | undefined;
    const seen = new Set<string>();
    for (;;) {
      const res = await this.call<SlackResponse & { channels?: SlackConversation[] }>(
        'conversations.list',
        { types, limit: 200, exclude_archived: true, cursor },
      );
      out.push(...(res.channels ?? []));
      cursor = res.response_metadata?.next_cursor ?? undefined;
      if (!cursor) return out;
      if (seen.has(cursor)) throw new Error('Slack channel pagination cursor repeated');
      seen.add(cursor);
    }
  }

  async conversationsOpen(users: string): Promise<{ id: string }> {
    const res = await this.call<SlackResponse & { channel?: { id?: string } }>(
      'conversations.open',
      { users },
    );
    const id = res.channel?.id;
    if (!id) throw new Error('Slack conversations.open failed: missing channel');
    return { id };
  }

  async postMessage(input: {
    channel: string;
    text: string;
    thread_ts?: string;
    response_url?: string;
    response_type?: 'ephemeral' | 'in_channel';
    blocks?: unknown[];
  }): Promise<void> {
    try {
      await this.deliverMessage(input);
    } catch (error) {
      if (
        this.deferRateLimits &&
        (await deferChatDelivery(
          {
            provider: 'slack',
            token: this.token,
            ...(this.accountId ? { accountId: this.accountId } : {}),
            method: 'send',
            body: input,
          },
          error,
        ))
      )
        return;
      throw error;
    }
  }

  private async deliverMessage(input: Parameters<SlackApi['postMessage']>[0]): Promise<void> {
    if (input.response_url) {
      const responseUrl = input.response_url;
      const response = await withProviderRequestContext(
        {
          provider: 'slack',
          purpose: 'chat',
          appKey: providerApplicationKey('slack', getEnv()),
          ...(this.accountId ? { externalAccountId: this.accountId } : {}),
        },
        () =>
          slackFetch(responseUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text: input.text,
              mrkdwn: false,
              response_type: input.response_type ?? 'ephemeral',
              ...(input.blocks ? { blocks: input.blocks } : {}),
              ...(input.thread_ts ? { thread_ts: input.thread_ts } : {}),
            }),
          }),
      ).catch((error: unknown) => {
        if (error instanceof Error && 'retryAt' in error) throw error;
        throw Object.assign(new Error('Slack delivery outcome unknown'), {
          code: 'delivery_outcome_unknown',
          cause: error,
        });
      });
      if (response.status === 429)
        throw Object.assign(new Error('Slack rate limited'), {
          retryAt: retryAtFromHeaders(response.headers),
        });
      if (!response.ok) throw new Error(`Slack response delivery failed: ${response.status}`);
      return;
    }
    await this.call('chat.postMessage', {
      channel: input.channel,
      text: input.text,
      mrkdwn: false,
      thread_ts: input.thread_ts,
    });
  }

  async addReaction(input: { channel: string; timestamp: string; name: string }): Promise<void> {
    await this.call('reactions.add', {
      channel: input.channel,
      timestamp: input.timestamp,
      name: input.name,
    });
  }

  async downloadFile(file: SlackFile, maxBytes?: number): Promise<Buffer> {
    const url = file.url_private_download ?? file.url_private;
    if (!url) throw new Error('Slack file has no private download URL');
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== 'files.slack.com' ||
      parsed.port ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error('Slack file has an unsupported private download URL');
    }
    const res = await slackFetch(
      url,
      { headers: { authorization: `Bearer ${this.token}` } },
      maxBytes,
    );
    if (!res.ok) throw new Error(`Slack file download failed: ${res.status}`);
    return responseBufferWithLimit(res, maxBytes);
  }
}

export interface SlackOAuthAccessResponse extends SlackResponse {
  ok: true;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
  bot_user_id?: string;
  app_id?: string;
  team?: { id: string; name?: string };
  enterprise?: { id: string; name?: string };
  authed_user?: {
    id: string;
    access_token?: string;
    scope?: string;
    refresh_token?: string;
    expires_in?: number;
  };
}

/** Reject a grant we cannot keep usable instead of discarding its refresh token. */
export function assertSlackPersistentGrant(grant: SlackOAuthAccessResponse): void {
  if (
    grant.refresh_token !== undefined ||
    grant.expires_in !== undefined ||
    grant.authed_user?.refresh_token !== undefined ||
    grant.authed_user?.expires_in !== undefined
  ) {
    throw new Error('slack_token_rotation_unsupported');
  }
}
