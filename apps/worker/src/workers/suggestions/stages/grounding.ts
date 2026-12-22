import type { suggestions } from '@timeline/shared';
import { maintainedRecordFields } from '@timeline/shared/objects/types';

import type { CleanupObjectRow, RawEventRow } from '#src/workers/suggestions/common.js';
import { itemCanonicalName, itemCreateType } from '#src/workers/suggestions/payload.js';
import type {
  GroundingClaim,
  SuggestionBundleOutput,
  SuggestionItemOutput,
} from '#src/workers/suggestions/schemas.js';
import type { ConversationEvidence } from '#src/workers/suggestions/sources/types.js';
import type { SourceEvidencePack } from '#src/workers/suggestions/stages/evidence-pack.js';

interface VerifiedClaim {
  rawEventId: string;
  contextRawEventId?: string;
  assertedAt: string;
  value: string | null;
}

/** Claims the check verified against the source, keyed by proposal audit id. */
export interface GroundingClaims {
  lifecycleAuditIds: Set<string>;
  plannedDates: Map<string, NonNullable<suggestions.SuggestionItemInput['plannedDateEvidence']>>;
  relationships: Map<string, NonNullable<suggestions.SuggestionItemInput['relationshipEvidence']>>;
  taskClaims: Map<string, NonNullable<suggestions.SuggestionItemInput['taskFieldEvidence']>>;
  /** The verified spans behind each proposal, for the review evidence. */
  quotes: Map<string, { rawEventId: string; quote: string }[]>;
}

export function emptyGroundingClaims(): GroundingClaims {
  return {
    lifecycleAuditIds: new Set(),
    plannedDates: new Map(),
    relationships: new Map(),
    taskClaims: new Map(),
    quotes: new Map(),
  };
}

/** Quotes shorter than this must be the whole row, so a stray word cannot ground a claim. */
const MIN_QUOTE_LENGTH = 8;

/** Characters of scripts that write a syllable or word per character count twice. */
function quoteLength(span: string): number {
  const dense = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
  return span.length + (span.match(dense)?.length ?? 0);
}

/**
 * The only normalization between a quote and its source: Unicode compatibility
 * forms, typographic quotes and dashes, whitespace runs and letter case. It is
 * deliberately language-neutral.
 */
