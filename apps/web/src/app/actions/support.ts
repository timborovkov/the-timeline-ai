'use server';

import { supportRequests } from '@timeline/db';
import { getEnv } from '@timeline/shared/env';
import { sendMessage } from '@timeline/shared/messaging';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { boundedDiagnostic, gatePublicFormSubmission } from '@/lib/public-form-gate';
import { runSentryServerAction } from '@/lib/sentry-action';
import {
  parseErrorReference,
  parseSupportSurface,
  SUPPORT_SURFACES,
  supportSurfacePath,
} from '@/lib/support-context';

export interface SupportFormState {
  ok?: boolean;
  error?: string;
  warning?: string;
  requestReference?: string;
}

const requestTypes = ['technical_support', 'sales', 'billing', 'security', 'other'] as const;

const supportSchema = z.object({
  requestType: z.enum(requestTypes),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().max(240).pipe(z.email()),
  message: z.string().trim().min(20).max(5000),
  surface: z.enum(SUPPORT_SURFACES).optional().or(z.literal('')),
  errorReference: z
    .string()
    .trim()
    .max(128)
    .regex(/^[a-zA-Z0-9._:-]+$/)
    .optional()
    .or(z.literal('')),
  company: z.string().trim().max(0),
});

export async function submitSupportRequestAction(
  _prev: SupportFormState,
  formData: FormData,
): Promise<SupportFormState> {
  return runSentryServerAction('submit_support_request', async () => {
    const parsed = supportSchema.safeParse({
      requestType: formData.get('requestType'),
      name: formData.get('name'),
      email: formData.get('email'),
      message: formData.get('message'),
      surface: formData.get('surface') ?? undefined,
      errorReference: formData.get('errorReference') ?? undefined,
      company: formData.get('company') ?? '',
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Check the form and try again.' };
    }

    const gate = await gatePublicFormSubmission({
      form: 'support',
      formData,
      email: parsed.data.email,
    });
    if (!gate.ok) return { error: gate.error };
    const { headers: h, userId, active } = gate;
    const surface = parseSupportSurface(parsed.data.surface);
    const currentPage = surface ? supportSurfacePath(surface) : null;
    const errorReference = parseErrorReference(parsed.data.errorReference);

    const env = getEnv();
    const release = boundedDiagnostic(env.SENTRY_RELEASE, 160);
    const userAgent = boundedDiagnostic(h.get('user-agent'), 512);
    const row = await db
      .insert(supportRequests)
      .values({
        requestType: parsed.data.requestType,
        name: parsed.data.name,
        email: parsed.data.email,
        message: parsed.data.message,
        currentPage,
        userId,
        teamId: active?.teamId ?? null,
        context: {
          teamRole: active?.role ?? null,
          surface,
          errorReference,
          release,
          userAgent,
        },
      })
      .returning({ id: supportRequests.id });

    const requestId = row[0]?.id;
    if (!requestId) return { error: 'Could not save support request. Please try again.' };

    if (!env.SUPPORT_EMAIL) {
      await db
        .update(supportRequests)
        .set({ emailError: 'Support delivery is not configured.' })
        .where(eq(supportRequests.id, requestId));
      return {
        ok: true,
        requestReference: requestId,
        warning: 'Your request was saved, but email delivery is currently unavailable.',
      };
    }

    const sent = await sendMessage(
      'support_request',
      {
        supportEmail: env.SUPPORT_EMAIL,
        requestId,
        requestType: parsed.data.requestType,
        name: parsed.data.name,
        email: parsed.data.email,
        message: parsed.data.message,
        surface,
        errorReference,
        release,
        userId,
        teamId: active?.teamId ?? null,
        teamRole: active?.role ?? null,
      },
      {
        db,
        teamId: active?.teamId ?? null,
        userId,
        dedupeKey: `support_request:${requestId}`,
      },
    );

    if (!sent.ok) {
      await db
        .update(supportRequests)
        .set({ emailError: sent.error })
        .where(eq(supportRequests.id, requestId));
      return {
        ok: true,
        requestReference: requestId,
        warning: 'Your request was saved, but email delivery is currently unavailable.',
      };
    }

    await db
      .update(supportRequests)
      .set({ emailSentAt: new Date(), emailError: null })
      .where(eq(supportRequests.id, requestId));

    return { ok: true, requestReference: requestId };
  });
}
