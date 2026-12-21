import { teamInvites, teams, users } from '@timeline/db';
import { shouldRedirectToSetup } from '@timeline/shared/onboarding';
import { isPlatformAdminEmail } from '@timeline/shared/platform-admin/identity';
import { withTeam } from '@timeline/shared/team-scope';
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';

import { AppShell } from '@/components/app-shell';
import { ClearPlanIntent } from '@/components/clear-plan-intent';
import { PlanIntentPrompt } from '@/components/plan-intent-prompt';
import { QueryProvider } from '@/components/query-provider';
import { resolveActiveTeam } from '@/lib/active-team';
import { appMetadataForTeam } from '@/lib/app-metadata';
import { readAppRegion } from '@/lib/app-region';
import { auth, getRequestIdentity } from '@/lib/auth';
import { getRequestBillingSummary, type RequestBillingSummary } from '@/lib/billing-summary';
import { db } from '@/lib/db';
import { retryOwnedTeamFreeGrantsAfterSignIn } from '@/lib/email-verification';
import { firstRunGuideProps } from '@/lib/first-run-status';
import { getNavAttentionSummary } from '@/lib/hub-status';
import { getUserLegalAcceptance, hasCurrentLegalAcceptance } from '@/lib/legal';
import { isLegalPublicationReady } from '@/lib/legal-publication';
import { resolvePlanIntentPrompt, shouldClearPlanIntentCookie } from '@/lib/plan-intent-prompt';
import { reportCaughtError } from '@/lib/sentry-report';
import { SIDEBAR_COOKIE_KEY, sidebarExpandedFromCookie } from '@/lib/sidebar-preference';
import { readSignupPlanIntent } from '@/lib/signup-plan-intent';
import { DEFAULT_TIMEZONE } from '@/lib/timezones';

export async function generateMetadata(): Promise<Metadata> {
  const session = await auth();
  if (!session?.user) {
    return appMetadataForTeam(null);
  }

  const { active } = await resolveActiveTeam(session.user.id);
  return appMetadataForTeam(active?.teamName ?? null);
}

