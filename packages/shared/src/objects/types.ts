import type { IdentityFacetKind } from '@timeline/db/contracts/object-kinds';

import type { ImportSource } from '#src/integrations/import-sources.js';
import type {
  TaskCategory,
  TaskCategoryMode,
  TaskCategorySource,
  TaskCategoryStatus,
} from '#src/task-categories/types.js';
import { TASK_OPEN_STATUSES_EXCLUDED } from '#src/task-statuses.js';
import type { DueDateRangeFilter } from '#src/time/index.js';

export const OBJECT_TYPES = [
  'person',
  'company',
  'project',
  'topic',
  'other',
  'deal',
  'vendor',
  'incident',
  'document',
  'decision',
  'hiring_loop',
  'task',
  'follow_up',
] as const;

export type ObjectType = (typeof OBJECT_TYPES)[number] | 'link';
export type ActorKind = 'user' | 'agent' | 'system';

export const CLOSED_OBJECT_STATUSES: readonly string[] = [
  ...TASK_OPEN_STATUSES_EXCLUDED,
  'archived',
  'closed',
  'complete',
  'completed',
  'hired',
  'lost',
  'resolved',
  'superseded',
  'won',
];

/**
 * Decision lifecycle words. A superseded decision was accepted and later
 * replaced by a newer decision; a rejected one was never adopted.
 */
export function normalizeDecisionStatus(status: string): string {
  const normalized = status.trim().toLowerCase().replace(/\s+/g, ' ');
  if (
    normalized === 'replaced' ||
    normalized === 'reversed' ||
    normalized === 'overturned' ||
    normalized === 'dropped' ||
    normalized === 'abandoned' ||
    normalized === 'outdated'
  )
    return 'superseded';
  if (normalized === 'declined') return 'rejected';
  if (normalized === 'approved' || normalized === 'final') return 'accepted';
  return normalized;
}

export const TASK_PRIMARY_PROJECT_LOOKUP_LIMIT = 500;

export function objectActivityRank(status: string): 0 | 1 {
  return CLOSED_OBJECT_STATUSES.includes(status.toLowerCase()) ? 0 : 1;
}

export interface ObjectListFilter {
  id?: string | string[];
  query?: string;
  type?: ObjectType | ObjectType[];
  status?: string | string[];
  statusNot?: string | string[];
  statusNotCaseInsensitive?: string | string[];
  stage?: string | string[];
  priority?: number | number[];
  priorityNull?: boolean;
  ownerUserId?: string | null | (string | null)[];
  assigneeUserId?: string | null | (string | null)[];
  taskCategory?: TaskCategory | TaskCategory[];
  taskCategoryNull?: boolean;
  taskCategoryStatus?: TaskCategoryStatus | TaskCategoryStatus[];
  taskCategoryBackfillEligible?: boolean;
  taskCategoryUpdatedAfter?: Date;
  primaryProjectId?: string | string[];
  dueBefore?: Date;
  dueAfter?: Date;
  dueDateRange?: DueDateRangeFilter;
  dueNull?: boolean;
  createdBefore?: Date;
  createdAfter?: Date;
  updatedBefore?: Date;
  updatedAfter?: Date;
  archived?: boolean;
  order?: 'updated' | 'due' | 'active';
  limit?: number;
  offset?: number;
  cursor?: string | null;
}

export type ObjectCountFilter = Omit<ObjectListFilter, 'cursor' | 'limit' | 'offset'>;

export interface ObjectSearchFilter extends Omit<ObjectListFilter, 'cursor' | 'offset'> {
  query: string;
}

export interface ObjectRow {
  statusSource?: ImportSource | 'locked';
  id: string;
  type: ObjectType;
  canonicalName: string;
  status: string;
  stage: string | null;
  priority: number | null;
  ownerUserId: string | null;
  assigneeUserId: string | null;
  dueAt: Date | null;
  plannedDate?: string | null;
  taskCategory: TaskCategory | null;
  taskCategoryMode: TaskCategoryMode | null;
  taskCategorySource: TaskCategorySource | null;
  taskCategoryStatus: TaskCategoryStatus | null;
  taskCategoryUpdatedAt: Date | null;
  /** Legacy compatibility field; shared read models suppress stored true values. */
  agentSuggested: boolean;
  archivedAt: Date | null;
  aliases: string[];
  metadata: Record<string, unknown>;
  updatedAt: Date;
  createdAt: Date;
  /** Latest applied status change to done/cancelled, when that audit row is loaded. */
  completedAt?: Date | null;
  /** Omitted when there are no discussion comments. */
  commentCount?: number;
}

