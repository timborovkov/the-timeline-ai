import { websiteRuns, type Db } from '@timeline/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { verifyHmacSha256Hex } from '#src/crypto/hmac.js';
import { allowsMissingFirecrawlApiKey, getEnv } from '#src/env.js';
import { validatePublicUrl } from '#src/http/public-url.js';
import { runGuardedJob } from '#src/platform-admin/runtime.js';
import { enqueueWebsiteScanJob } from '#src/queue/queues.js';
import { withTeam } from '#src/team-scope.js';
import { authorizeWebsitePrincipal } from '#src/websites/authorization.js';

export const WEBSITE_PROVIDER_RECOVERY_MS = 15 * 60_000;

export function firecrawlWebhookConfig() {
  const env = getEnv();
  // A loopback Firecrawl instance cannot call a public ingress; preserve bounded local execution.
  if (allowsMissingFirecrawlApiKey(env) && !env.FIRECRAWL_WEBHOOK_SECRET) return undefined;
  const url = new URL('/api/webhooks/firecrawl', env.AUTH_URL).toString();
  if (!env.FIRECRAWL_WEBHOOK_SECRET || !url.startsWith('https:') || validatePublicUrl(url))
    throw new Error('Firecrawl webhooks require a signing secret and public HTTPS app origin');
  return { url, events: ['completed'] };
}

export function verifyFirecrawlSignature(
  body: string,
  signature: string | null,
  secret: string,
): boolean {
  if (!signature || !/^sha256=[\da-f]{64}$/i.test(signature)) return false;
  // Firecrawl's hex digest is accepted in either case.
  return verifyHmacSha256Hex(secret, body, signature.slice('sha256='.length).toLowerCase());
}

const notification = z.object({
  id: z.string().min(1).max(512),
  type: z.literal('crawl.completed'),
});

/** Called only after signature verification; payload content never becomes evidence. */
export async function acceptFirecrawlWebhook(db: Db, payload: unknown): Promise<void> {
  const parsed = notification.safeParse(payload);
  if (!parsed.success) return;
  // Resolve the original principal from an existing provider checkpoint, never callback metadata.
  const [run] = await db
    .select()
    .from(websiteRuns)
    .where(eq(websiteRuns.providerCrawlId, parsed.data.id));
  if (!run || run.finishedAt) return;
  const job = {
    teamId: run.teamId,
    userId: run.requestedBy,
    scanId: run.id,
    ...(run.platformOperatorSessionId
      ? { platformOperatorSessionId: run.platformOperatorSessionId }
      : {}),
  };
  await runGuardedJob(
    job,
    async () => {
      if (run.principal) await authorizeWebsitePrincipal(db, run.principal, 'websites:scan');
      const scope = withTeam(db, run.teamId, run.requestedBy, {
        skipMembershipCheck: run.principal?.authType === 'api_key',
        ...(run.principal ? { websitePrincipal: run.principal } : {}),
      });
      if (await scope.websites.notifyProvider(parsed.data.id)) {
        // The durable marker is recovered by the scheduler if Redis is unavailable or this job is active.
        await enqueueWebsiteScanJob(job).catch(() => undefined);
      }
    },
    db,
  );
}
