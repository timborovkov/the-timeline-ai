'use server';
import * as onboarding from '@timeline/shared/onboarding';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { activeScope } from '@/lib/action-scope';
import { runSentryServerAction } from '@/lib/sentry-action';

const stepSchema = z.enum(onboarding.ONBOARDING_STEPS);
const redirectSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.startsWith('/app/'), 'Invalid redirect');

export async function dismissOnboardingChecklistAction(): Promise<void> {
  return runSentryServerAction('dismiss_onboarding_checklist', async () => {
    const scope = (await activeScope())?.onboarding;
    if (!scope) return;
    await scope.dismissChecklist();
    revalidatePath('/app');
  });
}

export async function reopenOnboardingChecklistAction(): Promise<void> {
  return runSentryServerAction('reopen_onboarding_checklist', async () => {
    const scope = (await activeScope())?.onboarding;
    if (!scope) redirect('/sign-in');
    await scope.reopenChecklist();
    revalidatePath('/app');
    redirect('/app');
  });
}

export async function openOnboardingStepAction(formData: FormData): Promise<void> {
  return runSentryServerAction('open_onboarding_step', async () => {
    const scope = (await activeScope())?.onboarding;
    if (!scope) redirect('/sign-in');
    const step = stepSchema.safeParse(formData.get('step'));
    const href = redirectSchema.safeParse(formData.get('href'));
    if (step.success) {
      await scope.markStepComplete(step.data);
      revalidatePath('/app');
    }
    redirect(href.success ? href.data : '/app');
  });
}
