import { withTeam } from '@timeline/shared/team-scope';
import { ClipboardList } from 'lucide-react';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { integrationAuditSummary } from '@/app/app/team/integrations/audit/integration-audit-summary';
import { Breadcrumb } from '@/components/breadcrumb';
import { EmptyState } from '@/components/empty-state';
import { IndexStrip } from '@/components/index-strip';
import { AuditPagination } from '@/components/offset-pagination';
import { RegionalNumber } from '@/components/regional-number';
import { RegionalTimezone } from '@/components/regional-timezone';
import { RelativeTimestamp } from '@/components/relative-timestamp';
import { TechnicalDetails } from '@/components/technical-details';
import { resolveActiveTeam } from '@/lib/active-team';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { offsetPageWindow, splitOffsetPage } from '@/lib/offset-page';

export const metadata: Metadata = {
  title: 'Integration audit',
  description: 'Review integration activity and sync history.',
};

export const dynamic = 'force-dynamic';

const AUDIT_PAGE_SIZE = 200;

export default async function IntegrationAuditPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string }>;
}) {
  const params = (await searchParams) ?? {};
  const { page, offset, limit } = offsetPageWindow(params.page, AUDIT_PAGE_SIZE);
  const session = await auth();
  if (!session?.user) redirect('/sign-in');
  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) redirect('/sign-in');
  const scope = withTeam(db, active.teamId, session.user.id);
  // Audit rows can contain provider/external_account_id metadata + sync
  // error details (file/issue names, partial payloads) that the rest of
  // the integration mutations gate to admins. Match that posture here.
  let canViewAudit = true;
  try {
    await scope.requireMembership('admin');
  } catch {
    canViewAudit = false;
  }
  if (!canViewAudit) redirect('/app/connections');
  const pageRows = await scope.integrations.listAudit(null, limit, offset);
  const { rows, hasMore } = splitOffsetPage(pageRows, AUDIT_PAGE_SIZE);

  return (
    <div className="space-y-8">
      <Breadcrumb
        items={[
          { label: 'Team', href: '/app/team' },
          { label: 'Connections', href: '/app/connections' },
          { label: 'Audit log' },
        ]}
      />
      <IndexStrip
        srLabel={`Integration audit · ${String(rows.length)} rows · timestamps use your display time zone`}
        segments={[
          { value: 'INTEGRATION AUDIT' },
          { label: 'team', value: active.teamName, signal: true },
          { label: 'rows', value: <RegionalNumber value={rows.length} /> },
          {
            label: 'time zone',
            value: (
              <span className="normal-case tracking-normal">
                <RegionalTimezone />
              </span>
            ),
          },
        ]}
      />
      <AuditPagination
        pathname="/app/team/integrations/audit"
        page={page}
        pageSize={AUDIT_PAGE_SIZE}
        rowCount={rows.length}
        hasMore={hasMore}
      />
      <section aria-labelledby="integration-audit-entries">
        <h2 id="integration-audit-entries" className="sr-only">
          Audit entries
        </h2>
        {rows.length === 0 ? (
          <EmptyState
            icon={ClipboardList}
            title="No integration audit entries yet"
            body="Connection and sync activity that creates an audit record will appear here."
            href="/app/connections"
            action="Manage connections"
          />
        ) : (
          <ul className="text-sm">
            {rows.map((r) => (
              <li key={r.id} className="border-b border-border py-3 last:border-b-0">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="font-medium leading-snug text-fg">
                      {integrationAuditSummary(r.kind)}
                    </div>
                    <RelativeTimestamp value={r.createdAt} />
                  </div>
                  <TechnicalDetails
                    className="mt-3"
                    items={[
                      { label: 'Audit ID', value: r.id, copyValue: r.id },
                      { label: 'Event code', value: r.kind, copyValue: r.kind },
                      {
                        label: 'Payload',
                        value: JSON.stringify(r.payload, null, 2),
                        copyValue: JSON.stringify(r.payload, null, 2),
                      },
                    ]}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
