import type { agentSuggestionItems, agentSuggestions } from '@timeline/db';
import type { z } from 'zod';

import { recordFromUnknown } from '#src/objects/row.js';
import { normalizeCalendarPayload, oneDayAfter } from '#src/suggestions/calendar-resolution.js';
import { stableStringify } from '#src/suggestions/dedupe-key.js';
import { identitiesConflict } from '#src/suggestions/identity-resolution.js';
import { boardItemUpdatePayload, boardMembershipPayload } from '#src/suggestions/kinds/board.js';
import type { ProposalTargetKind } from '#src/suggestions/kinds/index.js';
import {
  identityFacetPayload,
  objectNotePayload,
  objectRelationshipPayload,
} from '#src/suggestions/kinds/memory.js';
import { objectMergePayload } from '#src/suggestions/kinds/object.js';
import {
  normalizeLifecyclePayload,
  objectTypeFromValue,
} from '#src/suggestions/lifecycle-payload.js';
import type { SuggestionItemInput } from '#src/suggestions/types.js';
import { localDateFromInstant } from '#src/time/index.js';

export function itemPayloadKeys(item: typeof agentSuggestionItems.$inferSelect): Set<string> {
  return new Set(Object.keys(normalizeLifecyclePayload(item)));
}

function payloadKeysOverlap(
  left: typeof agentSuggestionItems.$inferSelect,
  right: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const leftKeys = itemPayloadKeys(left);
  const rightKeys = itemPayloadKeys(right);
  if (leftKeys.size === 0 || rightKeys.size === 0) return true;
  for (const key of leftKeys) {
    if (rightKeys.has(key)) return true;
  }
  return false;
}

function itemArtifactIds(item: typeof agentSuggestionItems.$inferSelect): Set<string> {
  if (item.targetKind === 'object_note' && item.operation === 'create') {
    return new Set([item.resultId].filter((id): id is string => Boolean(id)));
  }
  return new Set([item.targetId, item.resultId].filter((id): id is string => Boolean(id)));
}

function artifactExternalKey(item: typeof agentSuggestionItems.$inferSelect): string | null {
  const record = normalizeLifecyclePayload(item);
  const metadata =
    record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
      ? (record.metadata as Record<string, unknown>)
      : {};
  const provider =
    typeof metadata.integration_provider === 'string'
      ? metadata.integration_provider
      : typeof record.provider === 'string'
        ? record.provider
        : null;
  const externalObjectId =
    typeof metadata.integration_external_id === 'string'
      ? metadata.integration_external_id
      : typeof record.externalObjectId === 'string'
        ? record.externalObjectId
        : null;
  if (provider && externalObjectId)
    return `${item.targetKind}:integration:${provider}:${externalObjectId}`;

  const externalCalendarId =
    typeof record.externalCalendarId === 'string' ? record.externalCalendarId : null;
  const externalEventId =
    typeof record.externalEventId === 'string' ? record.externalEventId : null;
  if (externalCalendarId && externalEventId) {
    return `${item.targetKind}:calendar:${externalCalendarId}:${externalEventId}`;
  }
  return null;
}

const APPROVAL_TOKEN_STOPWORDS = new Set([
  'about',
  'after',
  'again',
  'all',
  'ask',
  'call',
  'create',
  'decision',
  'decide',
  'decided',
  'decides',
  'from',
  'have',
  'into',
  'make',
  'model',
  'models',
  'next',
  'please',
  'proposal',
  'propose',
  'proposed',
  'relatively',
  'small',
  'smaller',
  'smallest',
  'support',
  'supports',
  'task',
  'that',
  'their',
  'this',
  'use',
  'using',
  'with',
  'would',
  'kysy',
  'luo',
  'soita',
  'tehtava',
  'viel',
]);
const APPROVAL_NEGATION_TOKENS = new Set(['no', 'not', 'never', 'without', 'cannot', 'cant']);
const CREATE_CONFLICT_KEYS = [
  'stage',
  'priority',
  'dueAt',
  'plannedDate',
  'assigneeUserId',
  'assigneeName',
  'ownerUserId',
  'ownerName',
  'startAt',
  'endAt',
  'startDate',
  'endDate',
  'parentObjectId',
] as const;