export interface TaskPrimaryProjectRow {
  taskId: string;
  projectId: string;
  projectName: string;
  archivedAt: Date | null;
}

export interface PersonPrimaryCompanyRow {
  personId: string;
  companyId: string;
  companyName: string;
  archivedAt: Date | null;
}

function metadataString(metadata: Record<string, unknown>, key: string): string | null {
  const value = metadata[key];
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text || null;
}

export function displayObjectTitle(row: Pick<ObjectRow, 'canonicalName' | 'metadata'>): string {
  const explicit = metadataString(row.metadata, 'display_title');
  const explicitSource = metadataString(row.metadata, 'display_title_canonical_name');
  if (explicit && explicitSource && row.canonicalName === explicitSource) return explicit;

  return row.canonicalName;
}

export interface ObjectPatch {
  canonicalName?: string;
  status?: string;
  stage?: string | null;
  priority?: number | null;
  ownerUserId?: string | null;
  assigneeUserId?: string | null;
  dueAt?: Date | null;
  aliases?: string[];
  metadata?: Record<string, unknown>;
  archivedAt?: Date | null;
  type?: ObjectType;
}

export type ObjectSummarySourceRef =
  | { kind: 'field'; id: string }
  | { kind: 'fact'; id: string }
  | { kind: 'timeline_event'; id: string }
  | { kind: 'object_note'; id: string }
  | { kind: 'relationship'; id: string }
  | { kind: 'task'; id: string }
  | { kind: 'object_change'; id: string }
  | { kind: 'document_chunk'; id: string; documentId: string; version: number };

export interface ObjectSummaryView {
  status: 'missing' | 'pending' | 'ready' | 'stale' | 'failed';
  summary: {
    overview: string;
    overviewSourceRefs: ObjectSummarySourceRef[];
    currentState: ObjectSummaryClaim[];
    openQuestions: ObjectSummaryClaim[];
    conflicts: ObjectSummaryClaim[];
  } | null;
  plainText: string;
  sourceRefs: ObjectSummarySourceRef[];
  sourceCounts: ObjectSummarySourceCounts;
  generatedAt: Date | null;
  staleAt: Date | null;
  lastAttemptedAt: Date | null;
  lastErrorCode: string | null;
  canGenerate: boolean;
  cannotGenerateReason: string | null;
}

export interface ObjectSummaryClaim {
  label: string;
  text: string;
  sourceRefs: ObjectSummarySourceRef[];
}

export interface ObjectSummarySourceCounts {
  fields: number;
  facts: number;
  events: number;
  notes: number;
  relationships: number;
  tasks: number;
  changes: number;
}

export interface ObjectNoteMentionView {
  kind: 'user' | 'agent';
  mentionedUserId: string | null;
  startOffset: number;
  endOffset: number;
}

