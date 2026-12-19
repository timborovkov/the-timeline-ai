import { type Db } from '@timeline/db';
import { queue } from '@timeline/shared';
import { processTeamLifecycle } from '@timeline/shared/team-lifecycle/processor';

import { startQueueWorker } from '#src/job-runner.js';

export function startTeamLifecycleWorker({ db }: { db: Db }) {
  return startQueueWorker({
    queue: queue.QUEUE_NAMES.teamLifecycle,
    db,
    concurrency: 1,
    process: () => processTeamLifecycle(db),
  });
}
