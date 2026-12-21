import { getEnv, queue } from '@timeline/shared';
import { childLogger } from '@timeline/shared/logger';

import { ensureDocumentExtractSnapshot } from '#src/document-ingestion/document-extract-snapshot.js';
import { runWorkerProcess } from '#src/worker-process.js';
import { startDocumentExtractWorker } from '#src/workers/documentExtract.js';

/**
 * Credential-thin extract service entrypoint (ADR 0013).
 *
 * Boots only the document-extract BullMQ consumer. Pair with
 * `WORKER_MODE=document-extract` and a stripped Railway env (Daytona,
 * OpenRouter, DB, Redis, S3 — no SECRETS_ENCRYPTION_KEY / Auth / chat
 * provider tokens).
 */
runWorkerProcess({
  logger: 'worker:document-extract-service',
  component: 'document_extract_service',
  async prepare() {
    const env = getEnv();
    if (env.WORKER_MODE !== 'document-extract') {
      throw new Error(
        'extract-main requires WORKER_MODE=document-extract (refusing to start a full worker from this entrypoint)',
      );
    }
    // Prefer CI/CD publish of the content-hashed snapshot. When missing (new
    // env / forgotten publish), optionally create once — never rebuild on every
    // restart. See docs/adr/0013-daytona-document-extract.md.
    if (env.DAYTONA_API_KEY && env.DAYTONA_SNAPSHOT_ENSURE) {
      const snapshot = await ensureDocumentExtractSnapshot({
        ...(env.DAYTONA_SNAPSHOT ? { explicitName: env.DAYTONA_SNAPSHOT } : {}),
        force: false,
        tolerateActivationFailure: true,
      });
      childLogger('worker:document-extract-service').info(
        {
          snapshot: snapshot.name,
          contentHash: snapshot.contentHash,
          created: snapshot.created,
        },
        'document-extract Daytona snapshot ensured',
      );
    }
  },
  registrations: (db) => [
    {
      name: queue.QUEUE_NAMES.documentExtract,
      start: () => startDocumentExtractWorker({ db }),
    },
  ],
  startedMessage: 'document-extract service started',
});
