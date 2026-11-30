'use client';

import { isBoardImportProvider } from '@timeline/db/integration-providers';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';

import type {
  DirectoryProvider,
  InboundEmailSettings,
  TelegramSetupSnapshot,
} from '@/app/app/connections/connection-directory';
import { providerStatusTone } from '@/app/app/connections/connection-directory';
import { EmailSetupBody } from '@/app/app/connections/email-setup-panel';
import { TelegramSetupBody } from '@/app/app/connections/telegram-setup-panel';
import type { IntegrationsPageModel } from '@/app/app/team/integrations/integrations-page-model';
import { CollectionStatus } from '@/components/collections/collection-status';
import { ConnectedIntegrations } from '@/components/integrations/connected';
import {
  PersonalConnectionsUi,
  TeamSourcesUi,
} from '@/components/integrations/provider-connections';
import { NativeProviderConnectButton } from '@/components/native-provider-connect-button';
import { ProviderLogo } from '@/components/provider-logo';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

function ProviderPanelSection({
  id,
  title,
  action,
  children,
}: {
  id?: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold text-fg">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function SourceDisclosure({
  id,
  title,
  description,
  children,
  initialOpen,
}: {
  id: string;
  title: string;
  description: string;
  children: ReactNode;
  initialOpen?: boolean;
}) {
  return (
    <details id={id} open={initialOpen} className="group border-b border-border">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-sm py-4 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <span>
          <span role="heading" aria-level={3} className="block text-base font-medium">
            {title}
          </span>
          <span className="mt-1 block text-sm text-fg-muted">{description}</span>
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-fg-muted group-open:rotate-90"
        />
      </summary>
      <div className="space-y-3 pb-4">{children}</div>
    </details>
  );
}

function ProviderAccountsSection({
  provider,
  ownedConnections,
  onShared,
  initialOpen,
}: {
  initialOpen: boolean;
  onShared: (id: string, keys: string[]) => void;
  provider: DirectoryProvider;
  ownedConnections: IntegrationsPageModel['ownedConnections'];
}) {
  const connect = (
    <NativeProviderConnectButton
      providerId={provider.id}
      label={ownedConnections.length ? 'Connect another' : 'Connect'}
      disabled={!provider.available}
    />
  );
  if (!ownedConnections.length)
    return (
      <ProviderPanelSection id={`${provider.id}-accounts`} title="Your accounts">
        <p className="text-sm text-fg-muted">Connect an account to choose what to share.</p>
        {connect}
      </ProviderPanelSection>
    );
  return (
    <SourceDisclosure
      id={`${provider.id}-accounts`}
      title="Your accounts"
      description={ownedConnections.map((account) => account.displayName).join(', ')}
      initialOpen={initialOpen}
    >
      <PersonalConnectionsUi compact connections={ownedConnections} onShared={onShared} />
      {connect}
    </SourceDisclosure>
  );
}

function ProviderTeamSyncSection({
  providerId,
  isAdmin,
  model,
  teamSourceRows,
  connectedRows,
  suggestions,
  onSaved,
}: {
  suggestions: Record<string, Set<string>>;
  onSaved: (id: string) => void;
  providerId: string;
  isAdmin: boolean;
  model: IntegrationsPageModel;
  teamSourceRows: IntegrationsPageModel['teamSourceRows'];
  connectedRows: IntegrationsPageModel['connectedRows'];
}) {
  const activeIds = new Set(model.activeShareIds);
  const activeCount = teamSourceRows.filter((row) => activeIds.has(row.share.id)).length;
  const pending =
    isAdmin &&
    teamSourceRows.some(
      (row) =>
        suggestions[row.connection.id]?.has(
          `${row.share.resourceKind}\x00${row.share.externalId}`,
        ) && !activeIds.has(row.share.id),
    );
  return (
    <SourceDisclosure
      id={`${providerId}-team-sources`}
      title="Team sync"
      description={
        pending
          ? 'New sources ready to review'
          : activeCount
            ? `${activeCount} ${activeCount === 1 ? 'source' : 'sources'} selected for sync`
            : 'Choose shared sources to start syncing'
      }
      initialOpen={pending}
    >
      <p className="text-sm text-fg-muted">
        {isAdmin
          ? 'Choose which shared sources to sync. Changes take effect when you save team sync.'
          : 'A team admin manages which shared sources sync.'}
      </p>
      <TeamSourcesUi
        suggestions={suggestions}
        onSaved={onSaved}
        compact
        rows={teamSourceRows}
        activeShareIds={model.activeShareIds}
        isAdmin={isAdmin}
      />
      {isAdmin && connectedRows.length > 0 && isBoardImportProvider(providerId) && (
        <Link className="text-sm underline" href={'/app/connections/import?provider=' + providerId}>
          Import and keep in sync
        </Link>
      )}
    </SourceDisclosure>
  );
}

