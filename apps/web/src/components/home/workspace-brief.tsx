import { formatDigestDateTime, type DailyDigestPayload } from '@timeline/shared/messaging/format';
import { Newspaper } from 'lucide-react';
import Link from 'next/link';

import { UpdateReportGroupList } from '@/components/home/update-report-group';

export function WorkspaceBrief({
  digest,
  sourcesNeedAttention = false,
  billingPaused = false,
}: {
  digest: DailyDigestPayload | undefined;
  sourcesNeedAttention?: boolean;
  billingPaused?: boolean;
}) {
  const groups = digest?.update?.groups ?? [];
  const activity = groups.find((group) => group.section === 'activity');
  const upcoming = groups.filter(
    (group) => group.section === 'due' || group.section === 'calendar',
  );

  return (
    <section
      aria-labelledby="workspace-brief-heading"
      className="@container overflow-hidden rounded-lg border border-border bg-bg"
    >
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 pt-5 pb-2 sm:px-6">
        <div className="flex items-center gap-3">
          <span
            className="grid size-9 shrink-0 place-items-center rounded-md bg-signal-soft"
            aria-hidden="true"
          >
            <Newspaper className="size-[18px] text-signal" />
          </span>
          <div>
            <h2
              id="workspace-brief-heading"
              className="text-lg leading-tight font-semibold tracking-tight text-fg"
            >
              Workspace brief
            </h2>
            <p className="mt-1 text-xs text-fg-muted">
              Past 3 days
              {digest && (
                <>
                  {' '}
                  ·{' '}
                  <time dateTime={digest.windowEnd}>
                    {formatDigestDateTime(digest.windowEnd, digest.timezone)}
                  </time>
                </>
              )}
            </p>
          </div>
        </div>
        <Link
          href="/app/updates"
          className="text-sm font-medium text-fg-muted underline-offset-4 hover:text-fg hover:underline"
        >
          Manage updates
        </Link>
      </header>
      {billingPaused && (
        <p className="border-b border-border px-4 py-3 text-sm text-fg-muted sm:px-6">
          No new brief is being written while AI usage is paused for this workspace.
        </p>
      )}
      {sourcesNeedAttention && (
        <p className="border-b border-border px-4 py-3 text-sm text-fg-muted sm:px-6">
          The brief may be incomplete.{' '}
          <Link href="/app/connections/sources" className="underline underline-offset-4">
            Review source connections
          </Link>
        </p>
      )}
      <div
        className={
          upcoming.length ? '@2xl:grid @2xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]' : undefined
        }
      >
        <div className="px-4 pt-4 pb-1 sm:px-6">
          {activity ? (
            <UpdateReportGroupList group={activity} />
          ) : (
            <p className="pb-3 text-sm leading-relaxed text-fg-muted">
              {digest
                ? 'No notable timeline activity in this window.'
                : 'Recent activity will appear here as your workspace changes.'}
            </p>
          )}
        </div>
        {upcoming.length > 0 && (
          <aside
            aria-label="Coming up"
            className="space-y-4 border-t border-border px-4 pt-4 pb-1 sm:px-6 @2xl:border-t-0 @2xl:border-l"
          >
            {upcoming.map((group) => (
              <UpdateReportGroupList key={group.section} group={group} />
            ))}
          </aside>
        )}
      </div>
      <footer className="border-t border-border px-4 py-3 sm:px-6">
        <Link
          href="/app/timeline"
          className="text-sm font-medium text-signal underline-offset-4 hover:underline"
        >
          View timeline
        </Link>
      </footer>
    </section>
  );
}
