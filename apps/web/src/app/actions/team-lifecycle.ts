'use server';

import {
  beginTeamDeletion,
  retryTeamLifecycle,
  recordTeamDeletionFollowup,
} from '@timeline/shared/team-lifecycle';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { resolveScope } from '@/lib/action-scope';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/platform-admin';
import { runSentryServerAction } from '@/lib/sentry-action';

export async function requestTeamDeletionAction(data: FormData) {
  return runSentryServerAction('team_deletion_request', async () => {
    const got = await resolveScope();
    if (!got.ok)
      throw new Error(got.reason === 'signed_out' ? 'Sign in required' : 'No active team');
    const teamId = z.uuid().parse(data.get('teamId'));
    if (teamId !== got.teamId) throw new Error('Team changed; reload settings');
    if (data.get('confirmed') !== 'yes') throw new Error('Confirm the loss of access');
    await got.scope.lifecycle.requestDeletion(z.string().parse(data.get('confirmation')));
    redirect('/team-deletion-requested');
  });
}

export async function deleteTeamAction(data: FormData) {
  return runSentryServerAction('platform_admin_team_delete', async () => {
    const actor = await requireAdmin();
    const teamId = z.uuid().parse(data.get('teamId'));
    if (data.get('confirmed') !== 'yes') throw new Error('Confirm permanent deletion');
    await beginTeamDeletion(db, actor, {
      teamId,
      confirmation: data.get('confirmation'),
      reason: data.get('reason'),
    });
    redirect(`/app/admin/teams/${teamId}`);
  });
}

export async function retryTeamCleanupAction(data: FormData) {
  return runSentryServerAction('platform_admin_team_cleanup_retry', async () => {
    const actor = await requireAdmin();
    const teamId = z.uuid().parse(data.get('teamId'));
    await retryTeamLifecycle(db, actor, teamId);
    redirect(`/app/admin/teams/${teamId}`);
  });
}

export async function recordDeletionFollowupAction(data: FormData) {
  return runSentryServerAction('platform_admin_team_deletion_followup', async () => {
    const actor = await requireAdmin();
    const teamId = z.uuid().parse(data.get('teamId'));
    await recordTeamDeletionFollowup(db, actor, {
      teamId,
      category: data.get('category'),
      status: data.get('status'),
      reference: data.get('reference'),
      expiresAt: data.get('expiresAt') === '' ? undefined : (data.get('expiresAt') ?? undefined),
    });
    redirect(`/app/admin/teams/${teamId}`);
  });
}
