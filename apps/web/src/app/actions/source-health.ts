'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { activeScope } from '@/lib/action-scope';
import { requireRedisQueue } from '@/lib/queue';
import { runSentryServerAction } from '@/lib/sentry-action';

export async function repairSourceIndex(form: FormData) {
  return runSentryServerAction('repair_source_index', async () => {
    const parsed = z
      .object({
        kind: z.enum(['source', 'object', 'calendar', 'document']),
        key: z.string().max(100),
      })
      .safeParse({ kind: form.get('kind'), key: form.get('key') });
    if (!parsed.success) return;
    const scope = await activeScope();
    if (!scope) return;
    const [jobs, queue] = await Promise.all([
      scope.sourceHealth.indexJobs(parsed.data.kind, parsed.data.key),
      requireRedisQueue(),
    ]);
    await Promise.all(jobs.map((job) => queue.enqueueEmbedJob(job)));
    revalidatePath('/app/connections/health');
  });
}
