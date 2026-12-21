import type { agentSuggestionItems } from '@timeline/db';

import { UUID_RE } from '#src/identifiers.js';
import type { ObjectType } from '#src/objects/index.js';
import { normalizeDecisionStatus, OBJECT_TYPES } from '#src/objects/types.js';
import { normalizeProposalPayload } from '#src/suggestions/kinds/index.js';

export const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const OBJECT_TYPE_SET = new Set<string>(OBJECT_TYPES);

type LifecycleStatusType = 'task' | 'follow_up' | 'project' | 'decision';

export function objectTypeFromValue(value: unknown): ObjectType | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return OBJECT_TYPE_SET.has(trimmed) ? (trimmed as ObjectType) : null;
}

function lifecycleStatusTypeForPayload(
  item: Pick<typeof agentSuggestionItems.$inferSelect, 'targetKind'>,
  payload: Record<string, unknown>,
  objectType?: ObjectType | null,
): LifecycleStatusType | null {
  if (item.targetKind === 'task') return 'task';
  if (item.targetKind !== 'object') return null;
  const type = objectType ?? objectTypeFromValue(payload.type);
  return type === 'task' || type === 'follow_up' || type === 'project' || type === 'decision'
    ? type
    : null;
}

function normalizeLifecycleStatus(value: unknown, type: LifecycleStatusType): unknown {
  if (typeof value !== 'string') return value;
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (type === 'decision') return normalizeDecisionStatus(normalized);
  if (type === 'project') {
    if (normalized === 'proposed') return 'planning';
    if (
      normalized === 'in progress' ||
      normalized === 'in_progress' ||
      normalized === 'in-progress'
    ) {
      return 'active';
    }
    if (normalized === 'started' || normalized === 'doing') return 'active';
    if (normalized === 'complete' || normalized === 'completed' || normalized === 'finished') {
      return 'shipped';
    }
    if (normalized === 'done') return 'shipped';
    if (normalized === 'canceled') return 'cancelled';
    return normalized;
  }
  if (normalized === 'proposed' || normalized === 'suggested' || normalized === 'pending') {
    return 'todo';
  }
  if (
    normalized === 'in progress' ||
    normalized === 'in_progress' ||
    normalized === 'in-progress' ||
    normalized === 'started'
  ) {
    return 'doing';
  }
  if (normalized === 'complete' || normalized === 'completed' || normalized === 'finished') {
    return 'done';
  }
  if (normalized === 'open') return 'todo';
  if (normalized === 'canceled') return 'cancelled';
  return normalized;
}

function normalizeLifecyclePriority(value: unknown): unknown {
  if (value === null || typeof value === 'number') return value;
  if (typeof value !== 'string') return value;
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return value;
  if (normalized === 'urgent' || normalized === 'critical' || normalized === 'p1') return 1;
  if (normalized === 'high' || normalized === 'p2') return 2;
  if (normalized === 'medium' || normalized === 'normal' || normalized === 'p3') return 3;
  if (normalized === 'low' || normalized === 'p4') return 4;
  const numeric = /^p?([1-4])$/.exec(normalized);
  return numeric ? Number(numeric[1]) : value;
}

function normalizeLifecycleDueAt(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const normalized = value.trim();
  if (!LOCAL_DATE_RE.test(normalized)) return value;
  const instant = new Date(`${normalized}T00:00:00.000Z`);
  return !Number.isNaN(instant.getTime()) && instant.toISOString().slice(0, 10) === normalized
    ? instant.toISOString()
    : value;
}

export function normalizeLifecyclePayload(
  item: Pick<
    typeof agentSuggestionItems.$inferSelect,
    'operation' | 'targetKind' | 'proposedPayload'
  > & {
    objectType?: ObjectType | null;
    title?: string;
  },
): Record<string, unknown> {
  const payload = normalizeProposalPayload({
    operation: item.operation,
    targetKind: item.targetKind,
    proposedPayload: item.proposedPayload,
  });
  if (typeof payload.ownerUserId === 'string' && UUID_RE.test(payload.ownerUserId)) {
    delete payload.ownerName;
  }
  if (typeof payload.assigneeUserId === 'string' && UUID_RE.test(payload.assigneeUserId)) {
    delete payload.assigneeName;
  }
  if (
    item.operation === 'create' &&
    (item.targetKind === 'object' || item.targetKind === 'task') &&
    typeof item.title === 'string' &&
    item.title.trim().length > 0 &&
    item.title.trim().length <= 200 &&
    typeof payload.canonicalName !== 'string' &&
    typeof payload.title !== 'string'
  ) {
    payload.canonicalName = item.title.trim();
  }
  const lifecycleType = lifecycleStatusTypeForPayload(item, payload, item.objectType);
  if (lifecycleType && Object.hasOwn(payload, 'status')) {
    payload.status = normalizeLifecycleStatus(payload.status, lifecycleType);
  }
  if (lifecycleType && Object.hasOwn(payload, 'priority')) {
    payload.priority = normalizeLifecyclePriority(payload.priority);
  }
  if (lifecycleType && Object.hasOwn(payload, 'dueAt')) {
    payload.dueAt = normalizeLifecycleDueAt(payload.dueAt);
  }
  return payload;
}

export function normalizeSuggestionSourceEventPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (!Object.hasOwn(payload, 'sourceEventId')) return payload;
  const normalized = { ...payload };
  delete normalized.sourceEventId;
  return normalized;
}

export function mergeAliases(existing: string[], proposed: string[]): string[] {
  const aliases: string[] = [];
  const seen = new Set<string>();
  for (const alias of [...existing, ...proposed]) {
    const trimmed = alias.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(trimmed);
  }
  return aliases;
}
