import { randomBytes } from 'node:crypto';

import {
  constantTimeEqualText,
  hmacSha256Hex,
  signJsonToken,
  verifyJsonToken,
} from '#src/crypto/hmac.js';
import { requireAuthSecret } from '#src/env.js';

const MAX_SKEW_SECONDS = 5 * 60;

export function verifySlackSignature(input: {
  signingSecret: string;
  timestamp: string | null;
  signature: string | null;
  body: string;
  nowSeconds?: number;
}): boolean {
  if (!input.timestamp || !input.signature) return false;
  const ts = Number.parseInt(input.timestamp, 10);
  if (!Number.isFinite(ts)) return false;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > MAX_SKEW_SECONDS) return false;
  return constantTimeEqualText(
    signSlackRequest({
      signingSecret: input.signingSecret,
      timestamp: input.timestamp,
      body: input.body,
    }),
    input.signature,
  );
}

/** Slack's v0 request signature: `v0=` + hex HMAC-SHA256 over `v0:<timestamp>:<body>`. */
export function signSlackRequest(input: {
  signingSecret: string;
  timestamp: string;
  body: string;
}): string {
  return `v0=${hmacSha256Hex(input.signingSecret, `v0:${input.timestamp}:${input.body}`)}`;
}

export interface SlackOAuthState {
  kind: 'install' | 'user_link';
  teamId: string;
  userId: string;
  nonce: string;
  createdAt: number;
}

export function signSlackOAuthState(input: Omit<SlackOAuthState, 'nonce' | 'createdAt'>): string {
  const payload: SlackOAuthState = {
    ...input,
    nonce: randomBytes(16).toString('base64url'),
    createdAt: Date.now(),
  };
  return signJsonToken(payload, requireAuthSecret());
}

export function verifySlackOAuthState(raw: string, maxAgeMs = 15 * 60 * 1000): SlackOAuthState {
  const parsed = verifyJsonToken(raw, requireAuthSecret()) as SlackOAuthState | undefined;
  if (!parsed) throw new Error('invalid_state');
  if (Date.now() - parsed.createdAt > maxAgeMs) throw new Error('expired_state');
  return parsed;
}