function normalizedApprovalText(value: unknown): string {
  return typeof value === 'string'
    ? value
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
    : '';
}

function normalizedApprovalToken(value: string): string {
  let token = value;
  for (const suffix of ['ing', 'ers', 'ies', 'er', 'est', 'ed', 'es', 's']) {
    if (token.endsWith(suffix) && token.length > suffix.length + 3) {
      token =
        suffix === 'ies' ? `${token.slice(0, -suffix.length)}y` : token.slice(0, -suffix.length);
      if (suffix === 'ing' && token.length >= 4 && token.at(-1) === token.at(-2)) {
        token = token.slice(0, -1);
      }
      break;
    }
  }
  return token;
}

function approvalSubjectTokensFromText(value: string): Set<string> {
  return new Set(
    normalizedApprovalText(value)
      .split(/\s+/)
      .map(normalizedApprovalToken)
      .filter((token) => token.length >= 3 && !APPROVAL_TOKEN_STOPWORDS.has(token)),
  );
}

function approvalSubjectSimilarity(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  const shared = [...left].filter((token) => right.has(token)).length;
  return shared / Math.min(left.size, right.size);
}

function hasApprovalNegation(value: string): boolean {
  const text = normalizedApprovalText(value);
  if (/\bdo\s+not\b/.test(text)) return true;
  return text.split(/\s+/).some((token) => APPROVAL_NEGATION_TOKENS.has(token));
}

function approvalSubjectsMatch(left: string, right: string): boolean {
  const leftText = normalizedApprovalText(left);
  const rightText = normalizedApprovalText(right);
  if (!leftText || !rightText) return false;
  if (hasApprovalNegation(leftText) !== hasApprovalNegation(rightText)) return false;
  if (leftText === rightText) return true;
  if (leftText.replace(/\s+/g, '') === rightText.replace(/\s+/g, '')) return true;

  const leftTokens = approvalSubjectTokensFromText(leftText);
  const rightTokens = approvalSubjectTokensFromText(rightText);
  const shared = [...leftTokens].filter((token) => rightTokens.has(token));
  if (shared.length >= 3 && approvalSubjectSimilarity(leftTokens, rightTokens) >= 0.6) {
    return true;
  }
  return shared.length >= 2 && approvalSubjectSimilarity(leftTokens, rightTokens) >= 0.8;
}

export function normalizedLocalRef(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : null;
}

function distinctiveApprovalTokens(item: typeof agentSuggestionItems.$inferSelect): string[] {
  return [
    ...new Set(
      normalizedPrimaryApprovalName(item)
        .split(/\s+/)
        .filter((token) => token.length >= 8 && !APPROVAL_TOKEN_STOPWORDS.has(token)),
    ),
  ];
}

function sameLongTokenFamily(left: string, right: string): boolean {
  const leftVariants = tokenFamilyVariants(left);
  const rightVariants = tokenFamilyVariants(right);
  return leftVariants.some((leftVariant) =>
    rightVariants.some((rightVariant) => {
      if (leftVariant === rightVariant) return true;
      const shortest = Math.min(leftVariant.length, rightVariant.length);
      return shortest >= 10 && leftVariant.slice(0, shortest) === rightVariant.slice(0, shortest);
    }),
  );
}

function tokenFamilyVariants(token: string): string[] {
  const variants = new Set([token]);
  for (const suffix of ['kselle', 'kselta', 'ksessa', 'ksesta', 'ksella']) {
    if (token.endsWith(suffix) && token.length > suffix.length + 6) {
      variants.add(`${token.slice(0, -suffix.length)}s`);
    }
  }
  return [...variants];
}

