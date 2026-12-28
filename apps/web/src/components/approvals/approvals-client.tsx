'use client';

import { isProposalTargetKind, PROPOSAL_KINDS } from '@timeline/shared/suggestions/kinds';
import { taskCategoryLabel, type TaskCategory } from '@timeline/shared/task-categories/types';
import { presentDueDate } from '@timeline/shared/time';
import {
  type AgentIdentity,
  agentLabel,
  agentSurfaceLabel,
} from '@timeline/shared/timeline/agent-capture';
import { ArrowRight, Check, ExternalLink, GitMerge, Inbox } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  createContext,
  useContext,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from 'react';
import type { JSX } from 'react';

import { loadSuggestionsPageAction } from '@/app/actions/collection-pages';
import {
  acceptSuggestionItemAction,
  updateExistingTaskAction,
  undoAutomaticTaskUpdateAction,
  acceptVisibleSuggestionsAction,
  rejectSuggestionItemAction,
  rejectVisibleSuggestionsAction,
} from '@/app/actions/suggestions';
import { ApprovalPreviewDialog } from '@/components/approvals/approval-preview-dialog';
import { RejectionReason, RejectProposal } from '@/components/approvals/reject-proposal';
import { StaleEvidence } from '@/components/approvals/stale-evidence';
import { CollectionGroup } from '@/components/collections/collection-group';
import { CollectionRow } from '@/components/collections/collection-row';
import { InfiniteScroll } from '@/components/collections/infinite-scroll';
import { SelectionBar } from '@/components/collections/selection-bar';
import { VirtualList } from '@/components/collections/virtual-list';
import { EmptyState } from '@/components/empty-state';
import { EvidenceLink } from '@/components/evidence-link';
import { Button } from '@/components/ui/button';
import { ItemActionGroup, ItemIconButton } from '@/components/ui/item-actions';
import { useRegionalFormat, useWorkspaceTimezone } from '@/components/workspace-timezone-context';
import {
  approvalAttention,
  existingRecordId,
  type ProposalPersonField,
} from '@/lib/approval-attention';
import { automaticApprovalOutcome } from '@/lib/approval-preview';
import { foldTaskVersions, type ProposalVersion } from '@/lib/approval-versions';
import {
  displayText,
  formatAllDayCalendarDate,
  formatDisplayDate,
  formatDisplayDateTime,
} from '@/lib/display-dates';
import { evidenceSourceContextLabel, evidenceSourceLabel } from '@/lib/evidence-source-label';
import { humanizeToken } from '@/lib/humanize';
import { notifyAction } from '@/lib/notify';
import { formatDisplayNumber, type RegionalFormat } from '@/lib/regional-format';
import { statusLabel } from '@/lib/status-labels';
import type { SuggestionActionState } from '@/lib/suggestion-action-result';
import { isActionableSuggestionStatus } from '@/lib/suggestion-status';

