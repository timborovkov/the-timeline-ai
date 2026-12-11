import * as Sentry from '@sentry/nextjs';

const PRE_ACCEPTANCE_ACTIONS = new Set([
  'accept_invite',
  'accept_legal',
  'confirm_email_verification',
  'resend_email_verification',
  'sign_in',
  'request_password_reset',
  'reset_password',
  'sign_in_with_git_hub',
  'sign_up',
  'submit_support_request',
  'submit_enterprise_enquiry',
]);

// These actions authenticate the real actor with requireAdmin inside their callback.
const PLATFORM_ADMIN_ACTIONS = new Set([
  'platform_admin_rename',
  'platform_admin_suspend',
  'platform_admin_membership',
  'platform_admin_impersonate',
  'platform_admin_team_delete',
  'platform_admin_team_cleanup_retry',
  'platform_admin_team_deletion_followup',
]);

const SUSPENDED_READ_ACTIONS = new Set(['get_document_download_url', 'get_document_preview_url']);

const SENTRY_TRACE_HEADER = /^[0-9a-f]{32}-[0-9a-f]{16}(?:-[01])?$/i;

export interface ServerActionOptions {
  /**
   * Account-level actions (sign-in, invites, billing, connections, agent keys) act as the
   * impersonated user, so an operator must exit impersonation before running them.
   */
  blockDuringImpersonation?: boolean;
}

export async function runSentryServerAction<T>(
  operation: string,
  callback: () => Promise<T> | T,
  options: ServerActionOptions = {},
): Promise<T> {
  const requestHeaders = readRequestHeaders();
  return Sentry.withServerActionInstrumentation(
    operation,
    {
      headers: requestHeaders.then(sentryTraceHeaders),
    },
    async () => {
      if (!PRE_ACCEPTANCE_ACTIONS.has(operation)) {
        await requireCurrentLegalSession(requestHeaders);
      }
      if ((await requestHeaders).has('next-action') && !PLATFORM_ADMIN_ACTIONS.has(operation)) {
        const { getRequestIdentity } = await import('@/lib/auth');
        const { impersonation } = await getRequestIdentity();
        if (
          impersonation &&
          ((impersonation.readOnly && !SUSPENDED_READ_ACTIONS.has(operation)) ||
            options.blockDuringImpersonation === true)
        ) {
          throw new Error('Exit impersonation before performing this account action');
        }
      }
      return callback();
    },
  );
}

function sentryTraceHeaders(input: Headers): Headers {
  const safe = new Headers();
  const trace = input.get('sentry-trace')?.trim();
  if (trace && SENTRY_TRACE_HEADER.test(trace)) safe.set('sentry-trace', trace);
  return safe;
}

async function requireCurrentLegalSession(requestHeaders: Promise<Headers>): Promise<void> {
  // Unit tests invoke exported functions directly, outside the Next.js action
  // transport. Dedicated tests supply Next-Action and exercise this boundary.
  if (process.env.NODE_ENV === 'test' && !(await requestHeaders).has('next-action')) return;
  const [{ auth }, { hasCurrentLegalSession }, { isLegalPublicationReady }, { redirect }] =
    await Promise.all([
      import('@/lib/auth'),
      import('@/lib/auth.config'),
      import('@/lib/legal-publication'),
      import('next/navigation'),
    ]);
  // Match the proxy/auth gate: withheld publication must not send existing
  // sessions into /legal/accept, which immediately redirects away.
  if (!isLegalPublicationReady()) return;
  const session = await auth();
  // Individual actions remain responsible for authentication and authorization.
  // This shared boundary adds the current-document gate for authenticated users.
  if (!session?.user || hasCurrentLegalSession(session.user)) return;
  redirect('/legal/accept?returnTo=%2Fapp');
}

async function readRequestHeaders(): Promise<Headers> {
  try {
    const mod = await import('next/headers');
    if (typeof mod.headers !== 'function') return new Headers();
    return await mod.headers();
  } catch {
    return new Headers();
  }
}