function sharesDistinctiveApprovalSubject(
  left: typeof agentSuggestionItems.$inferSelect,
  right: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const rightTokens = distinctiveApprovalTokens(right);
  return distinctiveApprovalTokens(left).some((leftToken) =>
    rightTokens.some((rightToken) => sameLongTokenFamily(leftToken, rightToken)),
  );
}

function normalizedPrimaryApprovalName(item: typeof agentSuggestionItems.$inferSelect): string {
  const payload = normalizeLifecyclePayload(item);
  return (
    normalizedApprovalText(payload.canonicalName) ||
    normalizedApprovalText(payload.title) ||
    normalizedApprovalText(item.title)
  );
}

export function stringPayloadValue(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function normalizedObjectCreateType(item: typeof agentSuggestionItems.$inferSelect): string {
  if (item.targetKind === 'task') return 'task';
  const payload = normalizeLifecyclePayload(item);
  return objectTypeFromValue(payload.type) ?? 'other';
}

function aliasesForPendingItem(item: typeof agentSuggestionItems.$inferSelect): string[] {
  const payload = normalizeLifecyclePayload(item);
  return Array.isArray(payload.aliases)
    ? payload.aliases.filter((alias): alias is string => typeof alias === 'string')
    : [];
}

function createSubjectCandidates(item: typeof agentSuggestionItems.$inferSelect): string[] {
  const payload = normalizeLifecyclePayload(item);
  const canonicalName = stringPayloadValue(payload, 'canonicalName');
  // Approval headings describe actions (e.g. "Create company"), not object identity.
  // Once a canonical name exists, only that name and explicit aliases can match.
  if (canonicalName) return [canonicalName, ...aliasesForPendingItem(item)];
  return [
    normalizedPrimaryApprovalName(item),
    item.title,
    stringPayloadValue(payload, 'name') ?? '',
    stringPayloadValue(payload, 'title') ?? '',
    ...aliasesForPendingItem(item),
  ].filter((value) => value.trim().length > 0);
}

function normalizedExactApprovalName(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function sameExactCreateIdentity(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const left = createSubjectCandidates(olderItem).map(normalizedExactApprovalName);
  const right = new Set(createSubjectCandidates(newerItem).map(normalizedExactApprovalName));
  return left.some((name) => name.length > 0 && right.has(name));
}

function sameCreateSubject(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  if (sameExactCreateIdentity(olderItem, newerItem)) return true;
  const olderCandidates = createSubjectCandidates(olderItem);
  const newerCandidates = createSubjectCandidates(newerItem);
  return olderCandidates.some((older) =>
    newerCandidates.some((newer) => approvalSubjectsMatch(older, newer)),
  );
}

function normalizedCreateConflictValue(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return normalizedApprovalText(String(value));
  }
  return normalizedApprovalText(stableStringify(value));
}

function pendingCreateIdentitiesConflict(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const identity = (item: typeof agentSuggestionItems.$inferSelect) => {
    const payload = normalizeLifecyclePayload(item);
    return {
      id: item.id,
      type: normalizedObjectCreateType(item),
      canonicalName: typeof payload.canonicalName === 'string' ? payload.canonicalName : item.title,
      metadata: payload.metadata,
    };
  };
  return identitiesConflict(identity(olderItem), identity(newerItem));
}

function pendingCreatePayloadsCompatible(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  if (pendingCreateIdentitiesConflict(olderItem, newerItem)) return false;
  const olderPayload = normalizeLifecyclePayload(olderItem);
  const newerPayload = normalizeLifecyclePayload(newerItem);
  return CREATE_CONFLICT_KEYS.every((key) => {
    const olderValue = normalizedCreateConflictValue(olderPayload[key]);
    const newerValue = normalizedCreateConflictValue(newerPayload[key]);
    return !olderValue || !newerValue || olderValue === newerValue;
  });
}

function samePendingCreateApprovalSubject(args: {
  olderItem: typeof agentSuggestionItems.$inferSelect;
  olderSuggestion: typeof agentSuggestions.$inferSelect;
  newerItem: typeof agentSuggestionItems.$inferSelect;
  newerSuggestion: typeof agentSuggestions.$inferSelect;
}): boolean {
  const { olderItem, olderSuggestion, newerItem, newerSuggestion } = args;
  if (olderItem.operation !== 'create' || newerItem.operation !== 'create') return false;
  // Relationship identity is its endpoints, never similar display titles.
  if (
    olderItem.targetKind === 'object_relationship' ||
    newerItem.targetKind === 'object_relationship'
  )
    return false;
  if (olderItem.targetId || newerItem.targetId) return false;
  if (!sameConversationReview(olderSuggestion, newerSuggestion)) return false;

  const olderName = normalizedPrimaryApprovalName(olderItem);
  const newerName = normalizedPrimaryApprovalName(newerItem);
  if (olderName && olderName === newerName) return true;

  return (
    olderSuggestion.id === newerSuggestion.id &&
    sharesDistinctiveApprovalSubject(olderItem, newerItem)
  );
}

function endpointTextFromPayload(
  payload: Record<string, unknown>,
  side: 'from' | 'to',
): string | null {
  const id = stringPayloadValue(payload, `${side}EntityId`);
  if (id) return `id:${id}`;
  if (stringPayloadValue(payload, `${side}Ref`)) return null;
  const name = stringPayloadValue(payload, `${side}Name`);
  return name ? `name:${normalizedApprovalText(name)}` : '';
}

function relationshipSemanticKey(item: typeof agentSuggestionItems.$inferSelect): string | null {
  const parsed = objectRelationshipPayload.safeParse(item.proposedPayload);
  if (!parsed.success) return null;
  const payload = parsed.data;
  let from = endpointTextFromPayload(payload, 'from');
  let to = endpointTextFromPayload(payload, 'to');
  let kind = payload.kind;
  if (!from || !to) return null;
  if (kind === 'child') {
    [from, to] = [to, from];
    kind = 'parent';
  } else if (kind === 'blocked_by') {
    [from, to] = [to, from];
    kind = 'blocks';
  } else if (kind === 'related' || kind === 'duplicate_of') {
    const sorted = [from, to].sort();
    from = sorted[0] ?? from;
    to = sorted[1] ?? to;
  }
  return `${from}|${to}|${kind}`;
}

function calendarExternalKey(payload: Record<string, unknown>): string | null {
  const externalCalendarId = stringPayloadValue(payload, 'externalCalendarId');
  const externalEventId = stringPayloadValue(payload, 'externalEventId');
  if (externalCalendarId && externalEventId) return `${externalCalendarId}:${externalEventId}`;
  const metadata = recordFromUnknown(payload.metadata);
  const provider = stringPayloadValue(metadata, 'integration_provider');
  const externalObjectId = stringPayloadValue(metadata, 'integration_external_id');
  return provider && externalObjectId ? `${provider}:${externalObjectId}` : null;
}

export function pendingCalendarCreatePayload(
  item: typeof agentSuggestionItems.$inferSelect,
): Record<string, unknown> | null {
  if (item.targetKind !== 'calendar_event' || item.operation !== 'create') return null;
  try {
    return normalizeCalendarPayload(item, {
      fallbackTitle: true,
      defaultTimezone: 'UTC',
      inferAllDayFromDateOnly: true,
      materializeDefaultTimezone: true,
    });
  } catch {
    return recordFromUnknown(item.proposedPayload);
  }
}

export type CalendarDedupeCandidate =
  | { kind: 'duplicate'; reason: string }
  | { kind: 'refinement'; reason: string }
  | { kind: 'needs_ai'; reason: string }
  | { kind: 'distinct'; reason: string };

function calendarLocalDay(payload: Record<string, unknown>): string | null {
  const startDate = stringPayloadValue(payload, 'startDate');
  if (startDate) return startDate;
  const startAt = stringPayloadValue(payload, 'startAt');
  if (!startAt) return null;
  const timezone = stringPayloadValue(payload, 'timezone') ?? 'UTC';
  return localDateFromInstant(startAt, timezone);
}

function calendarEndLocalDay(payload: Record<string, unknown>): string | null {
  const endDate = stringPayloadValue(payload, 'endDate');
  if (endDate) return endDate;
  const endAt = stringPayloadValue(payload, 'endAt');
  if (!endAt) return null;
  const timezone = stringPayloadValue(payload, 'timezone') ?? 'UTC';
  return localDateFromInstant(endAt, timezone);
}

function calendarIsDateOnly(payload: Record<string, unknown>): boolean {
  return payload.allDay === true || Boolean(stringPayloadValue(payload, 'startDate'));
}

export function pendingCalendarDedupeCandidate(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): CalendarDedupeCandidate {
  const olderPayload = pendingCalendarCreatePayload(olderItem);
  const newerPayload = pendingCalendarCreatePayload(newerItem);
  if (!olderPayload || !newerPayload) return { kind: 'distinct', reason: 'not-calendar-create' };
  const olderExternal = calendarExternalKey(olderPayload);
  if (olderExternal && olderExternal === calendarExternalKey(newerPayload)) {
    return { kind: 'duplicate', reason: 'same-external-calendar-key' };
  }

  const olderStart = stringPayloadValue(olderPayload, 'startAt');
  const newerStart = stringPayloadValue(newerPayload, 'startAt');
  const olderEnd = stringPayloadValue(olderPayload, 'endAt');
  const newerEnd = stringPayloadValue(newerPayload, 'endAt');
  const sameTime = Boolean(
    olderStart && newerStart && olderStart === newerStart && olderEnd === newerEnd,
  );
  const olderTitle = stringPayloadValue(olderPayload, 'title') ?? olderItem.title;
  const newerTitle = stringPayloadValue(newerPayload, 'title') ?? newerItem.title;
  if (!approvalSubjectsMatch(olderTitle, newerTitle)) {
    return { kind: 'distinct', reason: 'different-title-subject' };
  }
  if (sameTime) return { kind: 'duplicate', reason: 'same-time-and-title-subject' };

  const olderDay = calendarLocalDay(olderPayload);
  const newerDay = calendarLocalDay(newerPayload);
  if (!olderDay || olderDay !== newerDay) {
    return { kind: 'distinct', reason: 'different-calendar-day' };
  }

  const olderDateOnly = calendarIsDateOnly(olderPayload);
  const newerDateOnly = calendarIsDateOnly(newerPayload);
  const olderEndDay = calendarEndLocalDay(olderPayload);
  const newerEndDay = calendarEndLocalDay(newerPayload);
  if (olderDateOnly && !newerDateOnly) {
    if (!olderEndDay || olderEndDay !== oneDayAfter(olderDay)) {
      return { kind: 'distinct', reason: 'multi-day-date-only-proposal-is-not-timed-refinement' };
    }
    return { kind: 'refinement', reason: 'date-only-proposal-refined-with-time' };
  }
  if (!olderDateOnly && newerDateOnly) {
    return { kind: 'distinct', reason: 'newer-date-only-proposal-does-not-refine-timed-event' };
  }

  if (!olderDateOnly && !newerDateOnly) {
    return { kind: 'needs_ai', reason: 'same-day-similar-title-different-time' };
  }

  return olderEndDay && olderEndDay === newerEndDay
    ? { kind: 'duplicate', reason: 'same-day-date-only-title-subject' }
    : { kind: 'distinct', reason: 'different-date-only-calendar-range' };
}

function samePendingCalendarCreate(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const candidate = pendingCalendarDedupeCandidate(olderItem, newerItem);
  return candidate.kind === 'duplicate' || candidate.kind === 'refinement';
}

function samePendingObjectNote(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const older = objectNotePayload.safeParse(olderItem.proposedPayload);
  const newer = objectNotePayload.safeParse(newerItem.proposedPayload);
  if (!older.success || !newer.success) return false;
  if (older.data.noteId && older.data.noteId === newer.data.noteId) return true;
  const olderEntity = noteEntitySemanticKey(older.data);
  const newerEntity = noteEntitySemanticKey(newer.data);
  return (
    olderEntity.length > 0 &&
    olderEntity === newerEntity &&
    approvalSubjectsMatch(older.data.body, newer.data.body)
  );
}

function noteEntitySemanticKey(payload: z.infer<typeof objectNotePayload>): string {
  if (payload.entityId) return `id:${payload.entityId}`;
  const name = normalizedApprovalText(payload.entityName);
  if (!name) return '';
  const type = normalizedApprovalText(payload.entityType);
  return `${type ? `type:${type}|` : ''}name:${name}`;
}

type PendingItemComparator = (
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
) => boolean;

function samePendingObjectCreate(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  return (
    olderItem.operation === 'create' &&
    normalizedObjectCreateType(olderItem) === normalizedObjectCreateType(newerItem) &&
    pendingCreatePayloadsCompatible(olderItem, newerItem) &&
    sameCreateSubject(olderItem, newerItem)
  );
}

function samePendingRelationship(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const olderKey = relationshipSemanticKey(olderItem);
  return Boolean(olderKey && olderKey === relationshipSemanticKey(newerItem));
}

function samePendingIdentityFacet(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const older = identityFacetPayload.safeParse(olderItem.proposedPayload);
  const newer = identityFacetPayload.safeParse(newerItem.proposedPayload);
  if (!older.success || !newer.success) return false;
  return (
    older.data.entityId === newer.data.entityId &&
    older.data.entityRef === newer.data.entityRef &&
    older.data.kind === newer.data.kind &&
    normalizedApprovalText(older.data.normalizedValue ?? older.data.value) ===
      normalizedApprovalText(newer.data.normalizedValue ?? newer.data.value)
  );
}

function samePendingBoardMembership(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const older = boardMembershipPayload.safeParse(olderItem.proposedPayload);
  const newer = boardMembershipPayload.safeParse(newerItem.proposedPayload);
  return (
    older.success &&
    newer.success &&
    older.data.boardId === newer.data.boardId &&
    older.data.entityId === newer.data.entityId
  );
}

function samePendingBoardItemUpdate(
  olderItem: typeof agentSuggestionItems.$inferSelect,
  newerItem: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const older = boardItemUpdatePayload.safeParse(olderItem.proposedPayload);
  const newer = boardItemUpdatePayload.safeParse(newerItem.proposedPayload);
  return (
    older.success &&
    newer.success &&
    older.data.boardItemId === newer.data.boardItemId &&
    older.data.field === newer.data.field
  );
}

const SAME_PENDING_BY_KIND = {
  task: samePendingObjectCreate,
  object: samePendingObjectCreate,
  calendar_event: samePendingCalendarCreate,
  object_note: samePendingObjectNote,
  board_membership: samePendingBoardMembership,
  board_item_update: samePendingBoardItemUpdate,
  object_relationship: samePendingRelationship,
  identity_facet: samePendingIdentityFacet,
  object_merge: () => false,
} satisfies Record<ProposalTargetKind, PendingItemComparator>;

function isObjectOrTaskItem(item: typeof agentSuggestionItems.$inferSelect): boolean {
  return item.targetKind === 'object' || item.targetKind === 'task';
}

function sameSemanticPendingItem(args: {
  olderItem: typeof agentSuggestionItems.$inferSelect;
  newerItem: typeof agentSuggestionItems.$inferSelect;
}): boolean {
  const { olderItem, newerItem } = args;
  if (
    olderItem.operation !== newerItem.operation &&
    !(olderItem.targetKind === 'board_membership' && newerItem.targetKind === 'board_membership')
  )
    return false;
  if (
    olderItem.targetKind !== newerItem.targetKind &&
    !(isObjectOrTaskItem(olderItem) && isObjectOrTaskItem(newerItem))
  )
    return false;
  return SAME_PENDING_BY_KIND[olderItem.targetKind](olderItem, newerItem);
}

export function sameAudience(
  left: typeof agentSuggestions.$inferSelect,
  right: typeof agentSuggestions.$inferSelect,
): boolean {
  const normalizeVisibilityUserIds = (ids: string[] | null) => [...(ids ?? [])].sort();
  return (
    left.visibility === right.visibility &&
    left.visibilityOwnerUserId === right.visibilityOwnerUserId &&
    stableStringify(normalizeVisibilityUserIds(left.visibilityUserIds)) ===
      stableStringify(normalizeVisibilityUserIds(right.visibilityUserIds))
  );
}

function sameConversationReview(
  left: typeof agentSuggestions.$inferSelect,
  right: typeof agentSuggestions.$inferSelect,
): boolean {
  const leftMetadata =
    left.metadata && typeof left.metadata === 'object'
      ? (left.metadata as Record<string, unknown>)
      : {};
  const rightMetadata =
    right.metadata && typeof right.metadata === 'object'
      ? (right.metadata as Record<string, unknown>)
      : {};
  return (
    typeof leftMetadata.conversation_review_id === 'string' &&
    leftMetadata.conversation_review_id === rightMetadata.conversation_review_id
  );
}

/** Similar task text is recall, not identity, when both names add distinct terms. */
function compatibleTaskNames(
  left: typeof agentSuggestionItems.$inferSelect,
  right: typeof agentSuggestionItems.$inferSelect,
): boolean {
  const leftName = normalizedPrimaryApprovalName(left);
  const rightName = normalizedPrimaryApprovalName(right);
  if (leftName && leftName === rightName) return true;
  const a = [...approvalSubjectTokensFromText(leftName)];
  const b = [...approvalSubjectTokensFromText(rightName)];
  const matches = (x: string, y: string) => x === y || sameLongTokenFamily(x, y);
  return (
    a.length > 0 &&
    b.length > 0 &&
    (a.every((x) => b.some((y) => matches(x, y))) || b.every((y) => a.some((x) => matches(x, y))))
  );
}

export function shouldSupersedePendingItem(args: {
  olderItem: typeof agentSuggestionItems.$inferSelect;
  olderSuggestion: typeof agentSuggestions.$inferSelect;
  newerItem: typeof agentSuggestionItems.$inferSelect;
  newerSuggestion: typeof agentSuggestions.$inferSelect;
}): boolean {
  const { olderItem, olderSuggestion, newerItem, newerSuggestion } = args;
  if (!sameAudience(olderSuggestion, newerSuggestion)) return false;
  if (olderItem.id === newerItem.id) return false;
  const isObjectTaskCreatePair =
    (olderItem.targetKind === 'object' || olderItem.targetKind === 'task') &&
    (newerItem.targetKind === 'object' || newerItem.targetKind === 'task') &&
    olderItem.operation === 'create' &&
    newerItem.operation === 'create';
  if (olderItem.targetKind !== newerItem.targetKind && !isObjectTaskCreatePair) return false;
  if (isObjectTaskCreatePair && pendingCreateIdentitiesConflict(olderItem, newerItem)) return false;

  if (olderItem.targetKind === 'board_membership' && newerItem.targetKind === 'board_membership')
    return sameSemanticPendingItem(args);

  if (olderItem.targetKind === 'identity_facet' && newerItem.targetKind === 'identity_facet') {
    return sameSemanticPendingItem(args);
  }

  if (olderItem.targetKind === 'object_merge' && newerItem.targetKind === 'object_merge') {
    const olderPayload = objectMergePayload.safeParse(olderItem.proposedPayload);
    const newerPayload = objectMergePayload.safeParse(newerItem.proposedPayload);
    if (!olderPayload.success || !newerPayload.success) return false;
    return (
      stableStringify([...olderPayload.data.objectIds].sort()) ===
      stableStringify([...newerPayload.data.objectIds].sort())
    );
  }

  const olderExternalKey = artifactExternalKey(olderItem);
  if (olderExternalKey && olderExternalKey === artifactExternalKey(newerItem)) return true;

  if (
    isObjectTaskCreatePair &&
    normalizedObjectCreateType(olderItem) === 'task' &&
    normalizedObjectCreateType(newerItem) === 'task' &&
    !compatibleTaskNames(olderItem, newerItem) &&
    olderItem.dedupeKey !== newerItem.dedupeKey &&
    !sameExactCreateIdentity(olderItem, newerItem)
  )
    return false;

  const newerArtifactIds = itemArtifactIds(newerItem);
  const sameArtifact = [...itemArtifactIds(olderItem)].some((id) => newerArtifactIds.has(id));
  if (sameArtifact) {
    if (
      olderItem.operation === 'archive_or_cancel' ||
      newerItem.operation === 'archive_or_cancel'
    ) {
      return true;
    }
    if (olderItem.operation === 'create' || newerItem.operation === 'create') {
      return payloadKeysOverlap(olderItem, newerItem);
    }
    return olderItem.operation === newerItem.operation && payloadKeysOverlap(olderItem, newerItem);
  }

  if (
    !olderItem.targetId &&
    !newerItem.targetId &&
    olderItem.operation === 'create' &&
    newerItem.operation === 'create'
  ) {
    return (
      olderItem.dedupeKey === newerItem.dedupeKey ||
      (olderSuggestion.id === newerSuggestion.id && samePendingCreateApprovalSubject(args)) ||
      sameSemanticPendingItem(args) ||
      (normalizedObjectCreateType(olderItem) === normalizedObjectCreateType(newerItem) &&
        pendingCreatePayloadsCompatible(olderItem, newerItem) &&
        samePendingCreateApprovalSubject(args))
    );
  }

  return (
    !olderItem.targetId &&
    !newerItem.targetId &&
    olderItem.operation === newerItem.operation &&
    (olderItem.dedupeKey === newerItem.dedupeKey ||
      samePendingCreateApprovalSubject(args) ||
      sameSemanticPendingItem(args)) &&
    (sameConversationReview(olderSuggestion, newerSuggestion) || sameSemanticPendingItem(args))
  );
}

/**
 * Whether a later revision of a conversation bundle restates an earlier pending item,
 * even with new values. The bundle is keyed by its title and a review does not repeat
 * pending work, so anything it does not restate stays pending. Links, notes, facets and
 * board items are matched by identity after creation, in `reconcileNewSuggestionItems`.
 */
export function restatesPendingItem(
  earlier: typeof agentSuggestionItems.$inferSelect,
  next: SuggestionItemInput,
): boolean {
  if (earlier.dedupeKey === next.dedupeKey) return true;
  const later = {
    ...earlier,
    operation: next.operation,
    targetKind: next.targetKind,
    targetId: next.targetId ?? null,
    title: next.title,
    proposedPayload: next.proposedPayload,
    id: '',
    resultId: null,
  };
  const recordPair = isObjectOrTaskItem(earlier) && isObjectOrTaskItem(later);
  const calendarPair =
    earlier.targetKind === 'calendar_event' && later.targetKind === 'calendar_event';
  if (!recordPair && !calendarPair) return false;
  if (earlier.targetId || later.targetId)
    return (
      earlier.targetId === later.targetId &&
      (earlier.operation === 'archive_or_cancel' ||
        later.operation === 'archive_or_cancel' ||
        payloadKeysOverlap(earlier, later))
    );
  if (recordPair && pendingCreateIdentitiesConflict(earlier, later)) return false;
  return (
    normalizedExactApprovalName(createSubjectCandidates(earlier)[0] ?? '') ===
    normalizedExactApprovalName(createSubjectCandidates(later)[0] ?? '')
  );
}
