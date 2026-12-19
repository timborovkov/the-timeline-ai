import { childLogger, getEnv, queue } from '@timeline/shared';

import {
  assertProductionFullWorkerSkipsDocumentExtract,
  shouldStartDocumentExtractOnFullWorker,
} from '#src/document-ingestion/full-worker-extract-gate.js';
import { runWorkerProcess } from '#src/worker-process.js';
import { startBoardQualificationWorker } from '#src/workers/boardQualification.js';
import { startGoogleCalendarWorker } from '#src/workers/calendarMaintenance.js';
import { startCalendarRecurrenceWorker } from '#src/workers/calendarRecurrence.js';
import { startChatDeliveryWorker } from '#src/workers/chatDelivery.js';
import { startConversationAgentWorker } from '#src/workers/conversationAgent.js';
import { startDailyDigestWorker } from '#src/workers/dailyDigest.js';
import { startDocumentExtractWorker } from '#src/workers/documentExtract.js';
import { startEmailInboundWorker } from '#src/workers/emailInbound.js';
import { startEmbedWorker } from '#src/workers/embed.js';
import { startExtractWorker } from '#src/workers/extract.js';
import { startIntegrationSyncWorker } from '#src/workers/integrationSync.js';
import { startJanitorWorker } from '#src/workers/janitor.js';
import { startMeetingFinalizeWorker } from '#src/workers/meetingFinalize.js';
import { startMeetingSchedulerWorker } from '#src/workers/meetingScheduler.js';
import { startObjectSummaryWorker } from '#src/workers/objectSummary.js';
import { startOverdueWorker } from '#src/workers/overdue.js';
import { startReconciliationWorker } from '#src/workers/reconciliation.js';
import { startRetiredMcpQueueDrain } from '#src/workers/retired-mcp-queue.js';
import { startSlackInboundWorker } from '#src/workers/slackInbound.js';
import { startSuggestionWorker } from '#src/workers/suggestions.js';
import { startTaskCategoryWorker } from '#src/workers/taskCategory.js';
import { startTeamExportWorker } from '#src/workers/teamExport.js';
import { startTeamLifecycleWorker } from '#src/workers/teamLifecycle.js';
import { startTimelineMomentPresentationWorker } from '#src/workers/timelineMomentPresentation.js';
import { startTimelineMomentsWorker } from '#src/workers/timelineMoments.js';
import { startTranscribeWorker } from '#src/workers/transcribe.js';
import { startWebhookDeliveryWorker } from '#src/workers/webhookDelivery.js';
import { startWebsiteScanWorker, startWebsiteSchedulerWorker } from '#src/workers/websiteScan.js';

const log = childLogger('worker');

