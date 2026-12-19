import { isJobRecoveryKind } from '@timeline/shared/job-recovery/policy';
import type { Metadata } from 'next';

import { jobsPageSubtitle } from '@/components/job-recovery/jobs-attention';
import { JobsForbiddenView, JobsPageView } from '@/components/job-recovery/jobs-page-view';
import { requirePageScope, scopeHasRole } from '@/lib/action-scope';

export const metadata: Metadata = {
  title: 'Job recovery',
  description: jobsPageSubtitle(),
};

export const dynamic = 'force-dynamic';

export default async function JobRecoveryPage(props: { searchParams: Promise<{ kind?: string }> }) {
  const [{ kind }, { active, scope }] = await Promise.all([props.searchParams, requirePageScope()]);

  if (!(await scopeHasRole(scope, 'admin'))) {
    return <JobsForbiddenView teamName={active.teamName} />;
  }

  const queue = await scope.jobRecovery.getRecoverableJobQueue();

  const defaultFilter = isJobRecoveryKind(kind) ? kind : undefined;

  return (
    <JobsPageView
      teamName={active.teamName}
      items={queue.items}
      olderCount={queue.olderCount}
      defaultFilter={defaultFilter}
    />
  );
}
