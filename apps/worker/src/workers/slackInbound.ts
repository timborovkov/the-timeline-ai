import type { Db } from '@timeline/db';
import { bucketAnalyticsCount } from '@timeline/shared/analytics';
import { redactConversationError } from '@timeline/shared/conversation-surfaces';
import { childLogger } from '@timeline/shared/logger';
import { getRedisConnection, QUEUE_NAMES, type SlackInboundJobData } from '@timeline/shared/queue';
import { processSlackInbound, slackCaptureDeps } from '@timeline/shared/slack';
import { Worker } from 'bullmq';

import { trackProductEventBestEffort } from '#src/analytics.js';
import { captureWorkerException, captureWorkerJobFailure } from '#src/monitoring.js';
import { guardWorkerProcessor } from '#src/platform-worker.js';

const log = childLogger('worker:slack-inbound');

export function startSlackInboundWorker({ db }: { db: Db }): Worker<SlackInboundJobData> {
  const worker = new Worker<SlackInboundJobData>(
    QUEUE_NAMES.slackInbound,
    guardWorkerProcessor(db, async (job) => {
      await processSlackInbound(
        {
          db,
          ...slackCaptureDeps(),
          onAgentError: (error) => {
            captureWorkerException(redactConversationError(error), { operation: 'slack_agent' });
          },
          onAgentToolError: (error, { tool }) => {
            captureWorkerException(redactConversationError(error), {
              operation: 'slack_agent_tool',
              tool,
            });
          },
          agentDeps: {
            onApprovalDecision: ({ teamId, userId, decision, itemCount, isBulk }) => {
              trackProductEventBestEffort(
                { kind: 'user', userId, teamId },
                'approval_decision_submitted',
                {
                  decision,
                  itemCountBucket: bucketAnalyticsCount(itemCount),
                  isBulk,
                },
              );
            },
          },
        },
        job.data,
      );
    }),
    {
      connection: getRedisConnection(),
      concurrency: 2,
      // A crashed mention handler may already have sent an answer or started a paid run.
      // Keep stalled jobs for inspection instead of replaying an ambiguous write.
      maxStalledCount: 0,
    },
  );
  worker.on('failed', (job, error) => {
    log.warn({ jobId: job?.id }, 'Slack inbound delivery requires attention');
    captureWorkerJobFailure(error, job, { operation: 'slack_inbound' });
  });
  return worker;
}