function stableJson(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;

  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(',')}}`;
}

interface SuggestionItem {
  id: string;
  status: string;
  operation: string;
  targetKind: string;
  targetId: string | null;
  title: string;
  description: string | null;
  proposedPayload: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  failureReason: string | null;
  supersededByItemId?: string | null;
  supersededReason?: string | null;
  calendarResolutionHint?: CalendarResolutionHint | null;
  evidence?: SuggestionEvidence[];
  evidenceStatus?: 'legacy' | 'current' | 'stale';
  createdAt?: string;
}

interface SuggestionEvidence {
  rawEventId: string;
  quote: string | null;
  occurredAt: string | null;
  source: string | null;
  senderName?: string | null;
  senderHandle?: string | null;
  senderTimelineName?: string | null;
  conversationName?: string | null;
  agent?: AgentIdentity | null;
  metadata?: Record<string, unknown>;
}

interface CalendarResolutionEvent {
  id: string;
  title: string;
  description: string | null;
  startAt: string;
  endAt: string;
  timezone: string;
  allDay: boolean;
  location: string | null;
  showAs: string;
  visibility: string;
  rrule: string | null;
}

type CalendarResolutionHint =
  | { kind: 'new_event' }
  | { kind: 'exact_duplicate_reuse'; event: CalendarResolutionEvent }
  | { kind: 'semantic_update_candidate'; event: CalendarResolutionEvent }
  | { kind: 'ambiguous_match'; events: CalendarResolutionEvent[] }
  | { kind: 'target_event'; event: CalendarResolutionEvent }
  | { kind: 'missing_target' };

interface SuggestionBundle {
  id: string;
  source: string;
  status: string;
  title: string;
  summary: string | null;
  reason: string | null;
  confidence: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  audienceKey?: string;
  items: SuggestionItem[];
  evidence: SuggestionEvidence[];
}

interface DecisionMessages {
  id: string;
  loading: string;
  success: string | ((result: SuggestionActionState) => string);
  error?: string;
}

type ApprovalAction = (
  action: () => Promise<SuggestionActionState>,
  optimisticItemIds: string[],
  messages: DecisionMessages,
) => void;

type Version = ProposalVersion<SuggestionBundle, SuggestionItem>;
const VersionsContext = createContext<ReadonlyMap<string, Version[]>>(new Map());

/** Every proposal that one decision on this row settles. */
function decidedItemIds(item: SuggestionItem, versions: ReadonlyMap<string, Version[]>): string[] {
  return versions.get(item.id)?.map((version) => version.item.id) ?? [item.id];
}

interface ApprovalsQueueState {
  error: string | null;
  selectedIds: Set<string>;
  previewItem: { bundle: SuggestionBundle; item: SuggestionItem } | null;
  resolvedItemSignatures: Map<string, string>;
  busyItemIds: Set<string>;
  actionFailedItemIds: Set<string>;
}

type ApprovalsQueueAction =
  | { type: 'setError'; error: string | null }
  | { type: 'selectChange'; itemId: string; checked: boolean }
  | { type: 'selectMany'; itemIds: string[]; checked: boolean }
  | { type: 'clearSelection' }
  | { type: 'openPreview'; bundle: SuggestionBundle; item: SuggestionItem }
  | { type: 'closePreview' }
  | { type: 'beginRun'; itemIds: string[]; signatures: Map<string, string> }
  | { type: 'clearBusy'; itemIds: string[] }
  | { type: 'restoreItems'; itemIds: string[] }
  | { type: 'markFailures'; itemIds: string[] };

function mutateSet(source: Set<string>, itemIds: string[], add: boolean): Set<string> {
  const next = new Set(source);
  for (const id of itemIds) {
    if (add) next.add(id);
    else next.delete(id);
  }
  return next;
}

function approvalsQueueReducer(
  state: ApprovalsQueueState,
  action: ApprovalsQueueAction,
): ApprovalsQueueState {
  switch (action.type) {
    case 'setError':
      return { ...state, error: action.error };
    case 'selectChange': {
      const selectedIds = new Set(state.selectedIds);
      if (action.checked) selectedIds.add(action.itemId);
      else selectedIds.delete(action.itemId);
      return { ...state, selectedIds };
    }
    case 'selectMany':
      return {
        ...state,
        selectedIds: mutateSet(state.selectedIds, action.itemIds, action.checked),
      };
    case 'clearSelection':
      return { ...state, selectedIds: new Set() };
    case 'openPreview':
      return { ...state, previewItem: { bundle: action.bundle, item: action.item } };
    case 'closePreview':
      return { ...state, previewItem: null };
    case 'beginRun': {
      const resolvedItemSignatures = new Map(state.resolvedItemSignatures);
      for (const id of action.itemIds) {
        const signature = action.signatures.get(id);
        if (signature) resolvedItemSignatures.set(id, signature);
      }
      const selectedIds = mutateSet(state.selectedIds, action.itemIds, false);
      const previewItem =
        state.previewItem && action.itemIds.includes(state.previewItem.item.id)
          ? null
          : state.previewItem;
      return {
        ...state,
        error: null,
        actionFailedItemIds: mutateSet(state.actionFailedItemIds, action.itemIds, false),
        resolvedItemSignatures,
        busyItemIds: mutateSet(state.busyItemIds, action.itemIds, true),
        selectedIds,
        previewItem,
      };
    }
    case 'clearBusy':
      return { ...state, busyItemIds: mutateSet(state.busyItemIds, action.itemIds, false) };
    case 'restoreItems': {
      const resolvedItemSignatures = new Map(state.resolvedItemSignatures);
      for (const id of action.itemIds) resolvedItemSignatures.delete(id);
      return { ...state, resolvedItemSignatures };
    }
    case 'markFailures':
      return {
        ...state,
        actionFailedItemIds: mutateSet(state.actionFailedItemIds, action.itemIds, true),
      };
  }
}

const INITIAL_APPROVALS_QUEUE: ApprovalsQueueState = {
  error: null,
  selectedIds: new Set(),
  previewItem: null,
  resolvedItemSignatures: new Map(),
  busyItemIds: new Set(),
  actionFailedItemIds: new Set(),
};

const InboxContext = createContext<{ enabled: boolean; activeId?: string }>({ enabled: false });
function subscribeDesktopReview(callback: () => void) {
  const query = window.matchMedia('(min-width: 1024px)');
  query.addEventListener('change', callback);
  return () => {
    query.removeEventListener('change', callback);
  };
}
function desktopReviewSnapshot() {
  return (
    typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1024px)').matches
  );
}
function serverReviewSnapshot() {
  return false;
}

interface Props {
  layout?: 'list' | 'inbox';
  boardId?: string;
  projectId?: string;
  decisionOnly?: boolean;
  guided?: boolean;
  suggestions: SuggestionBundle[];
  nextCursor?: string | null;
  status?: 'pending' | 'failed' | 'resolved' | 'all';
  allowBulkAccept?: boolean;
  allowBulkReject?: boolean;
  timezone?: string;
  emptyState?: {
    title: string;
    body: string;
    href?: string;
    action?: string;
  };
  folded?: {
    title: string;
    summary: {
      singular: string;
      plural: string;
    };
    className: string;
    summaryClassName?: string;
    bodyClassName?: string;
    titleClassName?: string;
    countClassName?: string;
    openLabelClassName?: string;
  };
}

function suggestionItemSignature(item: SuggestionItem): string {
  return stableJson({
    id: item.id,
    status: item.status,
    operation: item.operation,
    targetKind: item.targetKind,
    targetId: item.targetId,
    title: item.title,
    description: item.description,
    proposedPayload: item.proposedPayload,
    failureReason: item.failureReason,
    supersededByItemId: item.supersededByItemId ?? null,
    supersededReason: item.supersededReason ?? null,
    calendarResolutionHint: item.calendarResolutionHint ?? null,
  });
}

interface FormattedPayloadField {
  key: string;
  label: string;
  value: string;
}

const MAX_INLINE_PAYLOAD_VALUE_LENGTH = 120;
const TOKEN_PAYLOAD_FIELDS = new Set([
  'field',
  'kind',
  'proposalRole',
  'proposalStatus',
  'recurrenceEditMode',
  'showAs',
  'stage',
  'type',
  'visibility',
]);
const CLEARABLE_PAYLOAD_FIELDS = new Set([
  'assigneeUserId',
  'description',
  'dueAt',
  'location',
  'ownerUserId',
  'priority',
  'reminderMinutes',
  'rrule',
  'stage',
  'visibilityUserIds',
]);

function formatPayloadFields(
  payload: Record<string, unknown>,
  region: RegionalFormat,
  itemTitle?: string,
  operation?: string,
): FormattedPayloadField[] {
  const fields: FormattedPayloadField[] = [];
  const boardUpdateField =
    typeof payload.field === 'string' && Object.hasOwn(payload, 'newValue') ? payload.field : null;
  for (const [key, value] of Object.entries(payload)) {
    if (boardUpdateField && key === 'field') continue;
    if (boardUpdateField && key === 'newValue') {
      const displayNameKey =
        boardUpdateField === 'responsibleUserId'
          ? 'responsibleName'
          : boardUpdateField === 'laneId'
            ? 'laneName'
            : null;
      if (displayNameKey && payloadString(payload, displayNameKey)) {
        continue;
      }
      fields.push({
        key: boardUpdateField,
        label: payloadFieldLabel(boardUpdateField),
        value: formatBoardUpdateValue(boardUpdateField, value, region),
      });
      continue;
    }

    const normalizedKey = key.toLowerCase();
    const duplicatesItemTitle =
      (key === 'canonicalName' || key === 'title') &&
      typeof value === 'string' &&
      value.trim() === itemTitle?.trim();
    const displaysClearedValue =
      value === null && operation === 'update' && CLEARABLE_PAYLOAD_FIELDS.has(key);
    if (
      (value === null && !displaysClearedValue) ||
      value === undefined ||
      value === '' ||
      duplicatesItemTitle ||
      key === 'metadata' ||
      key === 'localRef' ||
      key === 'fromRef' ||
      key === 'toRef' ||
      key === 'fromName' ||
      key === 'toName' ||
      (!displaysClearedValue && (normalizedKey.endsWith('id') || normalizedKey.endsWith('ids')))
    ) {
      continue;
    }
    fields.push({
      key,
      label: payloadFieldLabel(key),
      value: displaysClearedValue
        ? clearedPayloadValue(key)
        : formatPayloadValue(key, value, region),
    });
  }
  return fields;
}

function payloadFieldText(field: FormattedPayloadField, compact = false): string {
  const value =
    compact && field.value.length > MAX_INLINE_PAYLOAD_VALUE_LENGTH
      ? `${field.value.slice(0, MAX_INLINE_PAYLOAD_VALUE_LENGTH - 1).trimEnd()}…`
      : field.value;
  return field.key === 'dueAt' ? value : `${field.label} ${value}`;
}

function payloadFieldLabel(key: string): string {
  const labels: Record<string, string> = {
    aliases: 'Also known as',
    allDay: 'All day',
    assigneeName: 'Assignee',
    assigneeUserId: 'Assignee',
    boardName: 'Board',
    canonicalName: 'Name',
    description: 'Details',
    dueAt: 'Due',
    endAt: 'Ends',
    entityName: 'Item',
    linkedEntityNames: 'Linked records',
    laneId: 'Lane',
    laneName: 'Lane',
    location: 'Location',
    nextStep: 'Next step',
    notes: 'Notes',
    ownerName: 'Owner',
    ownerUserId: 'Owner',
    parentName: 'Parent',
    position: 'Position',
    priority: 'Priority',
    reminderMinutes: 'Reminder',
    responsibleName: 'Responsible',
    responsibleUserId: 'Responsible',
    rrule: 'Recurrence',
    showAs: 'Show as',
    stage: 'Stage',
    startAt: 'Starts',
    status: 'Status',
    timezone: 'Time zone',
    title: 'Title',
    type: 'Type',
    visibilityUserIds: 'People with access',
    visibilityUserNames: 'People with access',
  };
  return labels[key] ?? humanizeToken(key);
}

function itemActionLabel(item: SuggestionItem): string {
  const operation =
    item.operation === 'archive_or_cancel'
      ? 'archive or cancel'
      : item.operation.replace(/_/g, ' ');
  if (item.targetKind === 'object') {
    const type = payloadString(item.proposedPayload, 'type');
    if (type === 'person') return `${operation} person`;
    if (type) return `${operation} ${type.replace(/_/g, ' ')}`;
  }
  const kind = itemKindLabel(item.targetKind);
  return `${operation} ${kind}`;
}

function itemKindLabel(kind: string): string {
  return isProposalTargetKind(kind) ? PROPOSAL_KINDS[kind].label : kind.replace(/_/g, ' ');
}

function approvalHistoryStatus(item: SuggestionItem): string {
  if (item.status === 'accepted' && item.metadata?.approval_decision === 'automatic')
    return automaticApprovalOutcome(item.metadata);
  return itemStatusLabel(item.status);
}

function itemStatusLabel(status: string): string {
  if (status === 'failed') return 'needs you';
  return status.replace(/_/g, ' ');
}

function formatPayloadValue(key: string, value: unknown, region: RegionalFormat): string {
  if (key === 'dueAt' && (typeof value === 'string' || value === null)) {
    return formatDueDateValue(value, region);
  }
  if ((key === 'startAt' || key === 'endAt') && typeof value === 'string') {
    return formatDisplayDateTime(value, region);
  }
  if (key === 'status' && typeof value === 'string') return statusLabel(value);
  if (TOKEN_PAYLOAD_FIELDS.has(key) && typeof value === 'string') return humanizeToken(value);
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return formatDisplayNumber(value, region.locale);
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) return formatDisplayDateTime(value, region);
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    return value
      .map((entry) =>
        typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean'
          ? String(entry)
          : entry === undefined
            ? 'undefined'
            : JSON.stringify(entry),
      )
      .join(', ');
  }
  return JSON.stringify(value);
}

function clearedPayloadValue(key: string): string {
  if (key === 'dueAt') return 'No due date';
  return key === 'ownerUserId' || key === 'assigneeUserId' ? 'Unassigned' : 'None';
}

function formatBoardUpdateValue(field: string, value: unknown, region: RegionalFormat): string {
  if (field === 'responsibleUserId') return value === null ? 'Unassigned' : 'Selected team member';
  if (field === 'laneId') return value === null ? 'No lane' : 'Selected lane';
  if (value === null) return field === 'dueAt' ? 'No due date' : 'None';
  return formatPayloadValue(field, value, region);
}

function formatDueDateValue(value: string | null, region: RegionalFormat): string {
  const due = presentDueDate(value, region);
  if (due.status === 'invalid') return due.compactText;
  return due.dateLabel ? `${due.label} · ${due.dateLabel}` : due.compactText;
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function payloadBoolean(payload: Record<string, unknown>, key: string): boolean | null {
  const value = payload[key];
  return typeof value === 'boolean' ? value : null;
}

function localActionFailureReason(item: SuggestionItem): string | null {
  if (item.targetKind === 'calendar_event' && item.operation === 'create') {
    const start =
      payloadString(item.proposedPayload, 'startAt') ??
      payloadString(item.proposedPayload, 'startDate') ??
      payloadString(item.proposedPayload, 'startsAt');
    const end =
      payloadString(item.proposedPayload, 'endAt') ??
      payloadString(item.proposedPayload, 'endDate') ??
      payloadString(item.proposedPayload, 'endsAt') ??
      start;
    if (!start || !end) {
      return 'Calendar proposal is missing a start or end time. Reject it or revise the source details before accepting.';
    }
  }
  return null;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function calendarRangeLabel(input: {
  startAt: string | null;
  endAt: string | null;
  allDay?: boolean | null;
  timezone: string;
  locale: string;
}): string | null {
  if (input.allDay) {
    if (!input.startAt || !input.endAt) {
      if (input.startAt) {
        return `Starts ${formatDisplayDate(input.startAt, input)}`;
      }
      if (input.endAt) {
        return `Ends ${formatDisplayDate(input.endAt, input)}`;
      }
      return null;
    }
    const startLabel = formatDisplayDate(input.startAt, input);
    const endLabel = formatAllDayCalendarDate(input.endAt, input, true);
    return startLabel === endLabel ? startLabel : `${startLabel} - ${endLabel}`;
  }
  if (input.startAt && input.endAt) {
    return `${formatDisplayDateTime(input.startAt, input)} -> ${formatDisplayDateTime(input.endAt, input)}`;
  }
  if (input.startAt) {
    return `Starts ${formatDisplayDateTime(input.startAt, input)}`;
  }
  if (input.endAt) {
    return `Ends ${formatDisplayDateTime(input.endAt, input)}`;
  }
  return null;
}

function proposedCalendarRange(
  item: SuggestionItem,
  timezone: string,
  locale: string,
): string | null {
  const eventTimezone = payloadString(item.proposedPayload, 'timezone') ?? timezone;
  return calendarRangeLabel({
    startAt: payloadString(item.proposedPayload, 'startAt'),
    endAt: payloadString(item.proposedPayload, 'endAt'),
    allDay: payloadBoolean(item.proposedPayload, 'allDay'),
    timezone: eventTimezone,
    locale,
  });
}

function calendarEventRange(
  event: CalendarResolutionEvent,
  timezone: string,
  locale: string,
): string {
  return (
    calendarRangeLabel({
      startAt: event.startAt,
      endAt: event.endAt,
      allDay: event.allDay,
      timezone: event.timezone || timezone,
      locale,
    }) ?? event.startAt
  );
}

function approvalSourceLabel(bundle: SuggestionBundle): string {
  if (bundle.source === 'chat') return 'From Ask';
  const sources = uniqueStrings(
    bundle.evidence.flatMap((evidence) =>
      evidence.agent
        ? [agentLabel(evidence.agent)]
        : evidence.source
          ? [evidenceSourceLabel(evidence.source)]
          : [],
    ),
  );
  return sources.length === 1 && sources[0] ? sources[0] : 'From captured work';
}

function objectMergeHref(item: SuggestionItem): string {
  const objectIds = item.proposedPayload.objectIds;
  const ids = Array.isArray(objectIds)
    ? objectIds.filter((value): value is string => typeof value === 'string')
    : [];
  const survivorId =
    typeof item.proposedPayload.survivorId === 'string' ? item.proposedPayload.survivorId : null;
  const orderedIds =
    survivorId && ids.includes(survivorId)
      ? [survivorId, ...ids.filter((id) => id !== survivorId)]
      : ids;
  return `/app/objects/merge?ids=${orderedIds.join(',')}&suggestionItemId=${item.id}`;
}

function localRefLabel(bundle: SuggestionBundle, ref: string): string {
  const normalizedRef = ref.trim().toLowerCase();
  const item = bundle.items.find(
    (candidate) =>
      typeof candidate.proposedPayload.localRef === 'string' &&
      candidate.proposedPayload.localRef.trim().toLowerCase() === normalizedRef,
  );
  if (!item) return displayText(ref);
  return typeof item.proposedPayload.canonicalName === 'string'
    ? displayText(item.proposedPayload.canonicalName)
    : displayText(item.title);
}

function relationshipEndpoints(item: SuggestionItem, bundle: SuggestionBundle) {
  if (item.targetKind !== 'object_relationship') return null;
  const resolveRef = (ref: string) =>
    bundle.items.some(
      (candidate) =>
        typeof candidate.proposedPayload.localRef === 'string' &&
        candidate.proposedPayload.localRef.trim().toLowerCase() === ref.trim().toLowerCase(),
    )
      ? localRefLabel(bundle, ref)
      : null;
  const from =
    typeof item.proposedPayload.fromRef === 'string'
      ? resolveRef(item.proposedPayload.fromRef)
      : typeof item.proposedPayload.fromDisplayName === 'string'
        ? displayText(item.proposedPayload.fromDisplayName)
        : typeof item.proposedPayload.fromName === 'string'
          ? displayText(item.proposedPayload.fromName)
          : null;
  const to =
    typeof item.proposedPayload.toRef === 'string'
      ? resolveRef(item.proposedPayload.toRef)
      : typeof item.proposedPayload.toDisplayName === 'string'
        ? displayText(item.proposedPayload.toDisplayName)
        : typeof item.proposedPayload.toName === 'string'
          ? displayText(item.proposedPayload.toName)
          : null;
  const kind =
    typeof item.proposedPayload.kind === 'string' ? item.proposedPayload.kind : 'related';
  return from && to ? { from, to, kind: displayText(kind) } : null;
}

function approvalDependencyText(item: SuggestionItem, bundle: SuggestionBundle): string | null {
  const refs = [
    typeof item.proposedPayload.fromRef === 'string' ? item.proposedPayload.fromRef : null,
    typeof item.proposedPayload.toRef === 'string' ? item.proposedPayload.toRef : null,
    typeof item.proposedPayload.localRef === 'string' ? item.proposedPayload.localRef : null,
  ].filter((ref): ref is string => !!ref && ref.trim().length > 0);
  const dependencyLabels: string[] = [];
  for (const ref of refs) {
    if (ref !== item.proposedPayload.localRef) dependencyLabels.push(localRefLabel(bundle, ref));
  }
  const uniqueDependencyLabels = uniqueStrings(dependencyLabels);
  if (uniqueDependencyLabels.length === 0) return null;
  if (relationshipEndpoints(item, bundle))
    return uniqueDependencyLabels.length === 1
      ? 'Requires the referenced record in this group.'
      : 'Requires both referenced records in this group.';
  return `Depends on ${uniqueDependencyLabels.join(' and ')} in this bundle.`;
}

function foldedSummaryText(
  count: number,
  summary: NonNullable<Props['folded']>['summary'],
): string {
  return `${count} ${count === 1 ? summary.singular : summary.plural}`;
}

/** The rows still open to a decision, with versions of one task folded together. */
function useApprovalRows(
  loadedSuggestions: SuggestionBundle[],
  resolvedItemSignatures: ReadonlyMap<string, string>,
) {
  const serverItemSignatures = useMemo(
    () =>
      new Map(
        loadedSuggestions.flatMap((bundle) =>
          bundle.items.map((item) => [item.id, suggestionItemSignature(item)] as const),
        ),
      ),
    [loadedSuggestions],
  );
  const effectiveResolvedItemIds = useMemo(() => {
    const next = new Set<string>();
    for (const [id, signature] of resolvedItemSignatures) {
      if (serverItemSignatures.get(id) === signature) next.add(id);
    }
    return next;
  }, [resolvedItemSignatures, serverItemSignatures]);
  const visibleSuggestions = useMemo(
    () =>
      loadedSuggestions.flatMap((bundle) => {
        const items = bundle.items.filter((item) => !effectiveResolvedItemIds.has(item.id));
        return items.length > 0 ? [{ ...bundle, items }] : [];
      }),
    [effectiveResolvedItemIds, loadedSuggestions],
  );
  const { bundles: rows, versions } = useMemo(
    () => foldTaskVersions<SuggestionItem, SuggestionBundle>(visibleSuggestions),
    [visibleSuggestions],
  );
  return { serverItemSignatures, visibleSuggestions, rows, versions };
}

export function ApprovalsClient({
  layout = 'list',
  boardId,
  guided = false,
  suggestions,
  nextCursor = null,
  projectId,
  decisionOnly,
  status = 'pending',
  allowBulkAccept = true,
  allowBulkReject = true,
  timezone,
  emptyState,
  folded,
}: Props) {
  const desktopReview = useSyncExternalStore(
    subscribeDesktopReview,
    desktopReviewSnapshot,
    serverReviewSnapshot,
  );
  const inbox = layout === 'inbox';
  const previewTriggerRef = useRef<HTMLElement | null>(null);
  const workspaceTimezone = useWorkspaceTimezone();
  const resolvedTimezone = timezone ?? workspaceTimezone;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [pageState, setPageState] = useState<{
    extraSuggestions: SuggestionBundle[];
    extraCursor: string | null;
    paged: boolean;
    loadError: string | null;
  }>({ extraSuggestions: [], extraCursor: null, paged: false, loadError: null });
  const [loadingMore, startLoadingMore] = useTransition();
  const loadingPage = useRef(false);
  const pageCursor = pageState.paged ? pageState.extraCursor : nextCursor;
  const loadedSuggestions = useMemo(() => {
    const seen = new Set(suggestions.map((bundle) => bundle.id));
    return [...suggestions, ...pageState.extraSuggestions.filter((bundle) => !seen.has(bundle.id))];
  }, [pageState.extraSuggestions, suggestions]);
  const [
    { error, selectedIds, previewItem, resolvedItemSignatures, busyItemIds, actionFailedItemIds },
    dispatch,
  ] = useReducer(approvalsQueueReducer, INITIAL_APPROVALS_QUEUE);
  const inFlightItemIdsRef = useRef<Set<string> | null>(null);
  inFlightItemIdsRef.current ??= new Set();
  const { serverItemSignatures, visibleSuggestions, rows, versions } = useApprovalRows(
    loadedSuggestions,
    resolvedItemSignatures,
  );
  const visiblePendingItemCount = rows.reduce(
    (sum, bundle) =>
      sum + bundle.items.filter((item) => isActionableSuggestionStatus(item.status)).length,
    0,
  );

  function clearBusy(itemIds: string[]) {
    if (itemIds.length === 0) return;
    dispatch({ type: 'clearBusy', itemIds });
  }

  function restoreItems(itemIds: string[]) {
    if (itemIds.length === 0) return;
    dispatch({ type: 'restoreItems', itemIds });
  }

  function markActionFailures(itemIds: string[]) {
    if (itemIds.length === 0) return;
    dispatch({ type: 'markFailures', itemIds });
  }

  function run(
    action: () => Promise<SuggestionActionState>,
    optimisticItemIds: string[],
    messages: DecisionMessages,
  ) {
    const inFlightItemIds = inFlightItemIdsRef.current;
    if (!inFlightItemIds) return;
    if (optimisticItemIds.some((id) => inFlightItemIds.has(id))) return;
    for (const id of optimisticItemIds) inFlightItemIds.add(id);
    dispatch({
      type: 'beginRun',
      itemIds: optimisticItemIds,
      signatures: serverItemSignatures,
    });
    startTransition(async () => {
      // Suggestion actions revalidate on success, so the action response already
      // re-renders the queue. Only a failure needs a separate resync.
      let resync = true;
      try {
        const result = await notifyAction({
          id: messages.id,
          loading: messages.loading.endsWith('…') ? messages.loading : `${messages.loading}…`,
          success: messages.success,
          error: messages.error ?? 'Couldn’t finish this action',
          tone: (outcome) => (outcome.failedItemIds?.length ? 'warning' : 'success'),
          run: action,
        });
        const needsReviewer =
          !result.error && 'failedItemIds' in result ? (result.failedItemIds ?? []) : [];
        resync = Boolean(result.error) || needsReviewer.length > 0;
        restoreItems(needsReviewer);
        markActionFailures(needsReviewer);
        if (result.error) {
          const optimisticIds = new Set(optimisticItemIds);
          const failedItemIds =
            'failedItemIds' in result
              ? (result.failedItemIds ?? []).filter((id) => optimisticIds.has(id))
              : [];
          const restoreItemIds = failedItemIds.length > 0 ? failedItemIds : optimisticItemIds;
          // A failed choice retires no other version, so the whole row returns.
          restoreItems(
            restoreItemIds.flatMap(
              (id) => versions.get(id)?.map((version) => version.item.id) ?? [id],
            ),
          );
          markActionFailures(restoreItemIds);
          dispatch({ type: 'setError', error: result.error });
        }
      } catch (err) {
        restoreItems(optimisticItemIds);
        markActionFailures(optimisticItemIds);
        dispatch({
          type: 'setError',
          error: err instanceof Error ? err.message : 'Approval action failed',
        });
      } finally {
        for (const id of optimisticItemIds) inFlightItemIdsRef.current?.delete(id);
        clearBusy(optimisticItemIds);
        if (resync) router.refresh();
      }
    });
  }

  function loadMore(selectAll = false): void {
    if (!pageCursor || loadingPage.current) return;
    loadingPage.current = true;
    startLoadingMore(async () => {
      let cursor: string | null = pageCursor;
      const additional: SuggestionBundle[] = [];
      try {
        do {
          const page = await loadSuggestionsPageAction({
            cursor,
            status,
            guided,
            boardId,
            projectId,
            decisionOnly,
          });
          if (page.error) throw new Error(page.error);
          additional.push(...page.suggestions);
          cursor = page.nextCursor;
        } while (selectAll && cursor);
        const extraCursor = cursor;
        setPageState((current) => {
          const seen = new Set(current.extraSuggestions.map((bundle) => bundle.id));
          return {
            extraSuggestions: [
              ...current.extraSuggestions,
              ...additional.filter((bundle) => !seen.has(bundle.id)),
            ],
            extraCursor,
            paged: true,
            loadError: null,
          };
        });
        if (selectAll) {
          const { actionableIds } = approvalSelection(
            [...visibleSuggestions, ...additional],
            new Set(),
            new Map(),
          );
          dispatch({ type: 'selectMany', itemIds: actionableIds, checked: true });
        }
      } catch (err) {
        setPageState((current) => ({
          ...current,
          loadError: err instanceof Error ? err.message : 'Could not load more.',
        }));
      } finally {
        loadingPage.current = false;
      }
    });
  }

  const activePreview = previewedProposal(
    visibleSuggestions,
    previewItem,
    inbox && desktopReview ? rows[0] : undefined,
  );
  const activeId = activePreview?.item.id;
  const activeRowId = activeId && (versions.get(activeId)?.[0]?.item.id ?? activeId);
  const inboxContext = useMemo(
    () => ({ enabled: inbox, activeId: activeRowId }),
    [inbox, activeRowId],
  );

  if (loadedSuggestions.length === 0 && pageCursor === null) {
    return <EmptyApprovals emptyState={emptyState} />;
  }

  function memberChosen(itemId: string, field: ProposalPersonField, userId: string) {
    // The action refreshes the first page. Pages loaded after it are held here.
    setPageState((current) => ({
      ...current,
      extraSuggestions: withChosenMember(current.extraSuggestions, itemId, field, userId),
    }));
  }

  const body = (
    <InboxContext value={inboxContext}>
      <VersionsContext value={versions}>
        <div
          className={
            inbox
              ? 'grid items-start gap-5 lg:grid-cols-[minmax(18rem,0.85fr)_minmax(0,1.15fr)]'
              : undefined
          }
        >
          <div className="min-w-0">
            <ApprovalListBody
              allowBulkAccept={allowBulkAccept}
              allowBulkReject={allowBulkReject}
              actionFailedItemIds={actionFailedItemIds}
              busyItemIds={busyItemIds}
              error={error}
              loadError={pageState.loadError}
              hasMore={pageCursor !== null}
              loadingMore={loadingMore}
              onLoadMore={() => {
                loadMore();
              }}
              onSelectAllMatching={() => {
                loadMore(true);
              }}
              pending={pending}
              run={run}
              selectedIds={selectedIds}
              timezone={resolvedTimezone}
              visibleSuggestions={rows}
              onPreview={(bundle, item) => {
                previewTriggerRef.current =
                  document.activeElement instanceof HTMLElement ? document.activeElement : null;
                dispatch({ type: 'openPreview', bundle, item });
              }}
              onSelectedChange={(itemId, checked) => {
                dispatch({ type: 'selectChange', itemId, checked });
              }}
              onSelectedMany={(itemIds, checked) => {
                dispatch({ type: 'selectMany', itemIds, checked });
              }}
              onClearSelection={() => {
                dispatch({ type: 'clearSelection' });
              }}
            />
          </div>
          {activePreview ? (
            <ActiveApprovalPreview
              activePreview={activePreview}
              inbox={inbox}
              desktopReview={desktopReview}
              returnFocusTo={previewTriggerRef.current}
              onClose={() => {
                dispatch({ type: 'closePreview' });
              }}
              timezone={resolvedTimezone}
              busyItemIds={busyItemIds}
              pending={pending}
              run={run}
              onMemberChosen={memberChosen}
              onVersionChosen={(version) => {
                dispatch({ type: 'openPreview', ...version });
              }}
            />
          ) : null}
        </div>
      </VersionsContext>
    </InboxContext>
  );

  if (!folded) return body;

  return (
    <FoldedApprovals
      folded={folded}
      visiblePendingItemCount={visiblePendingItemCount}
      body={body}
    />
  );
}

/** The open proposal as the list has it now, so an edit shows without reopening it. */
function previewedProposal(
  suggestions: SuggestionBundle[],
  open: Version | null,
  fallback: SuggestionBundle | undefined,
): Version | null {
  if (open) {
    for (const bundle of suggestions) {
      const item = bundle.items.find((candidate) => candidate.id === open.item.id);
      if (item) return { bundle, item };
    }
    return open;
  }
  const item = fallback?.items[0];
  return fallback && item ? { bundle: fallback, item } : null;
}

function withChosenMember(
  suggestions: SuggestionBundle[],
  itemId: string,
  field: ProposalPersonField,
  userId: string,
): SuggestionBundle[] {
  return suggestions.map((bundle) => ({
    ...bundle,
    items: bundle.items.map((item) =>
      item.id === itemId
        ? {
            ...item,
            failureReason: null,
            proposedPayload: { ...item.proposedPayload, [`${field}UserId`]: userId },
          }
        : item,
    ),
  }));
}

/** Names what tells the versions apart, for example "Due: 3 Aug / 5 Aug". */
function versionDifferences(versions: Version[], region: RegionalFormat): Map<string, string[]> {
  const fields = versions.map(
    ({ item }) =>
      new Map(
        formatPayloadFields(item.proposedPayload, region, item.title, item.operation).map(
          (field) => [field.label, field.value],
        ),
      ),
  );
  const differences = new Map<string, string[]>();
  for (const label of new Set(fields.flatMap((values) => [...values.keys()]))) {
    const values = fields.map((field) => field.get(label) ?? 'None');
    if (new Set(values).size > 1) differences.set(label, values);
  }
  return differences;
}

function versionsLabel(versions: Version[], region: RegionalFormat): string {
  const [difference] = versionDifferences(versions, region);
  const count = `${versions.length} versions`;
  return difference
    ? `${count} · ${difference[0]}: ${uniqueStrings(difference[1]).join(' / ')}`
    : count;
}

function EmptyApprovals({ emptyState }: Pick<Props, 'emptyState'>) {
  return (
    <EmptyState
      icon={Inbox}
      title={emptyState?.title ?? 'No proposals to review'}
      body={
        emptyState?.body ??
        'The timeline is collecting events. Proposals will appear here when something needs a decision.'
      }
      href={emptyState?.href ?? '/app/timeline'}
      action={emptyState?.action ?? 'Open timeline'}
    />
  );
}

function ActiveApprovalPreview({
  activePreview,
  inbox,
  desktopReview,
  returnFocusTo,
  onClose,
  timezone,
  busyItemIds,
  pending,
  run,
  onMemberChosen,
  onVersionChosen,
}: {
  activePreview: Version;
  inbox: boolean;
  desktopReview: boolean;
  returnFocusTo: HTMLElement | null;
  onClose: () => void;
  timezone: string;
  busyItemIds: Set<string>;
  pending: boolean;
  run: ApprovalAction;
  onMemberChosen: (itemId: string, field: ProposalPersonField, userId: string) => void;
  onVersionChosen: (version: Version) => void;
}) {
  const region = useRegionalFormat();
  const versionsByItem = useContext(VersionsContext);
  const versions = versionsByItem.get(activePreview.item.id);
  const differences = versions ? [...versionDifferences(versions, region)] : [];
  const decidedIds = decidedItemIds(activePreview.item, versionsByItem);
  return (
    <ApprovalPreviewDialog
      attention={approvalAttention(activePreview.item)}
      versions={versions?.map(({ item }, index) => ({
        id: item.id,
        summary:
          differences
            .map(([label, values]) => `${label}: ${values[index] ?? 'None'}`)
            .join(' · ') || 'Same details',
        proposedAt: item.createdAt ? formatDisplayDateTime(item.createdAt, region) : '',
      }))}
      onChooseVersion={(itemId) => {
        const version = versions?.find(({ item }) => item.id === itemId);
        if (version) onVersionChosen(version);
      }}
      onMemberChosen={onMemberChosen}
      onUpdateExisting={
        existingRecordId(activePreview.item)
          ? () => {
              run(
                () => updateExistingTaskAction({ itemId: activePreview.item.id }),
                decidedIds,
                decisionMessages('accept', 1, activePreview.item.title, activePreview.item.id),
              );
            }
          : undefined
      }
      presentation={inbox ? (desktopReview ? 'panel' : 'sheet') : 'dialog'}
      reason={[
        activePreview.bundle.reason,
        approvalDependencyText(activePreview.item, activePreview.bundle),
      ]
        .filter(Boolean)
        .join('\n')}
      returnFocusTo={returnFocusTo}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      item={{
        ...activePreview.item,
        evidence: activePreview.item.evidence?.length
          ? activePreview.item.evidence
          : activePreview.bundle.evidence,
      }}
      timezone={timezone}
      actionLabel={itemActionLabel(activePreview.item)}
      onUndo={
        activePreview.item.status === 'accepted' &&
        activePreview.item.metadata?.task_update_undo_available === true
          ? () => {
              run(
                async () => {
                  const result = await undoAutomaticTaskUpdateAction({
                    itemId: activePreview.item.id,
                  });
                  if (result.ok) onClose();
                  return result;
                },
                [],
                {
                  id: `undo:${activePreview.item.id}`,
                  loading: 'Restoring task fields…',
                  success: 'Task fields restored',
                  error: 'Could not restore task fields',
                },
              );
            }
          : undefined
      }
      acceptDisabled={
        activePreview.item.evidenceStatus === 'stale' &&
        isActionableSuggestionStatus(activePreview.item.status)
      }
      busy={inbox ? busyItemIds.size > 0 : busyItemIds.has(activePreview.item.id)}
      pending={pending}
      mergeHref={
        activePreview.item.targetKind === 'object_merge'
          ? objectMergeHref(activePreview.item)
          : null
      }
      onAccept={() => {
        run(
          () => acceptSuggestionItemAction({ itemId: activePreview.item.id }),
          decidedIds,
          decisionMessages('accept', 1, activePreview.item.title, activePreview.item.id),
        );
      }}
      onReject={(reason) => {
        run(
          () =>
            versions
              ? rejectVisibleSuggestionsAction({
                  suggestions: versions.map(({ bundle, item }) => ({
                    suggestionId: bundle.id,
                    itemIds: [item.id],
                  })),
                  ...(reason && { reason }),
                })
              : rejectSuggestionItemAction({
                  itemId: activePreview.item.id,
                  ...(reason && { reason }),
                }),
          decidedIds,
          decisionMessages('reject', 1, activePreview.item.title, activePreview.item.id),
        );
      }}
    />
  );
}

function FoldedApprovals({
  folded,
  visiblePendingItemCount,
  body,
}: {
  folded: {
    title: string;
    summary: {
      singular: string;
      plural: string;
    };
    className: string;
    summaryClassName?: string;
    bodyClassName?: string;
    titleClassName?: string;
    countClassName?: string;
    openLabelClassName?: string;
  };
  visiblePendingItemCount: number;
  body: JSX.Element;
}) {
  return (
    <details className={folded.className}>
      <summary className={folded.summaryClassName ?? 'cursor-pointer list-none'}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className={folded.titleClassName ?? 'text-xs text-fg'}>{folded.title}</h2>
            <p className={folded.countClassName ?? 'mt-1 text-sm text-fg-muted'}>
              {foldedSummaryText(visiblePendingItemCount, folded.summary)}
            </p>
          </div>
          <span className={folded.openLabelClassName ?? 'text-xs text-fg-dim'}>Open</span>
        </div>
      </summary>
      <div className={folded.bodyClassName ?? 'mt-4'}>{body}</div>
    </details>
  );
}
function decisionMessages(
  kind: 'accept' | 'reject',
  count: number,
  title?: string,
  itemId?: string,
): DecisionMessages {
  const id = count === 1 && itemId ? `approval:${itemId}:${kind}` : `approval:bulk-${kind}`;
  if (count === 1) {
    const label = displayText(title ?? 'proposal');
    return kind === 'accept'
      ? {
          id,
          loading: 'Accepting proposal',
          success: ({ accepted, merged, failedItemIds }) => {
            if (failedItemIds?.length) return `${label} needs you`;
            return merged && !accepted
              ? `${label} was already covered, so nothing was duplicated`
              : `Accepted ${label}`;
          },
        }
      : { id, loading: 'Rejecting proposal', success: `Rejected ${label}` };
  }
  return kind === 'accept'
    ? {
        id,
        loading: `Accepting ${count} proposals`,
        success: (result) => acceptanceSummary(result, count),
      }
    : { id, loading: `Rejecting ${count} proposals`, success: `Rejected ${count} proposals` };
}

function acceptanceSummary(result: SuggestionActionState, count: number): string {
  const { accepted = count, merged = 0, failedItemIds = [] } = result;
  const parts = [
    ...(accepted > 0 ? [`Accepted ${accepted}`] : []),
    ...(merged > 0 ? [`${merged} merged as ${merged === 1 ? 'a duplicate' : 'duplicates'}`] : []),
    ...(failedItemIds.length > 0
      ? [`${failedItemIds.length} ${failedItemIds.length === 1 ? 'needs' : 'need'} you`]
      : []),
  ];
  return parts.length > 0 ? parts.join(' · ') : 'These proposals were already handled';
}

function ApprovalListSelectionControls({
  actionableIds,
  allVisibleSelected,
  hasMore,
  loadingMore,
  pending,
  onSelectedMany,
  onSelectAllMatching,
}: {
  actionableIds: string[];
  allVisibleSelected: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  pending: boolean;
  onSelectedMany: (ids: string[], checked: boolean) => void;
  onSelectAllMatching: () => void;
}) {
  if (!actionableIds.length) return null;
  return (
    <div className="flex min-h-10 items-center border-b border-border bg-surface/70 px-1 sm:px-2">
      <ApprovalSelectAllControl
        checked={allVisibleSelected}
        count={actionableIds.length}
        label="Select all visible proposals"
        visibleLabel="Select all visible"
        onChange={(checked) => {
          onSelectedMany(actionableIds, checked);
        }}
      />
      {hasMore ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={loadingMore || pending}
          onClick={onSelectAllMatching}
        >
          {loadingMore ? 'Loading proposals…' : 'Select all matching'}
        </Button>
      ) : null}
    </div>
  );
}

function ApprovalListBody({
  allowBulkAccept,
  allowBulkReject,
  actionFailedItemIds,
  busyItemIds,
  error,
  loadError,
  hasMore,
  loadingMore,
  onLoadMore,
  onSelectAllMatching,
  pending,
  run,
  selectedIds,
  timezone,
  visibleSuggestions,
  onPreview,
  onSelectedChange,
  onSelectedMany,
  onClearSelection,
}: {
  allowBulkAccept: boolean;
  allowBulkReject: boolean;
  actionFailedItemIds: Set<string>;
  busyItemIds: Set<string>;
  error: string | null;
  loadError: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onSelectAllMatching: () => void;
  pending: boolean;
  run: ApprovalAction;
  selectedIds: Set<string>;
  timezone: string;
  visibleSuggestions: SuggestionBundle[];
  onPreview: (bundle: SuggestionBundle, item: SuggestionItem) => void;
  onSelectedChange: (itemId: string, checked: boolean) => void;
  onSelectedMany: (itemIds: string[], checked: boolean) => void;
  onClearSelection: () => void;
}) {
  const [progress, setProgress] = useState<string | null>(null);
  const selectable = allowBulkAccept || allowBulkReject;
  const {
    selectedItems,
    selectedByBundle,
    selectedAccept,
    selectedAcceptByBundle,
    actionableIds,
    allVisibleSelected,
  }: {
    selectedItems: SuggestionItem[];
    selectedByBundle: { suggestionId: string; itemIds: string[] }[];
    selectedAccept: SuggestionItem[];
    selectedAcceptByBundle: { suggestionId: string; itemIds: string[] }[];
    actionableIds: string[];
    allVisibleSelected: boolean;
  } = approvalSelection(visibleSuggestions, selectedIds, useContext(VersionsContext));

  return (
    <div className="space-y-0">
      {error ? (
        <p className="px-3 py-2 text-sm text-fg" role="alert">
          {error}
        </p>
      ) : null}
      {selectable ? (
        <ApprovalSelectionBar
          selectedItems={selectedItems}
          onClearSelection={onClearSelection}
          allowBulkReject={allowBulkReject}
          pending={pending}
          run={run}
          onProgress={setProgress}
          selectedByBundle={selectedByBundle}
          allowBulkAccept={allowBulkAccept}
          selectedAccept={selectedAccept}
          selectedAcceptByBundle={selectedAcceptByBundle}
        />
      ) : null}
      {progress ? (
        <output className="px-3 py-2 text-xs text-fg-dim">{progress}</output>
      ) : pending && visibleSuggestions.length === 0 ? (
        <ApprovalUpdatingState />
      ) : null}
      <div>
        {selectable && (
          <ApprovalListSelectionControls
            actionableIds={actionableIds}
            allVisibleSelected={allVisibleSelected}
            hasMore={hasMore}
            loadingMore={loadingMore}
            pending={pending}
            onSelectedMany={onSelectedMany}
            onSelectAllMatching={onSelectAllMatching}
          />
        )}
        <VirtualList
          items={visibleSuggestions}
          getItemKey={(bundle) => bundle.id}
          estimateSize={220}
          renderItem={(bundle) => (
            <ApprovalBundleRow
              actionFailedItemIds={actionFailedItemIds}
              bundle={bundle}
              busyItemIds={busyItemIds}
              pending={pending}
              run={run}
              selectable={selectable}
              selectedIds={selectedIds}
              timezone={timezone}
              onPreview={onPreview}
              onSelectedChange={onSelectedChange}
              onSelectedMany={onSelectedMany}
            />
          )}
        />
      </div>
      <InfiniteScroll
        hasMore={hasMore}
        loading={loadingMore}
        error={loadError}
        onLoadMore={onLoadMore}
        boundLabel="No more matching approvals"
        hideBound={visibleSuggestions.length === 0 && !hasMore}
      />
    </div>
  );
}

function ApprovalSelectionBar({
  selectedItems,
  onClearSelection,
  allowBulkReject,
  pending,
  run,
  onProgress,
  selectedByBundle,
  allowBulkAccept,
  selectedAccept,
  selectedAcceptByBundle,
}: {
  selectedItems: SuggestionItem[];
  onClearSelection: () => void;
  allowBulkReject: boolean;
  pending: boolean;
  run: ApprovalAction;
  onProgress: (text: string | null) => void;
  selectedByBundle: { suggestionId: string; itemIds: string[] }[];
  allowBulkAccept: boolean;
  selectedAccept: SuggestionItem[];
  selectedAcceptByBundle: { suggestionId: string; itemIds: string[] }[];
}) {
  const acceptIds = selectedAcceptByBundle.flatMap((bundle) => bundle.itemIds);
  return (
    <SelectionBar
      className="border-t-0 border-border bg-surface [&>output]:basis-full sm:[&>output]:basis-auto"
      count={selectedItems.length}
      label={selectedItems.length === 1 ? 'proposal selected' : 'proposals selected'}
      onClear={onClearSelection}
      actions={
        <>
          {allowBulkReject ? (
            <RejectProposal
              count={selectedItems.length}
              disabled={pending || selectedItems.length === 0}
              onReject={(reason) => {
                run(
                  () =>
                    decideInBatches(selectedByBundle, onProgress, (suggestions) =>
                      rejectVisibleSuggestionsAction({ suggestions, ...(reason && { reason }) }),
                    ),
                  selectedByBundle.flatMap((bundle) => bundle.itemIds),
                  decisionMessages('reject', selectedItems.length),
                );
              }}
            />
          ) : null}
          {allowBulkAccept ? (
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={pending || selectedAccept.length === 0}
              onClick={() => {
                run(
                  () =>
                    decideInBatches(selectedAcceptByBundle, onProgress, (suggestions) =>
                      acceptVisibleSuggestionsAction({ suggestions }),
                    ),
                  acceptIds,
                  decisionMessages('accept', acceptIds.length),
                );
              }}
            >
              <Check className="size-4" />
              Accept
            </Button>
          ) : null}
        </>
      }
    />
  );
}

interface SelectedBundle {
  suggestionId: string;
  itemIds: string[];
}

async function decideInBatches(
  selected: SelectedBundle[],
  onProgress: (text: string | null) => void,
  decide: (batch: SelectedBundle[]) => Promise<SuggestionActionState>,
): Promise<SuggestionActionState> {
  const total = selected.reduce((sum, bundle) => sum + bundle.itemIds.length, 0);
  const batches: SelectedBundle[][] = [];
  let current: SelectedBundle[] = [];
  let count = 0;
  // Keep related items together so the server can resolve dependencies within their bundle.
  for (const bundle of selected) {
    if (count && count + bundle.itemIds.length > 20) {
      batches.push(current);
      current = [];
      count = 0;
    }
    current.push(bundle);
    count += bundle.itemIds.length;
  }
  if (current.length) batches.push(current);
  let processed = 0;
  const failedItemIds: string[] = [];
  let accepted: number | undefined;
  let merged = 0;
  let error: string | undefined;
  try {
    for (const batch of batches) {
      onProgress(`Updating approvals… ${processed} of ${total} processed`);
      const ids = batch.flatMap((bundle) => bundle.itemIds);
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- The server already processes independent bundles concurrently. One request at a time bounds writes and reports completed progress.
        const result = await decide(batch);
        if (result.error) {
          error = result.error;
          failedItemIds.push(...(result.failedItemIds?.length ? result.failedItemIds : ids));
        } else {
          failedItemIds.push(...(result.failedItemIds ?? []));
        }
        if (result.accepted !== undefined) accepted = (accepted ?? 0) + result.accepted;
        merged += result.merged ?? 0;
      } catch (err) {
        error = err instanceof Error ? err.message : 'Approval action failed';
        failedItemIds.push(...ids);
      }
      processed += ids.length;
    }
  } finally {
    onProgress(null);
  }
  if (!error)
    return {
      ok: true,
      merged,
      ...(accepted === undefined ? {} : { accepted }),
      ...(failedItemIds.length > 0 ? { failedItemIds } : {}),
    };
  return {
    error:
      batches.length === 1
        ? error
        : `Couldn’t finish ${failedItemIds.length} of ${total} proposals. ${error}`,
    failedItemIds,
  };
}

function approvalSelection(
  visibleSuggestions: SuggestionBundle[],
  selectedIds: Set<string>,
  versions: ReadonlyMap<string, Version[]>,
) {
  const selectedItems: SuggestionItem[] = [];
  const selectedAccept: SuggestionItem[] = [];
  const reject = new Map<string, string[]>();
  const accept = new Map<string, string[]>();
  const actionableIds: string[] = [];
  const add = (groups: Map<string, string[]>, version: Version) => {
    groups.set(version.bundle.id, [...(groups.get(version.bundle.id) ?? []), version.item.id]);
  };
  for (const bundle of visibleSuggestions) {
    for (const item of bundle.items) {
      if (!isActionableSuggestionStatus(item.status)) continue;
      actionableIds.push(item.id);
      if (!selectedIds.has(item.id)) continue;
      const acceptable = item.targetKind !== 'object_merge' && item.evidenceStatus !== 'stale';
      selectedItems.push(item);
      if (acceptable) selectedAccept.push(item);
      for (const version of versions.get(item.id) ?? [{ bundle, item }]) {
        add(reject, version);
        if (acceptable) add(accept, version);
      }
    }
  }
  const byBundle = (groups: Map<string, string[]>): SelectedBundle[] =>
    Array.from(groups, ([suggestionId, itemIds]) => ({ suggestionId, itemIds }));
  const selectedByBundle = byBundle(reject);
  const selectedAcceptByBundle = byBundle(accept);
  const allVisibleSelected =
    actionableIds.length > 0 && actionableIds.every((id) => selectedIds.has(id));
  return {
    selectedItems,
    selectedByBundle,
    selectedAccept,
    selectedAcceptByBundle,
    actionableIds,
    allVisibleSelected,
  };
}

function ApprovalUpdatingState() {
  return <output className="px-3 py-2 text-xs text-fg-dim">Updating approvals…</output>;
}

function ApprovalSelectAllControl({
  checked,
  count,
  label,
  onChange,
  visibleLabel,
}: {
  checked: boolean;
  count: number;
  label: string;
  onChange: (checked: boolean) => void;
  visibleLabel?: string;
}) {
  return (
    <label className="flex min-h-10 min-w-0 items-center gap-2 px-2">
      <input
        type="checkbox"
        checked={checked}
        disabled={count === 0}
        aria-label={label}
        className="size-4 rounded-sm border-border accent-signal"
        onChange={(event) => {
          onChange(event.currentTarget.checked);
        }}
      />
      {visibleLabel ? (
        <>
          <span aria-hidden="true" className="truncate text-xs font-medium text-fg">
            {visibleLabel}
          </span>
          <span aria-hidden="true" className="font-mono tabular-nums text-fg-dim">
            {count}
          </span>
        </>
      ) : null}
    </label>
  );
}

function ApprovalBundleRow({
  actionFailedItemIds,
  bundle,
  busyItemIds,
  pending,
  run,
  selectable,
  selectedIds,
  timezone,
  onPreview,
  onSelectedChange,
  onSelectedMany,
}: {
  actionFailedItemIds: Set<string>;
  bundle: SuggestionBundle;
  busyItemIds: Set<string>;
  pending: boolean;
  run: ApprovalAction;
  selectable: boolean;
  selectedIds: Set<string>;
  timezone: string;
  onPreview: (bundle: SuggestionBundle, item: SuggestionItem) => void;
  onSelectedChange: (itemId: string, checked: boolean) => void;
  onSelectedMany: (itemIds: string[], checked: boolean) => void;
}) {
  const region = useRegionalFormat();
  const inbox = useContext(InboxContext);
  const bundleActionableIds: string[] = [];
  for (const item of bundle.items) {
    if (isActionableSuggestionStatus(item.status)) bundleActionableIds.push(item.id);
  }
  const bundleAllSelected =
    bundleActionableIds.length > 0 && bundleActionableIds.every((id) => selectedIds.has(id));
  const items = (
    <>
      {bundle.items.map((item) => (
        <ApprovalItemRow
          actionFailed={actionFailedItemIds.has(item.id)}
          bundle={bundle}
          busy={busyItemIds.has(item.id)}
          item={item}
          key={item.id}
          pending={pending}
          run={run}
          selectable={selectable}
          selected={selectedIds.has(item.id)}
          timezone={timezone}
          onPreview={() => {
            onPreview(bundle, item);
          }}
          onSelectedChange={(checked) => {
            onSelectedChange(item.id, checked);
          }}
        />
      ))}
    </>
  );
  if (bundle.items.length === 1) {
    return <article className="approval-bundle border-b border-border py-2">{items}</article>;
  }
  const bundleTitle = displayText(bundle.title, region);
  return (
    <article
      className={
        inbox.enabled
          ? 'approval-bundle border-b border-border py-2'
          : 'approval-bundle my-5 rounded-sm border border-border p-3 sm:p-4'
      }
    >
      <CollectionGroup
        className="[&>[data-slot=collection-group-header]]:bg-transparent"
        count={bundle.items.length}
        countLabel={bundle.items.length === 1 ? 'change' : 'changes'}
        title={
          <span className="flex min-w-0 flex-col gap-1 py-2">
            <span className="min-w-0 whitespace-normal text-base font-semibold [overflow-wrap:anywhere]">
              {bundleTitle}
            </span>
            <span className="text-xs font-normal text-fg-dim">
              {approvalSourceLabel(bundle)} · {formatDisplayDateTime(bundle.createdAt, region)}
            </span>
          </span>
        }
        actions={
          selectable && bundleActionableIds.length > 0 ? (
            <ApprovalSelectAllControl
              checked={bundleAllSelected}
              count={bundleActionableIds.length}
              label={`Select all ${bundleTitle} proposals`}
              onChange={(checked) => {
                onSelectedMany(bundleActionableIds, checked);
              }}
            />
          ) : undefined
        }
      >
        {!inbox.enabled && (bundle.evidence.length > 0 || bundle.reason) ? (
          <div className="pb-3 pl-9 pr-3">
            <ApprovalEvidence bundle={bundle} />
          </div>
        ) : null}
        {items}
      </CollectionGroup>
    </article>
  );
}

function ApprovalItemRow({
  actionFailed,
  bundle,
  busy,
  item,
  pending,
  run,
  selectable,
  selected,
  timezone,
  onPreview,
  onSelectedChange,
}: {
  actionFailed: boolean;
  bundle: SuggestionBundle;
  busy: boolean;
  item: SuggestionItem;
  pending: boolean;
  run: ApprovalAction;
  selectable: boolean;
  selected: boolean;
  timezone: string;
  onPreview: () => void;
  onSelectedChange: (checked: boolean) => void;
}) {
  const region = useRegionalFormat();
  const inbox = useContext(InboxContext);
  const title = displayText(item.title, region);
  const source = approvalSourceLabel(bundle);
  const context =
    bundle.items.length === 1
      ? `${itemActionLabel(item)} · ${source} · ${formatDisplayDateTime(bundle.createdAt, region)}`
      : itemActionLabel(item);
  const relationship = relationshipEndpoints(item, bundle);
  const actionFailureReason = actionFailed ? localActionFailureReason(item) : null;
  if (inbox.enabled)
    return (
      <ApprovalInboxRow
        item={item}
        title={title}
        context={context}
        relationship={relationship}
        actionFailed={actionFailed}
        actionFailureReason={actionFailureReason}
        selectable={selectable}
        selected={selected}
        onPreview={onPreview}
        onSelectedChange={onSelectedChange}
      />
    );
  return (
    <div className="border-b border-border/60 last:border-b-0">
      <CollectionRow
        className={`min-h-16 border-b-0 items-start [&_[data-slot=collection-row-title]]:text-base [&_[data-slot=collection-row-title]]:leading-6 [&>[data-slot=collection-row-leading]]:pt-4 max-lg:grid-cols-[auto_minmax(0,1fr)] max-lg:[&>[data-slot=collection-row-actions]]:col-start-2 max-lg:[&>[data-slot=collection-row-actions]]:pb-2 max-lg:[&>[data-slot=collection-row-actions]]:pt-0 ${selected ? 'bg-surface-2 shadow-none' : ''}`}
        selected={selected}
        onActivate={onPreview}
        activateLabel={`Open ${title}`}
      >
        <CollectionRow.Leading>
          {selectable && isActionableSuggestionStatus(item.status) ? (
            <input
              type="checkbox"
              checked={selected}
              aria-label={`Select ${title}`}
              data-row-ignore=""
              className="size-4 accent-signal"
              onChange={(event) => {
                onSelectedChange(event.currentTarget.checked);
              }}
            />
          ) : (
            <span className="size-4" aria-hidden="true" />
          )}
        </CollectionRow.Leading>
        <CollectionRow.Title title={title}>
          {relationship ? (
            <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
              <span className="text-xs font-normal text-fg-muted">From</span>
              <span>{relationship.from}</span>
              <span className="text-xs font-normal text-fg-muted">To</span>
              <span>{relationship.to}</span>
            </div>
          ) : (
            title
          )}
        </CollectionRow.Title>
        <CollectionRow.Subtitle>
          <span className="mt-2 flex min-w-0 flex-wrap items-baseline gap-y-1 text-xs">
            <span className="first-letter:uppercase" title={context}>
              {context}
              {relationship ? ` · ${relationship.kind.replaceAll('_', ' ')}` : ''}
            </span>
            <ApprovalRowMetadata bundle={bundle} item={item} timezone={timezone} />
          </span>
        </CollectionRow.Subtitle>
        {item.status === 'failed' ? (
          <CollectionRow.Metadata>
            <span className="text-xs text-fg-muted">{approvalHistoryStatus(item)}</span>
          </CollectionRow.Metadata>
        ) : null}
        <CollectionRow.Actions>
          {isActionableSuggestionStatus(item.status) ? (
            <ApprovalItemActions
              acceptDisabled={item.evidenceStatus === 'stale'}
              busy={busy}
              item={item}
              pending={pending}
              run={run}
              onPreview={onPreview}
            />
          ) : (
            <span className="text-[11px] text-fg-dim">{approvalHistoryStatus(item)}</span>
          )}
        </CollectionRow.Actions>
      </CollectionRow>
      <ApprovalRowDetails
        actionFailureReason={actionFailureReason}
        actionFailed={actionFailed}
        item={item}
        bundle={bundle}
        timezone={timezone}
      />
    </div>
  );
}

function ApprovalRowDetails({
  actionFailureReason,
  actionFailed,
  item,
  bundle,
  timezone,
}: {
  actionFailureReason: string | null;
  actionFailed: boolean;
  item: SuggestionItem;
  bundle: SuggestionBundle;
  timezone: string;
}) {
  return (
    <>
      {' '}
      <ApprovalVersionsLine item={item} className="pb-2 pl-9 pr-3" />
      <ApprovalAttentionLine
        item={item}
        actionFailed={actionFailed}
        actionFailureReason={actionFailureReason}
        className="pb-2 pl-9 pr-3"
      />
      <ApprovalCalendarHint item={item} timezone={timezone} />
      <RejectionReason
        metadata={item.metadata}
        status={item.status}
        className="pb-2 pl-9 pr-3 text-xs text-fg-muted"
      />
      <ApprovalItemDependency item={item} bundle={bundle} />
      <ApprovalItemEvidence item={item} />
      {bundle.items.length === 1 && (bundle.evidence.length > 0 || bundle.reason) ? (
        <div className="pb-3 pl-9 pr-3">
          <ApprovalEvidence bundle={bundle} />
        </div>
      ) : null}
    </>
  );
}

function ApprovalVersionsLine({ item, className }: { item: SuggestionItem; className: string }) {
  const region = useRegionalFormat();
  const versions = useContext(VersionsContext).get(item.id);
  return versions ? (
    <span className={`block text-xs leading-5 text-fg ${className}`}>
      {versionsLabel(versions, region)}
    </span>
  ) : null;
}

function ApprovalAttentionLine({
  item,
  actionFailed,
  actionFailureReason,
  className,
}: {
  item: SuggestionItem;
  actionFailed: boolean;
  actionFailureReason: string | null;
  className: string;
}) {
  const attention = approvalAttention(item);
  const text = actionFailureReason ?? attention?.text ?? (actionFailed ? 'Needs you' : null);
  return text ? (
    <span
      className={`block text-xs leading-5 ${attention?.system ? 'text-danger' : 'text-fg-muted'} ${className}`}
    >
      {displayText(text)}
    </span>
  ) : null;
}

function ApprovalInboxRow({
  item,
  title,
  context,
  relationship,
  actionFailed,
  actionFailureReason,
  selectable,
  selected,
  onPreview,
  onSelectedChange,
}: {
  item: SuggestionItem;
  title: string;
  context: string;
  relationship: ReturnType<typeof relationshipEndpoints>;
  actionFailed: boolean;
  actionFailureReason: string | null;
  selectable: boolean;
  selected: boolean;
  onPreview: () => void;
  onSelectedChange: (checked: boolean) => void;
}) {
  const inbox = useContext(InboxContext);
  return (
    <div
      className={`flex items-start gap-3 border-b border-border/60 px-3 py-4 transition-colors last:border-0 ${inbox.activeId === item.id ? 'bg-signal-soft shadow-[inset_2px_0_0_var(--color-signal)]' : 'hover:bg-surface'}`}
    >
      {selectable && isActionableSuggestionStatus(item.status) ? (
        <input
          type="checkbox"
          className="mt-1 size-4 shrink-0 accent-signal"
          checked={selected}
          aria-label={`Select ${title}`}
          onChange={(event) => {
            onSelectedChange(event.currentTarget.checked);
          }}
        />
      ) : null}
      <button
        type="button"
        aria-label={`Preview ${title}`}
        aria-current={inbox.activeId === item.id ? 'true' : undefined}
        onClick={onPreview}
        className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal"
      >
        <span className="block text-sm font-medium leading-6">
          {relationship ? (
            <>
              Link {relationship.from} with {relationship.to}
            </>
          ) : (
            title
          )}
        </span>
        <span className="mt-1 block text-xs leading-5 text-fg-muted">{context}</span>
        {!isActionableSuggestionStatus(item.status) ? (
          <span className="mt-1 block text-xs capitalize text-fg-dim">
            {approvalHistoryStatus(item)}
          </span>
        ) : null}
        <ApprovalVersionsLine item={item} className="mt-1" />
        <ApprovalAttentionLine
          item={item}
          actionFailed={actionFailed}
          actionFailureReason={actionFailureReason}
          className="mt-1"
        />
        {item.evidenceStatus === 'stale' && isActionableSuggestionStatus(item.status) ? (
          <span className="mt-1 block text-xs text-danger">Source changed · inspect in review</span>
        ) : null}
      </button>
      <ArrowRight aria-hidden="true" className="mt-1 size-4 shrink-0 text-fg-dim" />
    </div>
  );
}

function ApprovalRowMetadata({
  bundle,
  item,
  timezone,
}: {
  bundle: SuggestionBundle;
  item: SuggestionItem;
  timezone: string;
}) {
  const { locale } = useRegionalFormat();
  if (relationshipEndpoints(item, bundle)) return null;
  const fields = formatPayloadFields(
    item.proposedPayload,
    { timezone, locale },
    item.title,
    item.operation,
  )
    .filter((field) => {
      if (field.key === 'description' || field.key === 'notes') return false;
      if (
        item.operation === 'create' &&
        ['name', 'title', 'canonicalName'].includes(field.key) &&
        item.proposedPayload[field.key] === item.title
      )
        return false;
      if (
        item.targetKind === 'calendar_event' &&
        (field.key === 'startAt' ||
          field.key === 'endAt' ||
          field.key === 'startDate' ||
          field.key === 'endDate' ||
          field.key === 'timezone' ||
          field.key === 'allDay')
      ) {
        return false;
      }
      return true;
    })
    .slice(0, 3);
  const category =
    item.targetKind === 'task'
      ? (payloadString(item.proposedPayload, 'taskCategory') as TaskCategory | null)
      : null;
  const projectName =
    payloadString(item.proposedPayload, 'parentName') ??
    payloadString(item.proposedPayload, 'projectName') ??
    payloadString(item.proposedPayload, 'createProjectName');
  return (
    <>
      {category ? (
        <span className="ml-2 border-l border-border pl-2 text-xs text-fg-dim">
          {taskCategoryLabel(category)}
        </span>
      ) : null}
      {projectName ? (
        <span className="ml-2 border-l border-border pl-2 text-xs text-fg-dim">{projectName}</span>
      ) : null}
      {fields.map((field) => (
        <span
          className="ml-2 border-l border-border pl-2 text-xs text-fg-dim"
          title={payloadFieldText(field)}
          key={field.key}
        >
          {payloadFieldText(field, true)}
        </span>
      ))}
    </>
  );
}

function ApprovalItemDependency({
  item,
  bundle,
}: {
  item: SuggestionItem;
  bundle: SuggestionBundle;
}) {
  const dependency = approvalDependencyText(item, bundle);
  return dependency ? <p className="pb-2 pl-9 pr-3 text-xs text-fg-muted">{dependency}</p> : null;
}

function CalendarResolutionLine({
  item,
  proposedRange,
  timezone,
}: {
  item: SuggestionItem;
  proposedRange: string | null;
  timezone: string;
}) {
  const { locale } = useRegionalFormat();
  const hint = item.calendarResolutionHint;
  if (hint?.kind === 'exact_duplicate_reuse') {
    return (
      <p>
        Matches existing event "{displayText(hint.event.title)}" at{' '}
        {calendarEventRange(hint.event, timezone, locale)}. Accept will reuse it instead of creating
        a duplicate.
      </p>
    );
  }
  if (hint?.kind === 'semantic_update_candidate') {
    return (
      <p>
        Looks related to "{displayText(hint.event.title)}" at{' '}
        {calendarEventRange(hint.event, timezone, locale)}. Accept will create a new event unless
        this proposal is revised to target that event.
        {proposedRange ? ` Proposed: ${proposedRange}.` : ''}
      </p>
    );
  }
  if (hint?.kind === 'ambiguous_match') {
    return (
      <p>
        Could match {hint.events.length} existing events; Accept will create a new event unless the
        proposal is revised.
        {proposedRange ? ` Proposed: ${proposedRange}.` : ''}
      </p>
    );
  }
  if (hint?.kind === 'target_event') {
    return (
      <p>
        Target: "{displayText(hint.event.title)}" at{' '}
        {calendarEventRange(hint.event, timezone, locale)}.
        {proposedRange ? ` Proposed: ${proposedRange}.` : ''}
      </p>
    );
  }
  if (hint?.kind === 'missing_target') {
    return <p>The target event is no longer available.</p>;
  }
  if (proposedRange?.startsWith('Starts ') || proposedRange?.startsWith('Ends ')) {
    return <p>{proposedRange}.</p>;
  }
  if (proposedRange) return <p>Scheduled for {proposedRange}.</p>;
  return null;
}

function ApprovalCalendarHint({ item, timezone }: { item: SuggestionItem; timezone: string }) {
  const { locale } = useRegionalFormat();
  if (item.targetKind !== 'calendar_event') return null;
  const proposedRange = proposedCalendarRange(item, timezone, locale);
  return (
    <div className="pb-2 pl-9 pr-3 text-xs text-fg-dim">
      <CalendarResolutionLine item={item} proposedRange={proposedRange} timezone={timezone} />
    </div>
  );
}

function ApprovalItemActions({
  acceptDisabled,
  busy,
  item,
  pending,
  run,
  onPreview,
}: {
  acceptDisabled: boolean;
  busy: boolean;
  item: SuggestionItem;
  pending: boolean;
  run: ApprovalAction;
  onPreview: () => void;
}) {
  const title = displayText(item.title);
  const versions = useContext(VersionsContext);
  return (
    <ItemActionGroup label={`Decision actions for ${title}`} className="w-auto flex-wrap gap-1">
      <ItemIconButton
        label={`Preview ${title}`}
        className="w-auto gap-1.5 px-2 sm:w-auto"
        disabled={busy}
        onClick={onPreview}
      >
        <span>Review</span>
        <ArrowRight />
      </ItemIconButton>
      {item.targetKind === 'object_merge' ? (
        <ItemIconButton asChild label={`Review merge for ${title}`} disabled={pending}>
          <Link href={objectMergeHref(item)}>
            <GitMerge />
          </Link>
        </ItemIconButton>
      ) : (
        <>
          <ItemIconButton
            label={`Accept ${title}`}
            className="w-auto gap-1.5 rounded-sm border border-border-strong px-3 text-fg hover:bg-signal-soft sm:w-auto"
            disabled={busy || acceptDisabled}
            onClick={() => {
              run(
                () => acceptSuggestionItemAction({ itemId: item.id }),
                decidedItemIds(item, versions),
                decisionMessages('accept', 1, item.title, item.id),
              );
            }}
          >
            <Check />
            <span>Accept</span>
          </ItemIconButton>
        </>
      )}
    </ItemActionGroup>
  );
}

function ApprovalItemEvidence({ item }: { item: SuggestionItem }) {
  const region = useRegionalFormat();
  if (item.evidenceStatus === 'stale' && isActionableSuggestionStatus(item.status)) {
    return (
      <div className="pb-2 pl-9 pr-3">
        <StaleEvidence itemId={item.id} />
      </div>
    );
  }
  if (!item.evidence || item.evidence.length === 0) return null;
  const evidenceBySurface = new Map<string, NonNullable<SuggestionItem['evidence']>[number][]>();
  for (const evidence of item.evidence) {
    const surface = evidence.metadata?.evidence_surface;
    const label = evidence.agent
      ? agentLabel(evidence.agent)
      : typeof surface === 'string' && surface.trim()
        ? surface.trim()
        : evidenceSourceLabel(evidence.source);
    evidenceBySurface.set(label, [...(evidenceBySurface.get(label) ?? []), evidence]);
  }
  return (
    <details className="pb-3 pl-9 pr-3 text-xs">
      <summary className="w-fit max-w-full cursor-pointer text-fg-muted hover:text-fg">
        Why · {evidenceBySurface.size} {evidenceBySurface.size === 1 ? 'source' : 'sources'}
      </summary>
      <div className="mt-2 grid gap-2">
        {[...evidenceBySurface.entries()].map(([surface, evidence]) => (
          <section key={surface} aria-label={`${surface} evidence`}>
            <p className="text-fg-muted">
              {surface} · {evidence.length} {evidence.length === 1 ? 'citation' : 'citations'}
            </p>
            <div className="grid gap-1 sm:grid-cols-2">
              {evidence.map((ev) => (
                <EvidenceLink
                  key={ev.rawEventId}
                  eventId={ev.rawEventId}
                  previewText={ev.quote}
                  source={ev.agent ? agentSurfaceLabel(ev.agent) : ev.source}
                  occurredAt={ev.occurredAt}
                  className="group grid min-w-0 gap-1 py-1 text-fg-dim transition-colors hover:text-fg"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <ExternalLink className="size-3 shrink-0" />
                    Evidence from {evidenceSourceContextLabel(ev)}
                  </span>
                  <span className="line-clamp-2 text-fg-muted group-hover:text-fg">
                    {ev.quote
                      ? displayText(ev.quote, region)
                      : 'Open the source event on the timeline.'}
                  </span>
                </EvidenceLink>
              ))}
            </div>
          </section>
        ))}
      </div>
    </details>
  );
}

function ApprovalEvidence({ bundle }: { bundle: SuggestionBundle }) {
  const region = useRegionalFormat();
  if (bundle.evidence.length === 0 && !bundle.reason) return null;
  return (
    <details className="pb-2 text-xs">
      <summary className="w-fit max-w-full cursor-pointer text-fg-muted hover:text-fg">
        Why this was suggested
        {bundle.evidence.length > 0
          ? ` · ${bundle.evidence.length} ${bundle.evidence.length === 1 ? 'source' : 'sources'}`
          : ''}
      </summary>
      {bundle.reason ? (
        <p className="max-w-3xl py-2 text-xs leading-5 text-fg-muted">
          {displayText(bundle.reason, region)}
        </p>
      ) : null}
      {bundle.evidence.map((ev) => (
        <EvidenceLink
          key={ev.rawEventId}
          eventId={ev.rawEventId}
          previewText={ev.quote}
          source={ev.agent ? agentSurfaceLabel(ev.agent) : ev.source}
          occurredAt={ev.occurredAt}
          className="group grid gap-1 py-1 text-xs text-fg-dim transition-colors hover:text-fg"
        >
          <span className="inline-flex items-center gap-1.5 text-xs">
            <ExternalLink className="size-3" />
            Evidence from {evidenceSourceContextLabel(ev)}
          </span>
          <span className="line-clamp-2 text-fg-muted group-hover:text-fg">
            {ev.quote ? displayText(ev.quote, region) : 'Open the source event on the timeline.'}
          </span>
        </EvidenceLink>
      ))}
    </details>
  );
}
