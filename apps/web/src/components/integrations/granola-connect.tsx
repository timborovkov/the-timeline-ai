'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

export function GranolaConnect({
  open,
  onOpenChange,
  connectionId,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connectionId?: string;
  onConnected?: (() => void) | undefined;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{connectionId ? 'Replace Granola key' : 'Connect Granola'}</SheetTitle>
          <SheetDescription>
            Use a Granola Business or Enterprise API key. You’ll choose which folders this workspace
            may capture next.
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          {open ? (
            <GranolaConnectForm
              connectionId={connectionId}
              onConnected={onConnected}
              onDone={() => {
                onOpenChange(false);
              }}
            />
          ) : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function GranolaConnectForm({
  connectionId,
  onConnected,
  onDone,
}: {
  connectionId?: string | undefined;
  onDone: () => void;
  onConnected?: (() => void) | undefined;
}) {
  const router = useRouter();
  const id = useId();
  const [keyType, setKeyType] = useState('personal');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [complete, setComplete] = useState(false);
  async function submit(form: FormData) {
    setPending(true);
    setMessage(null);
    const value = form.get('apiKey');
    const apiKey = typeof value === 'string' ? value : '';
    try {
      const scopes = keyType === 'workspace' ? ['workspace'] : form.getAll('scopes');
      const response = await fetch('/api/integrations/granola/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          credentials: { apiKey, keyType, scopes },
          ...(connectionId ? { connectionId } : {}),
        }),
      });
      const result = (await response.json()) as {
        error?: string;
        cleanupPending?: boolean;
        requiresActivation?: boolean;
      };
      if (!response.ok) {
        setMessage(
          result.error === 'granola_key_validation_failed'
            ? 'Could not verify this key. Check the key, plan, and access scopes in Granola, then try again.'
            : 'Could not save the connection. Please try again.',
        );
        return;
      }
      setComplete(true);
      setMessage(
        result.cleanupPending
          ? 'Key saved. Capture is paused until you reactivate the sources. Some old webhooks could not be removed; remove the Timeline endpoints in Granola’s webhook settings.'
          : result.requiresActivation
            ? 'Key saved. Review the folders and reactivate team sync to resume capture.'
            : 'Connected. Choose the folders this workspace may capture.',
      );
      onConnected?.();
      router.refresh();
    } catch {
      setMessage('Could not reach Timeline. Please try again.');
    } finally {
      setPending(false);
    }
  }
  if (complete)
    return (
      <div className="space-y-4">
        <p role="status">{message}</p>
        <Button onClick={onDone}>Done</Button>
      </div>
    );
  return (
    <form action={submit} className="space-y-5">
      <p className="text-sm text-fg-muted">
        {keyType === 'workspace'
          ? 'A Granola workspace admin can create a key in Settings → Connectors → Workspace API keys. Choose All spaces or the spaces to capture, and enable Integrations → Granola API → Allow access with a workspace API key in each target space. Notes by ID keys cannot supply this folder-based integration.'
          : 'In Granola, open Settings → Connectors → API keys. Create a key with note access; deletion permissions are not needed.'}{' '}
        <a
          className="underline"
          href="https://docs.granola.ai/introduction"
          target="_blank"
          rel="noreferrer"
        >
          Granola setup instructions
        </a>
      </p>
      <div className="space-y-2">
        <label htmlFor={`${id}-key`}>API key</label>
        <Input
          id={`${id}-key`}
          name="apiKey"
          type="password"
          autoComplete="off"
          required
          maxLength={4096}
        />
      </div>
      <div className="space-y-2">
        <label htmlFor={`${id}-type`}>Key type</label>
        <select
          id={`${id}-type`}
          value={keyType}
          onChange={(event) => {
            setKeyType(event.target.value);
          }}
          className="block w-full rounded-sm border border-border bg-surface p-2 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="personal">Personal key</option>
          <option value="workspace">Workspace key</option>
        </select>
      </div>
      {keyType === 'personal' ? (
        <fieldset className="space-y-2">
          <legend>Access scopes enabled on this key</legend>
          <label className="flex min-h-9 items-center gap-2">
            <input type="checkbox" name="scopes" value="personal" defaultChecked />
            Personal notes
          </label>
          <label className="flex min-h-9 items-center gap-2">
            <input type="checkbox" name="scopes" value="public" defaultChecked />
            Workspace-visible notes
          </label>
          <p className="text-sm text-fg-muted">
            Match the scopes you selected in Granola. Timeline will only capture folders you choose.
          </p>
        </fieldset>
      ) : null}
      {connectionId ? (
        <p className="text-sm text-fg-muted">
          Replacing the key pauses capture in workspaces using this connection. Existing Timeline
          history is retained.
        </p>
      ) : null}
      {message ? (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? 'Checking key…' : connectionId ? 'Replace key' : 'Connect Granola'}
      </Button>
    </form>
  );
}