export interface ObjectDetail extends ObjectRow {
  /** Set when the object has more notes than `notes` holds; pages the `notes` section. */
  olderNotesCursor?: string | null;
  notes: {
    id: string;
    body: string;
    authorUserId: string | null;
    authorName?: string | null;
    createdAt: Date;
    updatedAt: Date;
    mentions?: ObjectNoteMentionView[];
  }[];
  relationships: {
    id: string;
    direction: 'out' | 'in';
    kind: string;
    otherId: string;
    otherName: string;
    otherType: ObjectType;
  }[];
  recentChanges: {
    id: string;
    field: string;
    actorKind: ActorKind;
    actorUserId: string | null;
    actorName?: string | null;
    previousValue: unknown;
    newValue: unknown;
    status: 'applied' | 'suggested' | 'rejected';
    note: string | null;
    changedAt: Date;
  }[];
  identityFacets: {
    id: string;
    entityId: string;
    kind: IdentityFacetKind;
    value: string;
    normalizedValue: string;
    provider: string | null;
    externalId: string | null;
    linkedUserId: string | null;
  }[];
  openTasks: ObjectRow[];
  connectedWork: {
    openTasks: ObjectRow[];
    recentTasks: ObjectRow[];
    openTaskCount: number;
    doneTaskCount: number;
    calendarEvents: {
      id: string;
      title: string;
      startAt: Date;
      endAt: Date;
      allDay?: boolean;
      timezone?: string;
      showAs: string;
    }[];
    timelineEvents: {
      reason?: string;
      startMs?: number | undefined;
      id: string;
      source: string;
      contentText: string | null;
      occurredAt: Date;
    }[];
    objects: {
      id: string;
      canonicalName: string;
      type: ObjectType;
      factCount: number;
    }[];
    boards: {
      boardId: string;
      boardName: string;
      itemId: string;
      laneName: string | null;
      dueAt: Date | null;
      priority: number | null;
      nextStep: string | null;
      notes: string | null;
    }[];
    pendingApprovals: {
      suggestionId: string;
      itemId: string;
      title: string;
      operation: string;
      targetKind: string;
      createdAt: Date;
    }[];
    documents: {
      id: string;
      name: string;
      fileKind: string;
      updatedAt: Date;
    }[];
    links: {
      id: string;
      canonicalName: string;
      canonicalUrl: string | null;
      displayUrl: string | null;
      domain: string | null;
      provider: string | null;
      updatedAt: Date;
    }[];
    capturedFiles: {
      id: string;
      name: string;
      contentType: string | null;
      sourceRawEventId: string | null;
      updatedAt: Date;
    }[];
  };
  provenance: {
    whyThisExists: ObjectProvenanceEntry[];
    whatChangedIt: ObjectProvenanceEntry[];
    relatedEvidence: ObjectProvenanceEntry[];
  };
  summary: ObjectSummaryView | null;
  newSinceLastVisit: number;
  lastVisitedAt: Date | null;
}

export interface ObjectProvenanceEvidence {
  rawEventId: string;
  quote: string | null;
  source: string;
  contentText: string | null;
  occurredAt: Date;
}

export interface ObjectProvenanceEntry {
  id: string;
  title: string;
  reason: string | null;
  operation: string;
  targetKind: string;
  createdAt: Date;
  evidence: ObjectProvenanceEvidence[];
}

export interface ObjectNotePreview {
  id: string;
  body: string;
  authorUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
  object: ObjectRow;
}

export interface ObjectSummarySearchRow {
  entityId: string;
  plainText: string;
  updatedAt: Date;
}

export interface ObjectMergePreview {
  objects: ObjectRow[];
  survivorId: string;
  aliasesToAdd: string[];
  factSamplesByObjectId: Record<
    string,
    {
      id: string;
      statement: string;
      confidence: number;
      rawEventId: string;
      extractedAt: Date;
    }[]
  >;
  counts: {
    facts: number;
    notes: number;
    relationships: number;
    openTasks: number;
  };
  countsBySurvivorId: Record<string, ObjectMergePreview['counts']>;
}

export type ObjectSection = 'events' | 'facts' | 'changes' | 'tasks' | 'relationships' | 'notes';

export interface ObjectSectionPage {
  items: unknown[];
  nextCursor: string | null;
}

export interface ObjectChangeRow {
  id: string;
  entityId: string;
  entityName: string;
  entityType: ObjectType;
  field: string;
  actorKind: ActorKind;
  actorUserId: string | null;
  previousValue: unknown;
  newValue: unknown;
  status: 'applied' | 'suggested' | 'rejected';
  note: string | null;
  changedAt: Date;
}

export interface UpdateActor {
  kind: ActorKind;
  userId: string | null;
}

export const MAINTAINED_TASK_FIELDS = [
  'canonicalName',
  'assigneeUserId',
  'dueAt',
  'status',
] as const;
export type MaintainedTaskField = (typeof MAINTAINED_TASK_FIELDS)[number];
export const MAINTAINED_RECORD_FIELDS = [...MAINTAINED_TASK_FIELDS, 'stage'] as const;
export type MaintainedRecordField = (typeof MAINTAINED_RECORD_FIELDS)[number];

export function maintainedRecordFields(type: string): readonly MaintainedRecordField[] {
  if (type === 'task' || type === 'follow_up') return MAINTAINED_TASK_FIELDS;
  if (type === 'deal') return ['canonicalName', 'status', 'stage'];
  if (
    ['person', 'company', 'project', 'vendor', 'incident', 'decision', 'hiring_loop'].includes(type)
  )
    return ['canonicalName', 'status'];
  return [];
}
