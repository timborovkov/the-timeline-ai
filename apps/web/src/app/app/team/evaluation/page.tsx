import Link from 'next/link';

import { EvaluationTracingSettings } from '@/components/evaluation-tracing-settings';
import { PageHeader } from '@/components/page-header';
import { requirePageScope, scopeHasRole } from '@/lib/action-scope';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Evaluation tracing' };
export default async function EvaluationTracingPage() {
  const r = await requirePageScope();
  const [{ preference, available }, canConfigure] = await Promise.all([
    r.scope.evaluationTracing.settings(),
    scopeHasRole(r.scope, 'admin'),
  ]);
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 md:px-8">
      <Link
        href="/app/team?section=general"
        className="inline-flex min-h-11 items-center text-sm text-fg-muted underline underline-offset-4"
      >
        Back to General settings
      </Link>
      <PageHeader
        title="Evaluation tracing"
        subtitle="Share selected processing samples to help us investigate mistakes and improve accuracy."
      />
      <p role="status" className="rounded-lg border border-border p-4 text-sm">
        {!available
          ? 'Capture is not active on this installation. Your saved choice applies when the reviewed configuration is enabled.'
          : preference.enabled
            ? 'Your workspace has opted in. Eligible new runs may be sampled.'
            : 'Your workspace has not opted in. No evaluation traces are collected through this setting.'}
      </p>
      {canConfigure ? (
        <EvaluationTracingSettings
          key={preference.revision}
          teamId={r.teamId}
          enabled={preference.enabled}
          sources={preference.sources}
        />
      ) : (
        <p className="text-sm">
          Only workspace owners and admins can change this setting. Sharing is{' '}
          {preference.enabled ? 'enabled' : 'disabled'}.
        </p>
      )}
      <p className="text-sm text-fg-muted">
        Want to report a specific answer instead?{' '}
        <Link href="/app/diagnostics" className="underline">
          Conversation reports
        </Link>{' '}
        have a separate preview and consent flow.
      </p>
    </div>
  );
}
