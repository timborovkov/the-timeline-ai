'use client';

import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export function GranolaSharing({
  open,
  onOpenChange,
  folders,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  folders: string[];
  onConfirm: (history: '30_days' | 'new_only') => void;
}) {
  const id = useId();
  const [history, setHistory] = useState<'30_days' | 'new_only'>('30_days');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share Granola meetings with this team?</DialogTitle>
          <DialogDescription>
            Once an admin activates capture, summaries and available transcripts from these folders
            and their subfolders will be copied into Timeline and visible to your team. The separate
            private-note fields and attachments are excluded, but Granola summaries can include
            information from your private notes. Review summaries before sharing their folders.
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-48 overflow-y-auto text-sm">
          {folders.map((name, index) => (
            <li key={`${index}:${name}`}>{name}</li>
          ))}
        </ul>
        <label htmlFor={id}>History for newly activated folders</label>
        <select
          id={id}
          value={history}
          onChange={(event) => {
            setHistory(event.target.value === 'new_only' ? 'new_only' : '30_days');
          }}
          className="rounded-sm border border-border bg-surface p-2 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="30_days">Last 30 days</option>
          <option value="new_only">New notes only</option>
        </select>
        <p className="text-sm text-fg-muted">
          History uses the note’s creation date in Granola, measured when capture is activated.
          Existing active folders keep their original cutoff. Disconnecting or removing a folder
          stops future capture; previously captured history stays in Timeline until deleted
          separately.
        </p>
        <Button
          onClick={() => {
            onConfirm(history);
          }}
        >
          Confirm sharing
        </Button>
      </DialogContent>
    </Dialog>
  );
}
