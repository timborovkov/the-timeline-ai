'use client';

import { useState, useTransition } from 'react';

import { setProposalMemberAction } from '@/app/actions/suggestions';
import { NativeSelect } from '@/components/ui/native-select';
import type { ProposalPersonField } from '@/lib/approval-attention';
import { notifyAction } from '@/lib/notify';

export function ProposalMemberPicker({
  itemId,
  field,
  members,
  disabled,
  onChosen,
}: {
  itemId: string;
  field: ProposalPersonField;
  members: Record<string, string>;
  disabled: boolean;
  onChosen: (itemId: string, field: ProposalPersonField, userId: string) => void;
}) {
  const [chosen, setChosen] = useState('');
  const [saving, startSaving] = useTransition();
  return (
    <label className="block space-y-1 text-xs text-fg-muted">
      <span>Choose the {field}</span>
      <NativeSelect
        value={chosen}
        disabled={disabled || saving}
        onChange={(event) => {
          const userId = event.currentTarget.value;
          if (!userId) return;
          setChosen(userId);
          startSaving(async () => {
            const result = await notifyAction({
              id: `approval:${itemId}:${field}`,
              loading: 'Updating proposal…',
              success: `Set the ${field} to ${members[userId] ?? 'the selected member'}`,
              error: 'Couldn’t update proposal',
              run: () => setProposalMemberAction({ itemId, field, userId }),
            });
            if (result.error) setChosen('');
            else onChosen(itemId, field, userId);
          });
        }}
      >
        <option value="">Select a team member</option>
        {Object.entries(members).map(([userId, name]) => (
          <option key={userId} value={userId}>
            {name}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
}

export function ProposalVersionChooser({
  activeId,
  versions,
  onChoose,
}: {
  activeId: string;
  versions: { id: string; summary: string; proposedAt: string }[];
  onChoose: (itemId: string) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">{versions.length} versions of this task</legend>
      <p className="text-xs text-fg-muted">
        Accepting one dismisses the others. Rejecting dismisses all of them.
      </p>
      {versions.map((version, index) => (
        <label
          key={version.id}
          className="flex min-h-10 items-start gap-2 rounded-sm border border-border px-3 py-2 text-sm"
        >
          <input
            type="radio"
            name={`versions-${versions[0]?.id ?? ''}`}
            className="mt-0.5 size-4 shrink-0 accent-signal"
            checked={version.id === activeId}
            onChange={() => {
              onChoose(version.id);
            }}
          />
          <span className="min-w-0">
            <span className="block [overflow-wrap:anywhere]">{version.summary}</span>
            <span className="block text-xs text-fg-dim">
              {version.proposedAt}
              {index === 0 ? ' · Newest' : ''}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