runWorkerProcess({
  logger: 'worker',
  component: 'worker',
  prepare() {
    if (getEnv().WORKER_MODE === 'document-extract') {
      throw new Error(
        'WORKER_MODE=document-extract must use apps/worker/dist/extract-main.js (refusing full worker boot)',
      );
    }
    return Promise.resolve();
  },
  registrations(db) {
    const env = getEnv();
    // Worker-only gate (not in shared getEnv — production web shares those defaults).
    assertProductionFullWorkerSkipsDocumentExtract(env);
    // Non-production: need Daytona (or in-process escape hatch) before starting.
    const documentExtractEnabled = shouldStartDocumentExtractOnFullWorker(env);
    if (env.DOCUMENT_EXTRACT_ENABLED && !documentExtractEnabled) {
      log.warn(
        {
          nodeEnv: env.NODE_ENV,
          hasDaytona: Boolean(env.DAYTONA_API_KEY),
          allowInprocess: env.DOCUMENT_EXTRACT_ALLOW_INPROCESS,
        },
        'skipping document-extract consumer on full worker (use WORKER_MODE=document-extract in production, or set DAYTONA_API_KEY / DOCUMENT_EXTRACT_ALLOW_INPROCESS locally)',
      );
    }
    return [
      {
        name: queue.QUEUE_NAMES.boardQualification,
        start: () => startBoardQualificationWorker({ db }),
        schedule: queue.scheduleBoardQualification,
      },
      {
        name: queue.QUEUE_NAMES.teamLifecycle,
        start: () => startTeamLifecycleWorker({ db }),
        schedule: queue.scheduleTeamLifecycle,
      },
      {
        name: queue.QUEUE_NAMES.websiteScheduler,
        start: () => startWebsiteSchedulerWorker({ db }),
        schedule: queue.scheduleWebsiteScheduler,
      },
      {
        name: queue.QUEUE_NAMES.emailInbound,
        start: () => startEmailInboundWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.slackInbound,
        start: () => startSlackInboundWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.websiteScan,
        start: () => startWebsiteScanWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.transcribe,
        start: () => startTranscribeWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.extract,
        start: () => startExtractWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.suggestions,
        start: () => startSuggestionWorker({ db }),
        schedule: queue.scheduleObjectCleanupSuggestions,
      },
      {
        name: queue.QUEUE_NAMES.embed,
        start: () => startEmbedWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.overdueScan,
        start: () => startOverdueWorker({ db }),
        schedule: queue.scheduleOverdueScan,
      },
      {
        name: queue.QUEUE_NAMES.calendarRecurrence,
        start: () => startCalendarRecurrenceWorker({ db }),
        schedule: queue.scheduleCalendarJobs,
      },
      {
        name: queue.QUEUE_NAMES.googleCalendar,
        start: () => startGoogleCalendarWorker({ db }),
        schedule: queue.scheduleGoogleCalendarImports,
      },
      {
        name: queue.QUEUE_NAMES.chatDelivery,
        start: () => startChatDeliveryWorker(),
      },
      {
        name: queue.QUEUE_NAMES.conversationAgent,
        start: () => startConversationAgentWorker({ db }),
      },
      ...(documentExtractEnabled
        ? [
            {
              name: queue.QUEUE_NAMES.documentExtract,
              start: () => startDocumentExtractWorker({ db }),
            },
          ]
        : []),
      {
        name: queue.QUEUE_NAMES.meetingFinalize,
        start: () => startMeetingFinalizeWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.meetingScheduler,
        start: () => startMeetingSchedulerWorker({ db }),
        schedule: queue.scheduleMeetingSchedulerTick,
      },
      {
        name: queue.QUEUE_NAMES.objectSummary,
        start: () => startObjectSummaryWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.taskCategory,
        start: () => startTaskCategoryWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.janitor,
        start: () => startJanitorWorker({ db }),
        schedule: queue.scheduleJanitorSweep,
      },
      {
        name: queue.QUEUE_NAMES.webhookDelivery,
        start: () => startWebhookDeliveryWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.integrationSync,
        start: () => startIntegrationSyncWorker({ db }),
        schedule: queue.scheduleIntegrationIncrementalSync,
      },
      {
        name: queue.QUEUE_NAMES.mcpHealth,
        start: startRetiredMcpQueueDrain,
        schedule: queue.retireMcpHealthSchedule,
      },
      {
        name: queue.QUEUE_NAMES.teamExport,
        start: () => startTeamExportWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.timelineMomentPresentation,
        start: () => startTimelineMomentPresentationWorker({ db }),
      },
      {
        name: queue.QUEUE_NAMES.timelineMoments,
        start: () => startTimelineMomentsWorker({ db }),
        schedule: queue.scheduleTimelineMomentDrain,
      },
      {
        name: queue.QUEUE_NAMES.dailyDigest,
        start: () => startDailyDigestWorker({ db }),
        schedule: queue.scheduleDailyDigest,
      },
      {
        name: queue.QUEUE_NAMES.scheduledUpdates,
        start: () => startDailyDigestWorker({ db }, queue.QUEUE_NAMES.scheduledUpdates),
        schedule: queue.schedulePersonalUpdates,
      },
      {
        name: queue.QUEUE_NAMES.reconciliation,
        start: () => startReconciliationWorker({ db }),
      },
    ];
  },
  startedMessage: 'workers started',
  startedDetails: (activeNames) => ({
    taskCategoryWorkerEnabled: activeNames.includes(queue.QUEUE_NAMES.taskCategory),
    workers: activeNames,
    documentExtractEnabled: activeNames.includes(queue.QUEUE_NAMES.documentExtract),
  }),
});
