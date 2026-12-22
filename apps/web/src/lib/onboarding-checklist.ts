import { cacheKey, cachedJson, deleteCacheKey } from '@timeline/shared/cache';
import {
  orderChecklistItems,
  type FirstRunPath,
  type OnboardingChecklistState,
  type OnboardingStep,
} from '@timeline/shared/onboarding';
import { type TeamScope } from '@timeline/shared/team-scope';

import { safeMarkOnboardingStep } from '@/lib/onboarding';

export const ONBOARDING_CHECKLIST_CACHE_TTL_SECONDS = 30;

const ONBOARDING_STEP_LABELS: Record<OnboardingStep, string> = {
  billing_setup: 'Set up billing (optional on Free)',
  connect_agent: 'Connect your agent',
  first_note: 'Capture one timeline event',
  invite_teammate: 'Invite a teammate',
  telegram: 'Link Telegram',
  slack: 'Install or link Slack',
  email_forwarding: 'Forward email into the timeline',
  first_document: 'Upload a document',
  first_ask: 'Ask the agent a question',
  first_meeting: 'Invite the agent to a call',
  review_proposal: 'Review a proposal',
  daily_digest: 'Set up daily digests',
  first_integration: 'Connect a source or webhook',
};

export interface OnboardingChecklistView {
  canManageBilling?: boolean;
  dismissed: boolean;
  items: { key: string; label: string; completed: boolean }[];
}

export function onboardingChecklistCacheKey(teamId: string, userId: string): string {
  return cacheKey(['onboarding', teamId, userId]);
}

/**
 * Marks a step, then drops the cached checklist. The delete waits for the
 * write: dropping it first would let a concurrent read cache the old state.
 */
export async function markOnboardingStepAndRefreshChecklist(input: {
  scope: Pick<TeamScope, 'onboarding'>;
  step: OnboardingStep;
  teamId: string;
  userId: string;
}): Promise<boolean> {
  const completed = await safeMarkOnboardingStep(input.scope, input.step);
  await deleteCacheKey(onboardingChecklistCacheKey(input.teamId, input.userId));
  return completed;
}

export function toOnboardingChecklistView(
  state: OnboardingChecklistState,
  starterPath?: FirstRunPath | null,
): OnboardingChecklistView {
  const items = state.steps.map((step) => ({
    key: step.step,
    label: ONBOARDING_STEP_LABELS[step.step],
    completed: step.completed,
  }));
  return {
    ...(state.canManageBilling !== undefined ? { canManageBilling: state.canManageBilling } : {}),
    dismissed: state.dismissed,
    items: starterPath ? orderChecklistItems(items, starterPath) : items,
  };
}

export async function loadOnboardingChecklistView(input: {
  teamId: string;
  userId: string;
  getChecklistState: () => Promise<OnboardingChecklistState>;
  starterPath?: FirstRunPath | null;
}): Promise<OnboardingChecklistView> {
  return cachedJson(
    onboardingChecklistCacheKey(input.teamId, input.userId),
    ONBOARDING_CHECKLIST_CACHE_TTL_SECONDS,
    async () => toOnboardingChecklistView(await input.getChecklistState(), input.starterPath),
  );
}
