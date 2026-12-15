'use client';

import type { ObjectRow } from '@timeline/shared/objects/types';
import { objectActivityRank } from '@timeline/shared/objects/types';

import { RelativeTimestamp } from '@/components/relative-timestamp';
import { statusLabel } from '@/lib/status-labels';

/**
 * Row age for work collections: closed records say when they closed
 * (“Done 3 days ago”) when the status audit records it; everything else, and
 * closed records without an audited close, say when they last changed.
 * Callers pass their pending in-place edit time while server rows catch up.
 */
export function ObjectRowAge({
  status,
  updatedAt,
  completedAt,
}: Pick<ObjectRow, 'status' | 'updatedAt' | 'completedAt'>) {
  if (completedAt && objectActivityRank(status) === 0) {
    return <RelativeTimestamp value={completedAt} prefix={statusLabel(status)} />;
  }
  return <RelativeTimestamp value={updatedAt} prefix="Updated" />;
}