function normalizeQuoteText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[‘’‚‛′`´]/gu, "'")
    .replace(/[“”„‟″«»]/gu, '"')
    .replace(/[‐‑‒–—―−]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
}

/** Whether a quote occurs verbatim (after normalization) in the full source text. */
export function quoteOccursIn(sourceText: string, quote: string): boolean {
  const span = normalizeQuoteText(quote);
  const text = normalizeQuoteText(sourceText);
  return (
    Boolean(span) && text.includes(span) && (quoteLength(span) >= MIN_QUOTE_LENGTH || span === text)
  );
}

/** The payload fields each claim kind supports. A change to a listed field needs its claim. */
const CLAIMED_FIELDS = {
  canonicalName: ['canonicalName'],
  dueAt: ['dueAt'],
  plannedDate: ['plannedDate'],
  project: ['parentObjectId', 'createProjectName'],
  stage: ['stage'],
  status: ['status'],
} as const satisfies Partial<Record<GroundingClaim['field'], readonly string[]>>;
type ClaimedField = keyof typeof CLAIMED_FIELDS;
/** An `assignee` claim names a person, so each role is checked against that person. */
const PERSON_ROLES = {
  assignee: ['assigneeUserId', 'assigneeName'],
  owner: ['ownerUserId', 'ownerName'],
} as const;
type PersonRole = keyof typeof PERSON_ROLES;
const RELATIONSHIP_CLAIMS = new Set<GroundingClaim['field']>([
  'relationship',
  'customer',
  'project',
]);
const WORK_RECORD_TYPES = new Set(['task', 'follow_up']);
const PROSPECT_REASON = 'Prospective engagement; not confirmed.';

/**
 * Applies the check's verdicts to audited communication proposals, bound to
 * one extraction's source rows and workspace objects.
 */
export interface ProposalGrounding {
  /**
   * Keeps changes the check judged supported and fields whose claims it judged
   * supported with a quote found in the cited row; returns the claims kept.
   */
  ground(
    objects: CleanupObjectRow[],
    bundles: SuggestionBundleOutput[],
  ): { bundles: SuggestionBundleOutput[]; claims: GroundingClaims };
}

export function prepareProposalGrounding(input: {
  row: RawEventRow;
  text: string;
  conversation: ConversationEvidence | null;
  pack: SourceEvidencePack;
  hubs: readonly { id: string; type: string; name: string }[];
  members: readonly { userId: string; name: string | null }[];
}): ProposalGrounding {
  const { row, text, conversation } = input;
  const sources = new Map<string, { text: string; occurredAt: Date }>();
  for (const item of input.pack.packSources)
    sources.set(item.rawEventId, { text: item.contentText, occurredAt: item.occurredAt });
  for (const event of conversation?.window ?? [])
    sources.set(event.id, { text: event.contentText, occurredAt: event.occurredAt });
  sources.set(row.id, { text, occurredAt: row.occurredAt });
  const found = (rawEventId: string, quote: string) => {
    const source = sources.get(rawEventId);
    return source !== undefined && quoteOccursIn(source.text, quote);
  };
  // A claim naming one listed project cannot support a payload that names another.
  const namesAnother = (claim: GroundingClaim, payload: Record<string, unknown>) =>
    claim.field === 'project' &&
    typeof payload.parentObjectId === 'string' &&
    payload.parentObjectId !== claim.value &&
    input.hubs.some((hub) => hub.id === claim.value && hub.type === 'project');
  const memberNames = new Map(
    input.members.map((member) => [member.userId, (member.name ?? '').trim().toLowerCase()]),
  );
  /** The claim that supports this role's value: one person's claim never covers the other role. */
  const roleClaim = (
    supported: GroundingClaim[],
    payload: Record<string, unknown>,
    role: PersonRole,
  ) => {
    const values = PERSON_ROLES[role].map((key) => payload[key]);
    const stated = values.filter((value) => typeof value === 'string');
    const other = role === 'owner' ? 'assignee' : 'owner';
    const onlyRole = PERSON_ROLES[other].every((key) => payload[key] === undefined);
    return supported.find((claim) => {
      if (claim.field !== 'assignee') return false;
      const name = claim.value === undefined ? undefined : memberNames.get(claim.value);
      if (name === undefined) return onlyRole;
      // Clearing both roles on one person's withdrawal would also clear the other person.
      if (!stated.length) return onlyRole;
      return stated.every(
        (value) =>
          value === claim.value ||
          name === value.trim().toLowerCase() ||
          name.split(/\s+/u).includes(value.trim().toLowerCase()),
      );
    });
  };
  const verifiedClaims = (item: SuggestionItemOutput) =>
    (item.grounding ?? []).filter(
      (claim) =>
        claim.verdict === 'supported' &&
        !namesAnother(claim, item.proposedPayload) &&
        found(claim.rawEventId, claim.quote) &&
        (!claim.context || found(claim.context.rawEventId, claim.context.quote)),
    );

  return {
    ground(objects, bundles) {
      const claims = emptyGroundingClaims();
      const nameOf = (
        bundle: SuggestionBundleOutput,
        side: 'from' | 'to',
        payload: Record<string, unknown>,
      ) => {
        const id = payload[`${side}EntityId`];
        if (typeof id === 'string')
          return (
            objects.find((object) => object.id === id)?.canonicalName ??
            input.hubs.find((hub) => hub.id === id)?.name
          );
        const ref = payload[`${side}Ref`];
        if (typeof ref === 'string') {
          const sibling = bundle.items.find((item) => item.proposedPayload.localRef === ref);
          return sibling ? itemCanonicalName(sibling) : undefined;
        }
        const name = payload[`${side}Name`];
        return typeof name === 'string' && name.trim() ? name : undefined;
      };
      const grounded = bundles.map((bundle) => {
        // Any prospect claim on a kept change marks uncertainty, whatever its verdict.
        const prospective = bundle.items.some(
          (item) =>
            item.verdict === 'supported' &&
            item.grounding?.some((claim) => claim.field === 'prospect'),
        );
        const extra: SuggestionItemOutput[] = [];
        const items = bundle.items.flatMap((item, index): SuggestionItemOutput[] => {
          if (item.verdict !== 'supported') return [];
          const supported = verifiedClaims(item);
          const has = (field: GroundingClaim['field']) =>
            supported.find((claim) => claim.field === field);
          const { grounding: _grounding, ...payload } = item.proposedPayload;
          const target = objects.find((object) => object.id === item.targetId);
          if (item.targetKind === 'object_relationship') {
            const fromName = nameOf(bundle, 'from', payload);
            const toName = nameOf(bundle, 'to', payload);
            // A claim naming one listed record supports only a link that ends at it.
            const evidence = supported.filter((claim) => {
              if (!RELATIONSHIP_CLAIMS.has(claim.field)) return false;
              const named =
                input.hubs.find((hub) => hub.id === claim.value)?.name ??
                objects.find((object) => object.id === claim.value)?.canonicalName;
              return (
                named === undefined ||
                [payload.fromEntityId, payload.toEntityId].includes(claim.value) ||
                [fromName, toName].some((end) => end?.toLowerCase() === named.toLowerCase())
              );
            });
            if (!evidence.length) return [];
            if (item.auditId && fromName && toName)
              claims.relationships.set(item.auditId, {
                rawEventIds: [...new Set(evidence.map((claim) => claim.rawEventId))],
                fromName,
                toName,
                payload: { ...payload },
              });
          }
          const work = WORK_RECORD_TYPES.has(target?.type ?? itemCreateType(item));
          const workCreate = item.operation === 'create' && work;
          // Without a verified cancellation the stripped payload would still archive the record.
          if (item.operation === 'archive_or_cancel') {
            if (!has('status')) return [];
            if (work) payload.status = 'cancelled';
          }
          // On new work, a verified claim naming a member or project fills the field the
          // draft left out; updates never gain a field the change did not propose.
          const assignee = has('assignee');
          if (
            workCreate &&
            assignee?.value &&
            memberNames.has(assignee.value) &&
            Object.values(PERSON_ROLES)
              .flat()
              .every((key) => payload[key] === undefined)
          )
            payload.assigneeUserId = assignee.value;
          const project = has('project');
          if (
            workCreate &&
            project?.value &&
            input.hubs.some((hub) => hub.id === project.value && hub.type === 'project') &&
            payload.parentObjectId === undefined &&
            payload.createProjectName === undefined
          )
            payload.parentObjectId = project.value;
          const roles = {
            assignee: roleClaim(supported, payload, 'assignee'),
            owner: roleClaim(supported, payload, 'owner'),
          };
          for (const role of ['assignee', 'owner'] as const)
            if (!roles[role])
              for (const key of PERSON_ROLES[role])
                if (payload[key] !== null || item.operation !== 'create')
                  Reflect.deleteProperty(payload, key);
          for (const [field, keys] of Object.entries(CLAIMED_FIELDS) as [
            ClaimedField,
            readonly string[],
          ][]) {
            if (has(field)) continue;
            for (const key of keys) {
              const value = payload[key];
              if (value === undefined) continue;
              // A create keeps its own name. A new record's state is its starting
              // state, except work, which starts as todo unless a claim moves it.
              if (item.operation === 'create' && (key === 'canonicalName' || value === null))
                continue;
              if (
                item.operation === 'create' &&
                (key === 'status' || key === 'stage') &&
                (!workCreate || value === 'todo')
              )
                continue;
              Reflect.deleteProperty(payload, key);
            }
          }
          if (
            prospective &&
            item.operation === 'create' &&
            itemCreateType(item) === 'project' &&
            item.grounding?.some((claim) => claim.field === 'prospect')
          )
            payload.status = 'planning';
          // Restating the target's current name changes nothing.
          if (
            item.operation === 'update' &&
            target &&
            typeof payload.canonicalName === 'string' &&
            payload.canonicalName.trim().toLowerCase() === target.canonicalName.trim().toLowerCase()
          )
            delete payload.canonicalName;
          if (item.operation === 'update' && Object.keys(payload).length === 0) return [];

          if (item.auditId) {
            claims.quotes.set(
              item.auditId,
              supported.map(({ rawEventId, quote }) => ({ rawEventId, quote })),
            );
            const verified = (claim: GroundingClaim, value: unknown): VerifiedClaim | undefined => {
              if (value !== null && typeof value !== 'string') return undefined;
              const source = sources.get(claim.rawEventId);
              if (!source) return undefined;
              return {
                rawEventId: claim.rawEventId,
                ...(claim.context ? { contextRawEventId: claim.context.rawEventId } : {}),
                assertedAt: source.occurredAt.toISOString(),
                value,
              };
            };
            const type =
              item.operation === 'create'
                ? itemCreateType(item)
                : (target?.type ?? itemCreateType(item));
            const fieldClaims: NonNullable<suggestions.SuggestionItemInput['taskFieldEvidence']> =
              {};
            for (const field of maintainedRecordFields(type)) {
              if (field === 'canonicalName' && item.operation === 'create') continue;
              const claim = field === 'assigneeUserId' ? roles.assignee : has(field);
              const evidence = claim && verified(claim, payload[field]);
              if (evidence && payload[field] !== undefined) fieldClaims[field] = evidence;
            }
            if (Object.keys(fieldClaims).length) claims.taskClaims.set(item.auditId, fieldClaims);
            const plan = has('plannedDate');
            const planEvidence = plan && verified(plan, payload.plannedDate);
            if (planEvidence && payload.plannedDate !== undefined)
              claims.plannedDates.set(item.auditId, planEvidence);
            if (has('status') && payload.status !== undefined)
              claims.lifecycleAuditIds.add(item.auditId);
          }

          // A verified customer claim on a new task links it to that existing company.
          const customer = has('customer');
          const company =
            customer &&
            item.operation === 'create' &&
            item.targetKind === 'task' &&
            input.hubs.find((hub) => hub.id === customer.value && hub.type === 'company');
          if (company) {
            const ref =
              typeof payload.localRef === 'string' ? payload.localRef : `grounded-task-${index}`;
            payload.localRef = ref;
            const auditId = item.auditId ? `${item.auditId}-customer-link` : undefined;
            const relationship = { kind: 'related', fromRef: ref, toEntityId: company.id };
            if (auditId)
              claims.relationships.set(auditId, {
                rawEventIds: [customer.rawEventId],
                fromName: itemCanonicalName(item),
                toName: company.name,
                payload: relationship,
              });
            extra.push({
              ...item,
              auditId,
              operation: 'create',
              targetKind: 'object_relationship',
              title: `${item.title}: customer`,
              proposedPayload: relationship,
            });
          }
          // Cancelling work keeps the record in its cancelled state rather than archiving it.
          const operation =
            work && item.operation === 'archive_or_cancel' ? 'update' : item.operation;
          return [{ ...item, operation, proposedPayload: payload }];
        });
        const linked = extra.filter(
          (candidate) =>
            !items.some(
              (item) =>
                item.targetKind === 'object_relationship' &&
                item.proposedPayload.fromRef === candidate.proposedPayload.fromRef &&
                item.proposedPayload.toEntityId === candidate.proposedPayload.toEntityId,
            ),
        );
        return {
          ...bundle,
          ...(prospective
            ? {
                confidence: 'low' as const,
                reason: `${PROSPECT_REASON} ${bundle.reason ?? ''}`.trim(),
              }
            : {}),
          items: [...items, ...linked],
        };
      });
      return { bundles: grounded, claims };
    },
  };
}
