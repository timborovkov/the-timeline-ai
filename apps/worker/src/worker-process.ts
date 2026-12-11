import { closeDb, getDb, migrateDatabase, type Db } from '@timeline/db';
import { waitForMigrations } from '@timeline/db/wait-for-migrations';
import { shutdownPostHogNodeClients } from '@timeline/shared/analytics/posthog-node';
import { childLogger } from '@timeline/shared/logger';
import { closeAllRedisConnections } from '@timeline/shared/redis';

import { captureWorkerException, flushWorkerSentry, initWorkerSentry } from '#src/monitoring.js';
import { startWorkerGroup, type WorkerRegistration } from '#src/worker-lifecycle.js';

interface WorkerProcess {
  logger: string;
  /** Sentry component prefix for startup and shutdown failures. */
  component: string;
  /** Checks and setup that must pass before migrations run. */
  prepare?(): Promise<void>;
  /** Runs after migrations; returns the consumers this process owns. Producers close with them. */
  registrations(db: Db): readonly WorkerRegistration[];
  startedMessage: string;
  startedDetails?(activeNames: readonly string[]): Record<string, unknown>;
}

/**
 * Shared entrypoint lifecycle: migrate, start consumers, and on a signal drain
 * consumers before producers, Redis, analytics, Sentry and the database.
 */
export function runWorkerProcess(definition: WorkerProcess): void {
  const log = childLogger(definition.logger);
  const { component } = definition;
  initWorkerSentry();

  async function main(): Promise<void> {
    await definition.prepare?.();
    // Railway deploys the worker independently from web, so the worker must be
    // able to advance migrations too. The advisory lock serializes migrators.
    await migrateDatabase({ withAdvisoryLock: true });
    // A mismatched image or skipped migrator must fail before queues consume jobs.
    await waitForMigrations();

    const db = getDb();
    const workers = await startWorkerGroup(definition.registrations(db));
    log.info(
      {
        runtime: typeof process.versions.bun === 'string' ? 'bun' : 'node',
        bunVersion: process.versions.bun,
        ...definition.startedDetails?.(workers.activeNames),
      },
      definition.startedMessage,
    );

    const shutdown = async (signal: string): Promise<void> => {
      log.info({ signal }, 'received shutdown signal');
      try {
        await workers.close();
        await closeAllRedisConnections();
      } catch (err: unknown) {
        log.error({ err }, 'shutdown error');
        captureWorkerException(err, { signal, component: `${component}_shutdown` });
      } finally {
        await shutdownPostHogNodeClients().catch(() => undefined);
        await flushWorkerSentry().catch(() => false);
        await closeDb().catch(() => undefined);
        process.exit(0);
      }
    };
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGINT', () => void shutdown('SIGINT'));
  }

  main().catch((err: unknown) => {
    log.fatal({ err }, 'fatal');
    captureWorkerException(err, { component: `${component}_startup` });
    void shutdownPostHogNodeClients()
      .catch(() => undefined)
      .finally(() => flushWorkerSentry())
      .finally(() => {
        process.exit(1);
      });
  });
}
