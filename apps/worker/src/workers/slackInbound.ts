import type { Db } from '@timeline/db';
import { bucketAnalyticsCount } from '@timeline/shared/analytics';
import { redactConversationError } from '@timeline/shared/conversation-surfaces';
import { QUEUE_NAMES, type SlackInboundJobData } from '@timeline/shared/queue';
import { processSlackInbound, slackCaptureDeps } from '@timeline/shared/slack';
import type { Job, Worker } from 'bullmq';

import { trackProductEventBestEffort } from '#src/analytics.js';
import { startQueueWorker } from '#src/job-runner.js';
import { captureWorkerException } from '#src/monitoring.js';

export function startSlackInboundWorker({ db }: { db: Db }): Worker<SlackInboundJobData> {
  return startQueueWorker({
    queue: QUEUE_NAMES.slackInbound,
    db,
    concurrency: 2,
    // A crashed mention handler may already have sent an answer or started a paid run.
    // Keep stalled jobs for inspection instead of replaying an ambiguous write.
    options: { maxStalledCount: 0 },
    process: async (job: Job<SlackInboundJobData>) => {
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
    },
    failure: {
      tags: () => ({ operation: 'slack_inbound' }),
      log: {
        level: 'warn',
        message: 'Slack inbound delivery requires attention',
        includeError: false,
      },
    },
  });
}