function ProviderSlackCaptureSection({ providerId }: { providerId: string }) {
  if (providerId !== 'slack') return null;
  return (
    <ProviderPanelSection title="Chat capture">
      <Link
        href="/app/team/slack"
        className="inline-flex min-h-8 items-center rounded-sm px-2 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg"
      >
        Slack chat capture
      </Link>
    </ProviderPanelSection>
  );
}

function ProviderDetailsBody({
  provider,
  isAdmin,
  model,
  ownedConnections,
  inboundEmail,
  telegramSetup,
}: {
  provider: DirectoryProvider;
  isAdmin: boolean;
  model: IntegrationsPageModel;
  ownedConnections: IntegrationsPageModel['ownedConnections'];
  inboundEmail: InboundEmailSettings;
  telegramSetup: TelegramSetupSnapshot;
}) {
  const [suggestions, setSuggestions] = useState<Record<string, Set<string>>>({});
  const connectedRows = model.connectedRows.filter((row) => row.provider === provider.id);
  const teamSourceRows = model.teamSourceRows.filter(
    (row) => row.connection.provider === provider.id,
  );
  return (
    <>
      <SheetHeader>
        <div className="flex min-w-0 items-start gap-2">
          <ProviderLogo src={provider.logo} />
          <SheetTitle className="min-w-0 flex-1">{provider.label}</SheetTitle>
          <CollectionStatus
            value={provider.status}
            label={provider.statusLabel}
            tone={provider.connected ? providerStatusTone(provider.status) : 'neutral'}
          />
        </div>
        <SheetDescription>{provider.description}</SheetDescription>
      </SheetHeader>
      <SheetBody className="space-y-3">
        {provider.id === 'telegram' ? (
          <TelegramSetupBody setup={telegramSetup} isAdmin={isAdmin} />
        ) : null}
        {provider.id === 'email' ? (
          <EmailSetupBody isAdmin={isAdmin} inboundEmail={inboundEmail} />
        ) : null}
        {provider.kind === 'native' ? (
          <>
            {connectedRows.length > 0 && (
              <ConnectedIntegrations
                inSheet
                connected={connectedRows}
                members={model.connectedMembers}
                sourceRecoveryHref={`#${provider.id}-${teamSourceRows.length ? 'team-sources' : 'accounts'}`}
              />
            )}
            {teamSourceRows.length > 0 && (
              <ProviderTeamSyncSection
                suggestions={suggestions}
                onSaved={(id) =>
                  setSuggestions((current) => ({ ...current, [id]: new Set<string>() }))
                }
                providerId={provider.id}
                isAdmin={isAdmin}
                model={model}
                teamSourceRows={teamSourceRows}
                connectedRows={connectedRows}
              />
            )}
            <ProviderAccountsSection
              initialOpen={!teamSourceRows.length}
              provider={provider}
              ownedConnections={ownedConnections}
              onShared={(id, keys) =>
                setSuggestions((current) => ({
                  ...current,
                  [id]: new Set([...(current[id] ?? []), ...keys]),
                }))
              }
            />
            <ProviderSlackCaptureSection providerId={provider.id} />
          </>
        ) : null}
      </SheetBody>
    </>
  );
}

export function ProviderDetailsPanel({
  provider,
  open,
  onOpenChange,
  isAdmin,
  model,
  ownedConnections,
  inboundEmail,
  telegramSetup,
}: {
  provider: DirectoryProvider | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isAdmin: boolean;
  model: IntegrationsPageModel;
  ownedConnections: IntegrationsPageModel['ownedConnections'];
  inboundEmail: InboundEmailSettings;
  telegramSetup: TelegramSetupSnapshot;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        {provider ? (
          <ProviderDetailsBody
            key={provider.id}
            provider={provider}
            isAdmin={isAdmin}
            model={model}
            ownedConnections={ownedConnections}
            inboundEmail={inboundEmail}
            telegramSetup={telegramSetup}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
