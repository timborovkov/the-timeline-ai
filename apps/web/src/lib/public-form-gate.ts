import { createHash, createHmac } from 'node:crypto';

import * as rateLimit from '@timeline/shared/rate-limit';
import { headers } from 'next/headers';

import { resolveActiveTeam, type TeamMembership } from '@/lib/active-team';
import { auth } from '@/lib/auth';
import { clientIpFromHeaders } from '@/lib/request-ip';
import { turnstileHostnameFromHeaders, verifyTurnstileToken } from '@/lib/turnstile';

type PublicForm = 'support' | 'enterprise';

type RequestHeaders = Awaited<ReturnType<typeof headers>>;

export type PublicFormGate =
  | { ok: false; error: string }
  | {
      ok: true;
      headers: RequestHeaders;
      userId: string | null;
      active: TeamMembership | null;
    };

export function boundedDiagnostic(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  const normalized = value?.trim();
  return normalized ? normalized.slice(0, maxLength) : null;
}

/** Keeps raw IPs and emails out of Redis keys; the unsalted fallback only applies without an auth secret. */
function rateLimitDigest(form: PublicForm, kind: 'identity' | 'ip', value: string): string {
  const input = `${kind}\0${value}`;
  const secret = [process.env.AUTH_SECRET, process.env.NEXTAUTH_SECRET]
    .map((candidate) => candidate?.trim())
    .find((candidate) => candidate !== undefined && candidate.length > 0);
  return secret
    ? createHmac('sha256', secret).update(input).digest('base64url')
    : createHash('sha256').update(`timeline-${form}-rate-limit\0${input}`).digest('base64url');
}

async function limited(form: PublicForm, kind: 'identity' | 'ip', value: string) {
  const result = await rateLimit.checkRateLimit({
    key: rateLimit.rateLimitKey(form, kind, rateLimitDigest(form, kind, value)),
    ...rateLimit.RATE_LIMITS.supportForm,
  });
  return result.ok
    ? null
    : `Too many requests. Try again in ${Math.ceil(result.retryAfterMs / 1000)}s.`;
}

/**
 * Public contact forms admit a submission in this order: IP rate limit, Turnstile, then a rate limit
 * on the signed-in user or the submitted email. The optional session adds workspace context.
 */
export async function gatePublicFormSubmission(input: {
  form: PublicForm;
  formData: FormData;
  email: string;
}): Promise<PublicFormGate> {
  const h = await headers();
  const ip = clientIpFromHeaders(h);
  const ipError = await limited(input.form, 'ip', ip ?? 'unknown');
  if (ipError) return { ok: false, error: ipError };

  const turnstileOk = await verifyTurnstileToken({
    token: input.formData.get('cf-turnstile-response'),
    remoteIp: ip,
    expectedAction: 'support',
    expectedHostname: turnstileHostnameFromHeaders(h),
  });
  if (!turnstileOk) return { ok: false, error: 'Verification failed. Refresh and try again.' };

  const session = await auth();
  const userId = session ? session.user.id : null;
  const active = userId ? (await resolveActiveTeam(userId)).active : null;
  const identityError = await limited(input.form, 'identity', userId ?? input.email);
  if (identityError) return { ok: false, error: identityError };

  return { ok: true, headers: h, userId, active };
}
