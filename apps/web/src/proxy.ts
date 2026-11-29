import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import NextAuth from 'next-auth';

import { migrateLegacyActiveTeamCookie } from '@/lib/active-team-cookie-migration';
import { authConfig } from '@/lib/auth.config';
import { canonicalHostRedirect } from '@/lib/canonical-host';
import { connectionsLegacyRedirectLocation } from '@/lib/connections';
import { contentSecurityPolicyHeaders } from '@/lib/content-security-policy';
import { rejectInvalidMultipartRequest } from '@/lib/multipart-request';
import {
  parseOnboardingSourceIntent,
  stashOnboardingSourceIntentCookie,
} from '@/lib/onboarding-source-intent';
import { platformRequestGate } from '@/lib/platform-request-gate';
import { classifyPublicAnalyticsPath } from '@/lib/public-analytics-routes';
import { markdownAlternateForPath } from '@/lib/public-site/markdown-alternate';
import { publicDiscoveryRewritePath } from '@/lib/public-site/markdown-path';
import { retiredGuideRedirectLocation } from '@/lib/public-site/retired-guide-redirects';
import {
  hasOversizedContentLength,
  payloadTooLargeResponse,
  REQUEST_BODY_LIMITS,
} from '@/lib/request-body';
import { protectSensitiveLinkResponse } from '@/lib/sensitive-links';
import { applySignupPlanIntentFromRequest } from '@/lib/signup-plan-intent';
import { schedulePersonlessSurfaceRequest } from '@/lib/surface-request-analytics';

type ProxyHandler = (
  request: NextRequest,
  context: NextFetchEvent,
) => Response | null | Promise<Response | null>;

const authProxy = NextAuth(authConfig).auth(async (request) => {
  const denied = await platformRequestGate(request, request.auth);
  if (denied) return denied;
  if (request.auth?.user && request.method === 'POST') {
    const path = request.nextUrl.pathname;
    const limit =
      path === '/api/chat'
        ? REQUEST_BODY_LIMITS.chat
        : path === '/api/search/global'
          ? REQUEST_BODY_LIMITS.globalSearch
          : undefined;
    if (limit && hasOversizedContentLength(request, limit)) return payloadTooLargeResponse();
  }
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-timeline-path', request.nextUrl.pathname);
  requestHeaders.set('x-timeline-method', request.method);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  await migrateLegacyActiveTeamCookie(request, response);
  applySignupPlanIntentFromRequest(request, response);
  if (request.nextUrl.pathname === '/sign-up') {
    const sourceIntent = parseOnboardingSourceIntent(request.nextUrl.searchParams.get('source'));
    if (sourceIntent) {
      stashOnboardingSourceIntentCookie(response, sourceIntent);
    }
  }
  return response;
}) as unknown as ProxyHandler;

const additionalPublicPages = new Set([
  '/docs',
  '/features',
  '/guides',
  '/guides/automate-daily-team-updates-in-slack',
  '/guides/software-project-handover-checklist-template',
  '/guides/summarize-slack-channels',
  '/guides/telegram-summary-bot-for-work-groups',
  '/guides/telegram-vs-slack-for-work',
  '/guides/track-action-items-meetings-slack-email',
  '/guides/decision-log-template',
  '/guides/what-is-a-company-brain',
  '/guides/shared-team-memory-for-claude-code',
  '/help/contact',
  '/help/support',
  '/integrations/websites',
  '/record',
  '/security',
]);

export function isCookieIndependentPublicRead(
  request: Pick<NextRequest, 'method' | 'nextUrl' | 'headers'>,
) {
  if ((request.method !== 'GET' && request.method !== 'HEAD') || request.headers.has('next-action'))
    return false;
  const path = request.nextUrl.pathname;
  if (path === '/.well-known/llms.txt' || path === '/md' || path.startsWith('/md/')) return true;
  if (
    path.endsWith('.md') &&
    !path.startsWith('/api/') &&
    !path.startsWith('/app/') &&
    !path.startsWith('/guest/')
  ) {
    return true;
  }
  return Boolean(classifyPublicAnalyticsPath(path)) || additionalPublicPages.has(path);
}

export const proxy: ProxyHandler = async (request, context) => {
  const redirect = canonicalHostRedirect(request);
  if (redirect) return protectSensitiveLinkResponse(redirect, request.nextUrl.pathname);
  const connectionsLocation = connectionsLegacyRedirectLocation(
    request.nextUrl.pathname,
    request.nextUrl.searchParams,
  );
  if (connectionsLocation) {
    return NextResponse.redirect(new URL(connectionsLocation, request.url), 308);
  }
  const retiredGuideLocation = retiredGuideRedirectLocation(request.nextUrl.pathname);
  if (retiredGuideLocation) {
    return NextResponse.redirect(new URL(retiredGuideLocation, request.url), 308);
  }
  const invalidMultipart = rejectInvalidMultipartRequest(request);
  if (invalidMultipart)
    return protectSensitiveLinkResponse(invalidMultipart, request.nextUrl.pathname);
  const discoveryRewrite = publicDiscoveryRewritePath(request.nextUrl.pathname);
  const response = discoveryRewrite
    ? NextResponse.rewrite(new URL(discoveryRewrite, request.url))
    : isCookieIndependentPublicRead(request)
      ? NextResponse.next()
      : await authProxy(request, context);
  if (response && !request.nextUrl.pathname.startsWith('/api/')) {
    for (const { key, value } of contentSecurityPolicyHeaders(process.env)) {
      response.headers.set(key, value);
    }
    const markdownTwin = markdownAlternateForPath(request.nextUrl.pathname);
    if (markdownTwin && isCookieIndependentPublicRead(request)) {
      response.headers.append('Link', `<${markdownTwin}>; rel="alternate"; type="text/markdown"`);
    }
  }
  schedulePersonlessSurfaceRequest(request, response, context);
  return protectSensitiveLinkResponse(response, request.nextUrl.pathname);
};

export const config = {
  matcher: [
    '/((?!api/health|sentry-tunnel|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