export default async function AppLayout({
  children,
  modal,
}: {
  children: ReactNode;
  modal: ReactNode;
}) {
  const { impersonation, session: realSession } = await getRequestIdentity();
  const session = await auth();
  if (!session?.user) redirect('/sign-in');

  const [legal, activeTeam, currentUsers, cookieStore] = await Promise.all([
    getUserLegalAcceptance(session.user.id),
    resolveActiveTeam(session.user.id),
    db
      .select({ email: users.email, emailVerified: users.emailVerified })
      .from(users)
      .where(eq(users.id, session.user.id))
      .limit(1),
    cookies(),
  ]);
  if (isLegalPublicationReady() && (!legal || !hasCurrentLegalAcceptance(legal))) {
    redirect('/legal/accept');
  }

  const { active, memberships } = activeTeam;
  const currentUser = currentUsers[0];
  const currentEmail = currentUser?.email ? currentUser.email.toLowerCase() : null;
  const freeGrantClaim =
    currentUser?.emailVerified && !impersonation
      ? retryOwnedTeamFreeGrantsAfterSignIn({
          db,
          userId: session.user.id,
          emailVerified: currentUser.emailVerified,
        }).catch((err: unknown) => {
          reportCaughtError(err, { surface: 'layout', operation: 'free_grant_claim' });
        })
      : Promise.resolve();
  // Solo signup and removed members land on Welcome to name a workspace.
  // Platform admin lives under (platform)/app/admin and does not need this shell.
  if (!active) {
    await freeGrantClaim;
    redirect('/onboarding');
  }

  const scope = withTeam(db, active.teamId, session.user.id);
  const badges = getNavAttentionSummary(active.teamId, session.user.id).catch((err: unknown) => {
    console.error('[app-shell] failed to load navigation attention badges', err);
    reportCaughtError(err, { surface: 'layout', operation: 'nav_attention_summary' });
    return {};
  });
  const inbox = loadInboxPreview(scope);
  const shellData = Promise.all([
    currentEmail ? loadRecipientInvites(currentEmail) : [],
    loadGettingStartedGuide(scope, session.user.id),
    scope.calendar
      .getCalendarSettings()
      .then((settings) => settings.defaultTimezone)
      .catch((err: unknown) => {
        console.error('[app-shell] failed to load calendar settings', err);
        reportCaughtError(err, { surface: 'layout', operation: 'calendar_settings' });
        return DEFAULT_TIMEZONE;
      }),
    readSignupPlanIntent(),
    readAppRegion(),
  ]);
  // Rejections (including the onboarding redirect) surface at the await below.
  shellData.catch(() => undefined);
  // A Free grant claimed on this load changes the billing state the shell reads next.
  await freeGrantClaim;
  const billingShell = loadBillingShell(scope, Boolean(impersonation?.readOnly));
  const [recipientInvites, gettingStarted, workspaceTimezone, planIntentCookie, region] =
    await shellData;

  const sidebarInitiallyExpanded = sidebarExpandedFromCookie(
    cookieStore.get(SIDEBAR_COOKIE_KEY)?.value,
  );
  return (
    <QueryProvider>
      <AppShell
        active={active}
        memberships={memberships}
        recipientInvites={recipientInvites.map((invite) => ({
          id: invite.id,
          teamName: invite.teamName,
          role: invite.role === 'owner' ? 'member' : invite.role,
          expiresAt: invite.expiresAt.toISOString(),
          invitedBy: invite.inviterName ?? invite.inviterEmail,
        }))}
        user={{
          name: session.user.name,
          email: currentUser?.email ?? session.user.email,
          emailVerified: currentUser?.emailVerified ?? null,
        }}
        badges={badges}
        inbox={inbox}
        workspaceTimezone={workspaceTimezone}
        region={region}
        sidebarInitiallyExpanded={sidebarInitiallyExpanded}
        billingSummary={billingShell.then(({ sidebar }) => sidebar)}
        platformAdmin={showPlatformAdmin(
          currentUser,
          realSession?.user.email,
          Boolean(impersonation),
        )}
        impersonation={
          impersonation
            ? {
                email: impersonation.user.email,
                teamName: impersonation.teamName,
                readOnly: impersonation.readOnly,
                expiresAt: impersonation.session.expiresAt.toISOString(),
              }
            : null
        }
        gettingStarted={gettingStarted}
        planIntentContent={
          planIntentCookie && (
            <Suspense fallback={null}>
              <ShellPlanIntent
                intent={planIntentCookie}
                teamId={active.teamId}
                teamName={active.teamName}
                billing={billingShell}
              />
            </Suspense>
          )
        }
      >
        {children}
        {modal}
      </AppShell>
    </QueryProvider>
  );
}

async function loadRecipientInvites(email: string) {
  return db
    .select({
      id: teamInvites.id,
      role: teamInvites.role,
      expiresAt: teamInvites.expiresAt,
      teamName: teams.name,
      inviterName: users.name,
      inviterEmail: users.email,
    })
    .from(teamInvites)
    .innerJoin(teams, eq(teams.id, teamInvites.teamId))
    .innerJoin(users, eq(users.id, teamInvites.invitedByUserId))
    .where(
      and(
        sql`lower(${teamInvites.email}) = ${email}`,
        isNull(teamInvites.acceptedAt),
        isNull(teamInvites.revokedAt),
        gt(teamInvites.expiresAt, new Date()),
        ne(teamInvites.role, 'owner'),
      ),
    );
}

async function loadGettingStartedGuide(scope: ReturnType<typeof withTeam>, userId: string) {
  const firstRun = await scope.onboarding.getFirstRun().catch((err: unknown) => {
    reportCaughtError(err, { surface: 'layout', operation: 'first_run' });
    return null;
  });
  if (shouldRedirectToSetup({ firstRun, userId })) {
    redirect('/onboarding');
  }
  return firstRunGuideProps(firstRun);
}

