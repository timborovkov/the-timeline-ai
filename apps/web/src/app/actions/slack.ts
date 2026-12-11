'use server';
import * as slack from '@timeline/shared/slack';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { resolveScope } from '@/lib/action-scope';
import { trackProductEventBestEffort } from '@/lib/analytics';
import { db } from '@/lib/db';
import { safeMarkOnboardingStep } from '@/lib/onboarding';
import { runSentryServerAction } from '@/lib/sentry-action';
import { reportCaughtError } from '@/lib/sentry-report';

const bindSchema = z.object({
  conversationId: z.string().min(1),
});

const idSchema = z.object({
  id: z.uuid(),
});

export async function bindSlackConversationAction(formData: FormData): Promise<void> {
  return runSentryServerAction(
    'bind_slack_conversation',
    async () => {
      const got = await resolveScope();
      if (!got.ok) return;
      const { scope, teamId, userId } = got;
      const parsed = bindSchema.safeParse({ conversationId: formData.get('conversationId') });
      if (!parsed.success) return;
      try {
        await scope.requireMembership('admin');
        await slack.bindSlackConversation({
          db,
          teamId,
          userId,
          conversationId: parsed.data.conversationId,
        });
        await scope.audit.record({
          action: 'slack.settings_change',
          targetType: 'slack_conversation_binding',
          metadata: { action: 'bind', conversation_id: parsed.data.conversationId },
        });
        const completedSlack = await safeMarkOnboardingStep(scope, 'slack');
        if (completedSlack) {
          trackProductEventBestEffort(
            { kind: 'user', userId, teamId },
            'onboarding_step_completed',
            {
              step: 'slack',
              source: 'automatic',
            },
          );
        }
      } catch (err) {
        reportCaughtError(err, { surface: 'server_action', operation: 'bind_slack_conversation' });
        return;
      }
      revalidatePath('/app/team/slack');
      revalidatePath('/app/timeline');
    },
    { blockDuringImpersonation: true },
  );
}

export async function unbindSlackConversationAction(formData: FormData): Promise<void> {
  return runSentryServerAction(
    'unbind_slack_conversation',
    async () => {
      const got = await resolveScope();
      if (!got.ok) return;
      const { scope, teamId } = got;
      const parsed = idSchema.safeParse({ id: formData.get('id') });
      if (!parsed.success) return;
      try {
        await scope.requireMembership('admin');
        await slack.unbindSlackConversation({
          db,
          teamId,
          bindingId: parsed.data.id,
        });
        await scope.audit.record({
          action: 'slack.disconnect',
          targetType: 'slack_conversation_binding',
          targetId: parsed.data.id,
          metadata: { action: 'unbind' },
        });
      } catch (err) {
        reportCaughtError(err, {
          surface: 'server_action',
          operation: 'unbind_slack_conversation',
        });
        return;
      }
      revalidatePath('/app/team/slack');
    },
    { blockDuringImpersonation: true },
  );
}
