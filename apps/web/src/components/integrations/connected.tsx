'use client';

import type { connectionAttentionCategory } from '@timeline/db';
import type { EventVisibility } from '@timeline/db/contracts/workspace-access';
import {
  formatHealthPauseNotice,
  healthPauseAction,
  type IntegrationHealthPauseKind,
} from '@timeline/shared/integrations/health';
import { usesApiKeyAuthentication } from '@timeline/shared/integrations/provider-descriptors';
import { nativeProviderLabel } from '@timeline/shared/integrations/provider-labels';
import { CircleAlert, Plug } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useActionState, useId, useState } from 'react';
import { toast } from 'sonner';

import { setIntegrationVisibilityDefaultAction } from '@/app/actions/visibility';
import { CollectionRow } from '@/components/collections/collection-row';
import { EmptyState } from '@/components/empty-state';
import { FormActionToast } from '@/components/form-action-toast';
import { InlineError } from '@/components/inline-error';
import { ProviderLogo } from '@/components/provider-logo';
import { RelativeTimestamp } from '@/components/relative-timestamp';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ItemActionGroup, ItemOverflowMenu } from '@/components/ui/item-actions';
import { NativeSelect } from '@/components/ui/native-select';
import { providerLogoSrc } from '@/lib/connections';
import { notifyAction } from '@/lib/notify';
import { connectionErrorMessage } from '@/lib/ux-errors';

interface ConnectedRow {
  id: string;
  provider: string;
  displayName: string;
  enabled: boolean;
  lastSyncedAt: string | null;
  pendingSync?: boolean;
  setupRequired?: boolean;
  lastError: string | null;
  syncPause: { retryAt: string; reason: string; scope: string | null } | null;
  healthPause: {
    kind: IntegrationHealthPauseKind;
    pausedAt: string;
    firstFailedAt: string | null;
  } | null;
  attention: ConnectedAttention[];
  visibilityDefault: EventVisibility;
  visibilityDefaultUserIds: string[] | null;
}

interface ConnectedAttention {
  id: string;
  category: (typeof connectionAttentionCategory.enumValues)[number];
  summary: string;
  lastSeenAt: string;
}

interface MemberOption {
  id: string;
  label: string;
}

const EMPTY_MEMBERS: MemberOption[] = [];

function syncPauseText(
  syncPause: ConnectedRow['syncPause'],
): { reason: string; retryAt: string } | null {
  if (!syncPause) return null;
  const scope = syncPause.scope ? ` (${syncPause.scope})` : '';
  return {
    reason: ['shared_request_budget', 'timeline_daily_budget', 'timeline_minute_reserve'].includes(
      syncPause.reason,
    )
      ? 'Paused for API budget. Sync resumes'
      : `Provider quota cooldown${scope}. Sync resumes`,
    retryAt: syncPause.retryAt,
  };
}

function attentionTitle(category: ConnectedAttention['category']): string {
  switch (category) {
    case 'needs_reconnect':
      return 'Reconnect required';
    case 'needs_new_owner':
      return 'Connection owner needed';
    case 'access_changed':
      return 'Source access changed';
    case 'sync_error':
      return 'Sync needs attention';
    case 'webhook_degraded':
      return 'Webhook delivery degraded';
    case 'access_revoked':
      return 'Access revoked';
  }
}

function hasBlockingAttention(attention: ConnectedAttention[]): boolean {
  return attention.some(
    (item) =>
      item.category === 'needs_reconnect' ||
      item.category === 'needs_new_owner' ||
      item.category === 'access_changed' ||
      item.category === 'access_revoked',
  );
}

function hasOnlyWebhookDegradedAttention(attention: ConnectedAttention[]): boolean {
  return attention.length > 0 && attention.every((item) => item.category === 'webhook_degraded');
}