async function loadInboxPreview(scope: ReturnType<typeof withTeam>) {
  try {
    const [unreadCount, notifications] = await Promise.all([
      scope.objects.unreadNotificationCount(),
      scope.objects.listNotifications({ limit: 5 }),
    ]);
    return {
      unreadCount,
      notifications: notifications.map((notification) => ({
        id: notification.id,
        kind: notification.kind,
        summary: notification.summary,
        entityId: notification.entityId,
        agentSuggestionId: notification.agentSuggestionId,
        payload: notification.payload,
        createdAt: notification.createdAt.toISOString(),
        readAt: notification.readAt?.toISOString() ?? null,
      })),
    };
  } catch (err) {
    console.error('[app-shell] failed to load inbox preview', err);
    reportCaughtError(err, { surface: 'layout', operation: 'inbox_preview' });
    return { unreadCount: 0, notifications: [] };
  }
}

interface BillingShellState {
  sidebar: RequestBillingSummary['sidebar'] | null;
  accountPlanId: string;
  hasPolarSubscription: boolean;
  canManageBilling: boolean;
}

async function loadBillingShell(
  scope: ReturnType<typeof withTeam>,
  readOnlyImpersonation: boolean,
): Promise<BillingShellState> {
  if (readOnlyImpersonation) {
    return {
      sidebar: null,
      accountPlanId: 'free',
      hasPolarSubscription: false,
      canManageBilling: false,
    };
  }
  try {
    const role = await scope.requireMembership();
    const canManage = role === 'owner' || role === 'admin';
    // Shared with Home in the same request; recorded charges stay on Team and Usage.
    const shared = await getRequestBillingSummary(scope.teamId, scope.userId, canManage);
    // Home can start the shared read before the Free grant claim finishes. Only a restricted
    // Free account can be that stale read, so the shell reads it again after the claim.
    const dash =
      shared.account.planId === 'free' && shared.account.billingState === 'restricted'
        ? await scope.billing.getDashboardSummary({ canManageBilling: canManage })
        : shared;
    return {
      sidebar: dash.sidebar,
      accountPlanId: dash.account.planId,
      hasPolarSubscription: Boolean(dash.account.polarSubscriptionId),
      canManageBilling: canManage,
    };
  } catch (err) {
    console.error('[app-shell] failed to load billing summary', err);
    reportCaughtError(err, { surface: 'layout', operation: 'billing_summary' });
    return {
      sidebar: null,
      accountPlanId: 'free',
      hasPolarSubscription: false,
      canManageBilling: false,
    };
  }
}

async function ShellPlanIntent({
  billing,
  intent,
  teamId,
  teamName,
}: {
  intent: NonNullable<Awaited<ReturnType<typeof readSignupPlanIntent>>>;
  teamId: string;
  teamName: string;
  billing: Promise<BillingShellState>;
}) {
  const { planIntent, clearPlanIntent } = shellPlanIntentProps({
    billingShell: await billing,
    intent,
    teamName,
  });
  return (
    <>
      <ClearPlanIntent active={clearPlanIntent} />
      {planIntent && <PlanIntentPrompt teamId={teamId} {...planIntent} />}
    </>
  );
}

function shellPlanIntentProps(input: {
  intent: Awaited<ReturnType<typeof readSignupPlanIntent>>;
  teamName: string;
  billingShell: BillingShellState;
}) {
  const prompt = resolvePlanIntentPrompt({
    intent: input.intent,
    accountPlanId: input.billingShell.accountPlanId,
    hasPolarSubscription: input.billingShell.hasPolarSubscription,
    canManageBilling: input.billingShell.canManageBilling,
    teamName: input.teamName,
  });
  return {
    planIntent: prompt
      ? {
          planId: prompt.planId,
          title: prompt.title,
          body: prompt.body,
          ctaLabel: prompt.ctaLabel,
          href: prompt.href,
        }
      : null,
    clearPlanIntent: shouldClearPlanIntentCookie({
      intent: input.intent,
      accountPlanId: input.billingShell.accountPlanId,
      hasPolarSubscription: input.billingShell.hasPolarSubscription,
    }),
  };
}

function showPlatformAdmin(
  user: { email: string; emailVerified: Date | null } | undefined,
  realEmail: string | null | undefined,
  impersonating: boolean,
): boolean {
  return Boolean(
    !impersonating &&
    user?.emailVerified &&
    realEmail?.toLowerCase() === user.email.toLowerCase() &&
    isPlatformAdminEmail(user.email),
  );
}
