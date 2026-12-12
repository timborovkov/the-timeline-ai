import Link from 'next/link';

import { DiagnosticSharingSettings } from '@/components/diagnostic-report-form';
import { PageHeader } from '@/components/page-header';
import { requirePageScope, scopeHasRole } from '@/lib/action-scope';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Conversation sharing settings' };
export default async function DiagnosticSettingsPage() {
  const r = await requirePageScope();
  const [settings, canConfigure] = await Promise.all([
    r.scope.diagnostics.settings(),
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
        title="Conversation sharing"
        subtitle="Control whether members can send a conversation report to Timeline support."
      />
      <p className="text-sm text-fg-muted">
        Sharing is optional. Enabling it never sends conversations automatically or grants staff
        access to your workspace.
      </p>
      {canConfigure ? (
        <DiagnosticSharingSettings
          key={String(settings.enabled)}
          teamId={r.teamId}
          enabled={settings.enabled}
        />
      ) : (
        <p className="text-sm">
          Sharing is currently {settings.enabled ? 'enabled' : 'disabled'}. Only workspace owners
          and admins can change this setting.
        </p>
      )}
      <Link
        href="/app/diagnostics"
        className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
      >
        Your shared reports
      </Link>
    </div>
  );
}