function blockingAttentionAction(
  provider: string,
  attention: ConnectedAttention[],
  sourceRecoveryHref: string,
): { href: string; label: string } | null {
  if (
    attention.some(
      (item) => item.category === 'needs_reconnect' || item.category === 'access_revoked',
    )
  ) {
    return {
      href: `/app/connections/sources#${encodeURIComponent(provider)}-accounts`,
      label: usesApiKeyAuthentication(provider) ? 'Replace API key' : 'Reconnect account',
    };
  }
  if (attention.some((item) => item.category === 'needs_new_owner')) {
    return { href: sourceRecoveryHref, label: 'Choose replacement' };
  }
  if (attention.some((item) => item.category === 'access_changed')) {
    return { href: sourceRecoveryHref, label: 'Review sources' };
  }
  return null;
}

function needsReplacementFromLastError(lastError: string | null): boolean {
  return lastError?.includes('Provider connection deleted') ?? false;
}

function dedupeAttention(attention: ConnectedAttention[]): ConnectedAttention[] {
  const seen = new Set<string>();
  const deduped: ConnectedAttention[] = [];
  for (const item of attention) {
    const key = `${item.category}\x00${item.summary}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return deduped;
}

function connectionHealthPause(c: ConnectedRow) {
  return c.healthPause
    ? {
        notice: formatHealthPauseNotice({
          provider: c.provider,
          kind: c.healthPause.kind,
          firstFailedAt: c.healthPause.firstFailedAt,
          providerLabel: nativeProviderLabel(c.provider),
        }),
        action: healthPauseAction(c.healthPause.kind, c.provider),
      }
    : null;
}

export function ConnectedIntegrations({
  connected,
  inSheet = false,
  members = EMPTY_MEMBERS,
  sourceRecoveryHref = '#available-shared-sources',
}: {
  inSheet?: boolean;
  connected: ConnectedRow[];
  members?: MemberOption[];
  sourceRecoveryHref?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null);
  const [locallyDisconnectedIds, setLocallyDisconnectedIds] = useState<Set<string>>(
    () => new Set(),
  );
  const visibleConnected = connected.filter((row) => !locallyDisconnectedIds.has(row.id));

  if (visibleConnected.length === 0) {
    return (
      <EmptyState
        icon={Plug}
        size="inset"
        title="No integrations connected yet"
        body="Connect a source to start capturing work into this team's timeline."
      />
    );
  }

  async function call(method: 'sync' | 'disconnect' | 'resume', id: string) {
    setBusy(`${method}:${id}`);
    const result = await notifyAction({
      id: `integration:${id}:${method}`,
      loading:
        method === 'sync' ? 'Syncing…' : method === 'resume' ? 'Resuming…' : 'Disconnecting…',
      success:
        method === 'sync'
          ? 'Sync started'
          : method === 'resume'
            ? 'Sync resumed'
            : 'Integration disconnected',
      error:
        method === 'sync'
          ? 'Couldn’t sync integration'
          : method === 'resume'
            ? 'Couldn’t resume integration'
            : 'Couldn’t disconnect integration',
      run: async () => {
        const res = await fetch(`/api/integrations/manage/${id}/${method}`, { method: 'POST' });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          return { error: connectionErrorMessage(data.error, res.status) };
        }
        const payload = (await res.json().catch(() => ({}))) as { cleanupPending?: boolean };
        if (payload.cleanupPending)
          toast.warning(
            'Capture stopped. Remove the remaining Timeline webhooks in Granola’s webhook settings.',
            { duration: 20000 },
          );
        return { ok: true };
      },
    });
    setBusy(null);
    if (result.error) return;
    if (method === 'disconnect') {
      setConfirmDisconnectId((current) => (current === id ? null : current));
      setLocallyDisconnectedIds((current) => {
        const next = new Set(current);
        next.add(id);
        return next;
      });
    }
    router.refresh();
  }

  return (
    <>
      {visibleConnected.map((c) => {
        const pause = syncPauseText(c.syncPause);
        const healthPause = connectionHealthPause(c);
        const attention = dedupeAttention(c.attention);
        const missingInstallation =
          c.provider === 'github' &&
          [c.lastError, ...attention.map((item) => item.summary)].some((message) =>
            message?.includes('github_installation_missing'),
          );
        const remainingAttention = missingInstallation
          ? attention.filter((item) => !item.summary.includes('github_installation_missing'))
          : attention;
        const needsReplacement =
          attention.length === 0 && needsReplacementFromLastError(c.lastError);
        const blockingAction =
          (healthPause?.action.action === 'reconnect' && healthPause.action.href
            ? {
                href: healthPause.action.href,
                label: usesApiKeyAuthentication(c.provider)
                  ? 'Replace API key'
                  : healthPause.action.label,
              }
            : null) ??
          blockingAttentionAction(c.provider, attention, sourceRecoveryHref) ??
          (needsReplacement ? { href: sourceRecoveryHref, label: 'Choose replacement' } : null);
        const needsSlackEvents =
          c.provider === 'slack' &&
          (c.setupRequired === true || c.lastError?.startsWith('Slack setup required:') === true);
        const syncDisabled =
          busy !== null ||
          !c.enabled ||
          Boolean(c.syncPause) ||
          Boolean(c.healthPause) ||
          needsSlackEvents ||
          hasBlockingAttention(attention) ||
          needsReplacement;
        const settings = (
          <div>
            <CollectionRow>
              <CollectionRow.Leading>
                <ProviderLogo src={providerLogoSrc(c.provider)} />
              </CollectionRow.Leading>
              <CollectionRow.Title>{nativeProviderLabel(c.provider)}</CollectionRow.Title>
              <CollectionRow.Context>{c.displayName}</CollectionRow.Context>
              <CollectionRow.Metadata>
                <>
                  {c.pendingSync ? (
                    <span className="text-[11px] text-fg-dim">Setup or recovery pending</span>
                  ) : null}
                  {!c.enabled ? <span className="text-[11px] text-fg-dim">Disabled</span> : null}
                  <RelativeTimestamp
                    prefix="Last synced"
                    value={c.lastSyncedAt}
                    empty="Never synced"
                  />
                </>
              </CollectionRow.Metadata>
              <CollectionRow.Actions>
                <ItemActionGroup label={`Actions for ${c.displayName}`}>
                  {missingInstallation ? null : blockingAction ? (
                    <Button asChild size="sm" variant="outline">
                      <a href={blockingAction.href}>{blockingAction.label}</a>
                    </Button>
                  ) : needsSlackEvents ? (
                    <Button asChild size="sm" variant="outline">
                      <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">
                        Open Slack app settings
                      </a>
                    </Button>
                  ) : healthPause?.action.action === 'resume' ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => {
                        void call('resume', c.id);
                      }}
                    >
                      {busy === `resume:${c.id}` ? 'Resuming…' : 'Resume'}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={syncDisabled}
                      onClick={() => {
                        void call('sync', c.id);
                      }}
                    >
                      {busy === `sync:${c.id}`
                        ? 'Syncing…'
                        : !c.enabled
                          ? 'Disabled'
                          : c.syncPause
                            ? 'Paused'
                            : 'Sync now'}
                    </Button>
                  )}
                  {confirmDisconnectId === c.id ? null : (
                    <ItemOverflowMenu targetLabel={c.displayName}>
                      <DropdownMenuItem
                        disabled={busy !== null}
                        className="text-destructive focus:text-destructive"
                        onSelect={() => {
                          setConfirmDisconnectId(c.id);
                        }}
                      >
                        Disconnect
                      </DropdownMenuItem>
                    </ItemOverflowMenu>
                  )}
                </ItemActionGroup>
              </CollectionRow.Actions>
            </CollectionRow>
            <div className="space-y-2 px-3 pb-3">
              {needsSlackEvents && (
                <p className="text-sm text-fg-muted">
                  Ask your Slack app admin to enable channel message and reaction events and
                  reinstall the app if its permissions changed. Invite the app to a selected channel
                  and send a test message there to verify delivery.
                </p>
              )}
              {remainingAttention.length > 0 ? (
                <IntegrationAttentionPanel attention={remainingAttention} details={c.lastError} />
              ) : null}
              {healthPause && !missingInstallation ? (
                <output className="block text-sm text-danger">{healthPause.notice}</output>
              ) : null}
              {pause ? (
                <output className="block text-sm text-fg-muted">
                  {pause.reason} <RelativeTimestamp value={pause.retryAt} />.
                </output>
              ) : null}
              {c.lastError &&
              !(needsSlackEvents && c.lastError.startsWith('Slack setup required:')) &&
              !missingInstallation &&
              !pause &&
              !healthPause &&
              c.attention.length === 0 ? (
                <InlineError
                  message={connectionErrorMessage(c.lastError)}
                  details={c.lastError}
                  onRetry={
                    needsReplacement || c.setupRequired ? undefined : () => void call('sync', c.id)
                  }
                  retrying={busy === `sync:${c.id}`}
                  retryLabel="Retry sync"
                />
              ) : null}
              {confirmDisconnectId === c.id ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 text-destructive">
                    Future sync stops, but existing timeline events remain available.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => {
                      setConfirmDisconnectId(null);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busy !== null}
                    onClick={() => {
                      void call('disconnect', c.id);
                    }}
                  >
                    {busy === `disconnect:${c.id}` ? 'Disconnecting' : 'Confirm disconnect'}
                  </Button>
                </div>
              ) : null}
              <IntegrationVisibilityForm integration={c} members={members} />
            </div>
          </div>
        );
        return (
          <div key={c.id}>
            {missingInstallation && (
              <GithubInstallationRecovery
                account={visibleConnected.length > 1 ? c.displayName : undefined}
                disabled={busy !== null || !c.enabled || Boolean(c.syncPause)}
                onRetry={() => void call(c.healthPause ? 'resume' : 'sync', c.id)}
              />
            )}
            {inSheet ? (
              <details
                className="text-sm"
                open={Boolean(
                  needsSlackEvents ||
                  remainingAttention.length > 0 ||
                  Boolean(pause) ||
                  (!missingInstallation && (healthPause ?? c.lastError)),
                )}
              >
                <summary className="cursor-pointer py-2 text-fg-muted">
                  Connection settings{visibleConnected.length > 1 ? ` · ${c.displayName}` : ''}
                </summary>
                {settings}
              </details>
            ) : (
              settings
            )}
          </div>
        );
      })}
    </>
  );
}

function GithubInstallationRecovery({
  account,
  disabled,
  onRetry,
}: {
  account?: string;
  disabled: boolean;
  onRetry: () => void;
}) {
  return (
    <section className="mb-3 rounded-md border border-border bg-surface-2 p-4">
      <div className="flex items-start gap-3">
        <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger" />
        <div>
          <h3 className="font-semibold">Allow repository access</h3>
          <p className="mt-1 max-w-prose text-sm text-fg-muted">
            Grant the GitHub App access to your selected repositories
            {account ? ` for ${account}` : ''}, then retry sync.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button asChild size="sm">
              <a href="/api/integrations/github/install" target="_blank" rel="noreferrer">
                Set up GitHub App
              </a>
            </Button>
            <Button size="sm" variant="ghost" disabled={disabled} onClick={onRetry}>
              Retry sync
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}

function needsOAuthPermissions(item: ConnectedAttention) {
  return (
    item.category === 'needs_reconnect' &&
    item.summary.includes('connection is missing required OAuth scopes (')
  );
}

function IntegrationAttentionPanel({
  attention,
  details,
}: {
  attention: ConnectedAttention[];
  details: string | null;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const sorted = [...attention].sort((a, b) => a.category.localeCompare(b.category));
  const permissionDetails = sorted.find(needsOAuthPermissions)?.summary;
  const diagnostic = [permissionDetails, details === permissionDetails ? null : details]
    .filter(Boolean)
    .join('\n');
  const softStatus = hasOnlyWebhookDegradedAttention(sorted);
  return (
    <div className={softStatus ? 'text-sm text-fg' : 'text-sm text-danger'}>
      <ul className="space-y-1.5">
        {sorted.map((item) => (
          <li key={item.id}>
            <span className={softStatus ? 'font-medium text-signal' : 'font-medium'}>
              {attentionTitle(item.category)}:
            </span>{' '}
            <span>
              {needsOAuthPermissions(item)
                ? 'Reconnect the account and approve the requested permissions. If a permission is unavailable, ask the provider app administrator to enable it first.'
                : item.summary}
            </span>
          </li>
        ))}
      </ul>
      {diagnostic ? (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => {
              setShowDetails((v) => !v);
            }}
            className="text-xs text-fg-muted transition-colors hover:text-fg"
            aria-expanded={showDetails}
          >
            {showDetails ? 'Hide details' : 'Details'}
          </button>
          {showDetails ? (
            <pre className="mt-1 overflow-auto rounded-sm bg-bg/60 p-2 font-mono text-[11px] text-fg-muted">
              {diagnostic}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function IntegrationVisibilityForm({
  integration,
  members,
}: {
  integration: ConnectedRow;
  members: MemberOption[];
}) {
  const [state, action, pending] = useActionState(setIntegrationVisibilityDefaultAction, {});
  // A new saved default remounts the fields so the selection starts from it.
  return (
    <IntegrationVisibilityFields
      key={`${integration.id}:${integration.visibilityDefault}:${(
        integration.visibilityDefaultUserIds ?? []
      ).join(',')}`}
      integration={integration}
      initialVisibility={integration.visibilityDefault}
      members={members}
      action={action}
      pending={pending}
      error={state.error}
      saved={state.ok === true}
    />
  );
}

function IntegrationVisibilityFields({
  integration,
  initialVisibility,
  members,
  action,
  pending,
  error,
  saved,
}: {
  integration: ConnectedRow;
  initialVisibility: ConnectedRow['visibilityDefault'];
  members: MemberOption[];
  action: (formData: FormData) => void;
  pending: boolean;
  error: string | undefined;
  saved: boolean;
}) {
  const visibilityId = useId();
  const [selectedVisibility, setSelectedVisibility] = useState(initialVisibility);

  const selectedMemberIds = new Set(integration.visibilityDefaultUserIds ?? []);
  return (
    <form action={action} className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <input type="hidden" name="id" value={integration.id} />
      <label htmlFor={visibilityId} className="font-medium text-fg">
        Default visibility for {nativeProviderLabel(integration.provider)}
      </label>
      <NativeSelect
        id={visibilityId}
        name="visibility"
        value={selectedVisibility}
        onChange={(e) => {
          setSelectedVisibility(e.currentTarget.value as ConnectedRow['visibilityDefault']);
        }}
        className="h-8 w-auto min-w-32"
      >
        <option value="team">Team</option>
        <option value="private">Private</option>
        <option value="specific_users">Specific users</option>
      </NativeSelect>
      {selectedVisibility === 'specific_users' ? (
        <fieldset className="flex flex-wrap items-center gap-2">
          <legend className="sr-only">People who can view new captured events</legend>
          {members.map((m) => (
            <label key={m.id} className="flex items-center gap-1 text-fg-muted">
              <input
                type="checkbox"
                name="visibilityUserIds"
                value={m.id}
                defaultChecked={selectedMemberIds.has(m.id)}
              />
              {m.label}
            </label>
          ))}
        </fieldset>
      ) : null}
      <Button type="submit" size="sm" variant="ghost" disabled={pending}>
        {pending ? 'Saving' : 'Save default'}
      </Button>
      <FormActionToast
        id={`integration-visibility:${integration.id}`}
        error={error}
        success={saved ? 'Default visibility saved' : undefined}
      />
    </form>
  );
}
