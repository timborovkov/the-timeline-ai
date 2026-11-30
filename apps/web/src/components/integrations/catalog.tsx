'use client';

import type * as integrationsLib from '@timeline/shared/integrations';
import { Plug } from 'lucide-react';
import { useState } from 'react';

import { CollectionRow } from '@/components/collections/collection-row';
import { EmptyState } from '@/components/empty-state';
import { InlineError } from '@/components/inline-error';
import { GoogleDriveConnectDisclosure } from '@/components/integrations/google-drive-connect-disclosure';
import { GranolaConnect } from '@/components/integrations/granola-connect';
import { ProviderLogo } from '@/components/provider-logo';
import { Button } from '@/components/ui/button';
import { isGoogleDriveProviderId } from '@/lib/google-drive-limited-use';
import { notifyAction } from '@/lib/notify';
import { connectionErrorMessage } from '@/lib/ux-errors';

type CatalogEntry = ReturnType<typeof integrationsLib.listAvailableProviders>[number];

export function IntegrationsCatalog({ catalog }: { catalog: CatalogEntry[] }) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string; details: string } | null>(null);
  const [granolaOpen, setGranolaOpen] = useState(false);
  const [driveDisclosureOpen, setDriveDisclosureOpen] = useState(false);

  async function requestConnect(id: string) {
    if (id === 'granola') {
      setGranolaOpen(true);
      return;
    }
    if (isGoogleDriveProviderId(id)) {
      setDriveDisclosureOpen(true);
      return;
    }
    await startConnect(id);
  }

  async function startConnect(id: string) {
    setPending(id);
    setError(null);
    let details = '';
    const result = await notifyAction({
      id: `integration:connect:${id}`,
      loading: 'Opening sign-in…',
      success: 'Opening sign-in',
      error: 'Couldn’t start connection',
      run: async () => {
        const res = await fetch(`/api/integrations/${id}/start`, { method: 'POST' });
        if (!res.ok) {
          const text = await res.text();
          details = text;
          return { error: connectionErrorMessage(text, res.status) };
        }
        const data = (await res.json()) as { url?: string; error?: string };
        if (data.url) {
          window.location.href = data.url;
          return { ok: true };
        }
        details = data.error ?? 'unknown';
        return { error: connectionErrorMessage(data.error, res.status) };
      },
    });
    if (result.error) {
      setError({ id, message: result.error, details: details || result.error });
    }
    setPending(null);
  }

  const available = catalog.filter((provider) => provider.available);
  const unavailable = catalog.filter((provider) => !provider.available);
  const pendingProvider = catalog.find((provider) => provider.id === pending);

  if (catalog.length === 0) {
    return (
      <EmptyState
        icon={Plug}
        size="inset"
        title="No providers are available"
        body="There are no providers ready to connect right now."
      />
    );
  }

  return (
    <>
      <output className="sr-only" aria-live="polite">
        {pendingProvider ? `Opening ${pendingProvider.label} sign-in` : ''}
      </output>
      <div className="space-y-4" aria-busy={pending !== null}>
        {available.length > 0 ? (
          <div>
            {available.map((provider) => (
              <ProviderRow
                key={provider.id}
                provider={provider}
                pending={pending}
                error={error}
                onConnect={requestConnect}
              />
            ))}
          </div>
        ) : null}
        {unavailable.length > 0 ? (
          <details open={available.length === 0} className="py-3">
            <summary className="cursor-pointer text-sm font-medium text-fg-muted hover:text-fg">
              {available.length === 0
                ? `Provider setup required · ${String(unavailable.length)}`
                : `More providers · ${String(unavailable.length)}`}
            </summary>
            {available.length === 0 ? (
              <p className="mt-2 text-sm text-fg-muted">
                No providers are ready to connect. These providers need configuration before you can
                connect an account.
              </p>
            ) : null}
            <div className="mt-3">
              {unavailable.map((provider) => (
                <ProviderRow
                  key={provider.id}
                  provider={provider}
                  pending={pending}
                  error={error}
                  onConnect={requestConnect}
                />
              ))}
            </div>
          </details>
        ) : null}
      </div>
      <GranolaConnect open={granolaOpen} onOpenChange={setGranolaOpen} />
      <GoogleDriveConnectDisclosure
        open={driveDisclosureOpen}
        onOpenChange={setDriveDisclosureOpen}
        pending={pending === 'google_drive'}
        onContinue={() => {
          setDriveDisclosureOpen(false);
          void startConnect('google_drive');
        }}
      />
    </>
  );
}

function ProviderRow({
  provider,
  pending,
  error,
  onConnect,
}: {
  provider: CatalogEntry;
  pending: string | null;
  error: { id: string; message: string; details: string } | null;
  onConnect: (id: string) => Promise<void>;
}) {
  const setupStatusId = `provider-${provider.id}-setup-status`;
  const isPending = pending === provider.id;

  return (
    <div id={provider.id} className="scroll-mt-24">
      <CollectionRow>
        <CollectionRow.Leading>
          <ProviderLogo src={provider.logo} />
        </CollectionRow.Leading>
        <CollectionRow.Title>{provider.label}</CollectionRow.Title>
        <CollectionRow.Context>{provider.description}</CollectionRow.Context>
        <CollectionRow.Metadata>
          {!provider.available ? (
            <span className="text-[11px] text-fg-dim">Setup required</span>
          ) : (
            <span className="text-[11px] text-fg-dim">Personal account first</span>
          )}
        </CollectionRow.Metadata>
        <CollectionRow.Actions>
          <Button
            size="sm"
            variant="outline"
            aria-busy={isPending || undefined}
            aria-describedby={!provider.available ? setupStatusId : undefined}
            disabled={!provider.available || pending !== null}
            onClick={() => void onConnect(provider.id)}
          >
            {isPending ? 'Opening sign-in…' : 'Connect account'}
          </Button>
        </CollectionRow.Actions>
      </CollectionRow>
      {error?.id === provider.id ? (
        <div className="px-3 pb-3">
          <InlineError
            message={error.message}
            details={error.details}
            onRetry={() => void onConnect(provider.id)}
            retrying={pending === provider.id}
          />
        </div>
      ) : null}
      {!provider.available ? (
        <p id={setupStatusId} className="px-3 pb-3 text-xs text-fg-muted">
          Provider setup is required before you can connect this account.
        </p>
      ) : null}
    </div>
  );
}
