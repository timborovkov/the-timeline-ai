'use client';

import type { ObjectRow } from '@timeline/shared/objects/types';
import { objectActivityRank } from '@timeline/shared/objects/types';
import { useState } from 'react';

import { RelativeTimestamp } from '@/components/relative-timestamp';
import { statusLabel } from '@/lib/status-labels';

interface StatusChange {
  status: string;
  at: Date | null;
}

/**
 * Row age for work collections: closed records say when they closed
 * (“Done 3 days ago”) when the status audit records it; everything else, and
 * closed records without an audited close, say when they last changed.
 *
 * A status edited in place (inline select, kanban drag) changes before the
 * server rows do, and rows appended by load-more are never refreshed, so a
 * status change seen while mounted is timed locally.
 */
export function ObjectRowAge({
  status,
  updatedAt,
  completedAt,
}: Pick<ObjectRow, 'status' | 'updatedAt' | 'completedAt'>) {
  const [change, setChange] = useState<StatusChange>({ status, at: null });
  if (change.status !== status) {
    setChange({ status, at: new Date() });
  }
  const closed = objectActivityRank(status) === 0;
  const changedAt = change.status === status ? change.at : null;
  if (closed && (changedAt ?? completedAt)) {
    return <RelativeTimestamp value={changedAt ?? completedAt} prefix={statusLabel(status)} />;
  }
  return <RelativeTimestamp value={changedAt ?? updatedAt} prefix="Updated" />;
}
