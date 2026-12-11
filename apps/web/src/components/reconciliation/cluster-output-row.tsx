'use client';

import type { ReactNode } from 'react';

import { CollectionRow } from '@/components/collections/collection-row';
import { CollectionStatus } from '@/components/collections/collection-status';
import { outputStatusLabel } from '@/components/reconciliation/presentation';
import { reconciliationOutputTone } from '@/components/reconciliation/row-status';
import { RelativeTimestamp } from '@/components/relative-timestamp';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ItemActionGroup, ItemOverflowMenu } from '@/components/ui/item-actions';
import { useCopyFeedback } from '@/hooks/use-copy-feedback';

export function ClusterOutputRow({
  context,
  createdAtIso,
  payloadJson,
  status,
  title,
  titleHint,
}: {
  context: string;
  createdAtIso: string;
  payloadJson: string;
  status: string;
  title: string;
  titleHint: string;
}): ReactNode {
  const { copied, copyError, copy } = useCopyFeedback();

  return (
    <>
      <CollectionRow>
        <CollectionRow.Leading>
          <CollectionStatus
            value={status}
            label={outputStatusLabel(status)}
            tone={reconciliationOutputTone(status)}
          />
        </CollectionRow.Leading>
        <CollectionRow.Title title={titleHint}>{title}</CollectionRow.Title>
        <CollectionRow.Context title={titleHint}>{context}</CollectionRow.Context>
        <CollectionRow.Metadata>
          <RelativeTimestamp value={createdAtIso} />
        </CollectionRow.Metadata>
        <CollectionRow.Actions>
          <ItemActionGroup label={`Actions for ${title}`}>
            <ItemOverflowMenu targetLabel={title}>
              <DropdownMenuItem
                onSelect={() => {
                  void copy(payloadJson);
                }}
              >
                {copied ? 'Copied payload' : 'Copy payload'}
              </DropdownMenuItem>
            </ItemOverflowMenu>
          </ItemActionGroup>
        </CollectionRow.Actions>
      </CollectionRow>
      <output
        aria-live="polite"
        aria-atomic="true"
        className={copyError ? 'px-3 pb-2 text-xs text-danger' : 'sr-only'}
      >
        {copyError
          ? 'Could not copy. Try again or select the text and copy it manually.'
          : copied
            ? 'Copied payload.'
            : ''}
      </output>
    </>
  );
}
