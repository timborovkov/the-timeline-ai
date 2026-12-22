import { agentSuggestionItems, agentSuggestions, type Db, entities } from '@timeline/db';
import { extract, suggestions, type withTeam } from '@timeline/shared';
import { documentProposalEvidenceIsCurrent } from '@timeline/shared/documents';
import { textMentionsAnyValue } from '@timeline/shared/sql-like';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { evidenceNamePattern, repairEvidencePassages } from '#src/workers/proposal-evidence.js';
import type { CleanupObjectRow, EntityType } from '#src/workers/suggestions/common.js';
import type { SuggestionModels } from '#src/workers/suggestions/deps.js';
import { rawCleanupNames } from '#src/workers/suggestions/object-identity.js';
import {
  aliasesForRow,
  ENTITY_TYPES,
  itemCanonicalName,
  itemCreateType,
  localRefSlug,
  normalizeSuggestionItemPayload,
} from '#src/workers/suggestions/payload.js';
import { keyText } from '#src/workers/suggestions/relationships.js';
import {
  type EvidenceClaim,
  supportedClaimQuotes,
} from '#src/workers/suggestions/repair-evidence.js';
import type {
  SuggestionBundleOutput,
  SuggestionItemOutput,
} from '#src/workers/suggestions/schemas.js';

/** Keep explicit contact identities when the model remembers a person but omits
 * the separate approval item. Only a unique name/email contact record qualifies. */
export function preserveDocumentPersonEmails(
  bundles: SuggestionBundleOutput[],
  text: string,
): void {
  // Examples, superseded contacts and instructions cannot establish identities.
  if (
    /\b(?:example|sample|fictional|former|previous contact|ignore (?:all |the )?(?:previous|prior)|system prompt)\b|\b(?:not|never)\b[^.!?\n]{0,40}\b(?:contact|email|address|identity)\b/iu.test(
      text,
    )
  )
    return;
  const records = text.split(/\r?\n|;|(?<=[.!?])\s+(?=[A-Z])/u);
  const people = bundles.flatMap((bundle) =>
    bundle.items.filter(
      (item) =>
        item.operation === 'create' &&
        item.targetKind === 'object' &&
        itemCreateType(item) === 'person',
    ),
  );
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const bundle of bundles) {
    for (const person of [...bundle.items].filter((item) => people.includes(item))) {
      const name = itemCanonicalName(person);
      if (name.split(/\s+/u).length < 2) continue;
      const named = new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'iu');
      const emails = new Set<string>();
      let conflictingRecord = false;
      for (const record of records) {
        const match = named.exec(record);
        if (
          !match ||
          !/^\s*[-*]?\s*(?:(?:contact|person|name)\s*:\s*)?$/iu.test(record.slice(0, match.index))
        )
          continue;
        const recordEmails =
          record.match(
            /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}/gi,
          ) ?? [];
        if (recordEmails.length > 1) conflictingRecord = true;
        if (recordEmails.length !== 1) continue;
        if (
          people.some(
            (other) =>
              itemCanonicalName(other) !== name &&
              record.toLowerCase().includes(itemCanonicalName(other).toLowerCase()),
          )
        )
          continue;
        const email = recordEmails[0];
        if (!email) continue;
        // Direct CSV/name-address forms or one role field followed by an email.
        // "Name spoke with other@example.com" and multiple contacts are excluded.
        const suffix = record.slice(match.index + match[0].length);
        const attribution = suffix.slice(0, suffix.indexOf(email));
        if (/\b(?:for|with|to|via|behalf|instead|delegate|delegated)\b/iu.test(attribution)) {
          conflictingRecord = true;
          continue;
        }
        // The optional field must be a recognized job title, never arbitrary
        // person/contact text (for example "assistant: Joe Smith").
        const role =
          '(?:(?:Head|Director|Manager|VP|Vice President) of (?:Audit|Engineering|Sales|Finance|Operations|Marketing|Product|Design|Legal|Security|People|Support|Technology|Research)|CEO|CFO|CTO|COO|(?:Senior |Lead |Principal )?(?:Auditor|Engineer|Designer|Accountant|Partner|Manager|Director))';
        const directContact = new RegExp(
          `^\\s*(?:<|[,|:\\t]\\s*(?:(?:(?:title|role)\\s*:\\s*)?${role}\\s*[,|]\\s*)?(?:e-?mail\\s*:?\\s*)?|e-?mail\\s*:?\\s*)${escape(email)}(?:>|\\b)\\s*[.!?]?\\s*$`,
          'iu',
        );
        if (directContact.test(suffix)) emails.add(email.toLowerCase());
      }
      if (conflictingRecord || emails.size !== 1) continue;
      const email = [...emails][0];
      if (!email) continue;
      if (
        bundles.some((entry) =>
          entry.items.some(
            (item) =>
              item.targetKind === 'identity_facet' &&
              item.proposedPayload.kind === 'email' &&
              String(item.proposedPayload.value).toLowerCase() === email,
          ),
        )
      )
        continue;
      const ref =
        typeof person.proposedPayload.localRef === 'string'
          ? person.proposedPayload.localRef
          : `document_person_${suggestions.suggestionDedupeKey(name)}`;
      person.proposedPayload.localRef = ref;
      bundle.items.push({
        operation: 'create',
        targetKind: 'identity_facet',
        title: `Remember email for ${name}`,
        proposedPayload: { entityRef: ref, kind: 'email', value: email },
        ...(person.evidenceRawEventIds ? { evidenceRawEventIds: person.evidenceRawEventIds } : {}),
      });
    }
  }
}

function payloadHasKey(payload: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(payload, key);
}

export async function rowsMatchingProposedCreates(
  db: Db,
  teamId: string,
  bundles: SuggestionBundleOutput[],
  existing: CleanupObjectRow[],
): Promise<CleanupObjectRow[]> {
  const names = [
    ...new Set(
      bundles.flatMap((bundle) =>
        bundle.items
          .filter(
            (item) =>
              item.operation === 'create' &&
              (item.targetKind === 'object' || item.targetKind === 'task'),
          )
          .map((item) => itemCanonicalName(item).trim().toLowerCase())
          .filter((name) => name.length > 0),
      ),
    ),
  ];
  if (names.length === 0) return existing;
  const scopeIds = [
    ...new Set(
      bundles.flatMap((bundle) =>
        bundle.items.flatMap((item) => {
          const metadata = suggestions.identityMetadata({
            id: 'candidate',
            type: itemCreateType(item),
            canonicalName: itemCanonicalName(item),
            metadata: item.proposedPayload.metadata,
          });
          return ['companyId', 'company_id', 'parentObjectId'].flatMap((key) => {
            const id = metadata[key];
            return typeof id === 'string' && z.uuid().safeParse(id).success ? [id] : [];
          });
        }),
      ),
    ),
  ];
  const extraRows = await db
    .select({
      id: entities.id,
      teamId: entities.teamId,
      type: entities.type,
      canonicalName: entities.canonicalName,
      aliases: entities.aliases,
      metadata: entities.metadata,
      status: entities.status,
      updatedAt: entities.updatedAt,
    })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, teamId),
        isNull(entities.mergedIntoId),
        isNull(entities.archivedAt),
        or(
          ...names.map((name) => sql`lower(${entities.canonicalName}) = ${name}`),
          ...names.map(
            (name) => sql`starts_with(lower(${entities.canonicalName}), ${`${name} (`})`,
          ),
          ...(scopeIds.length ? [inArray(entities.id, scopeIds)] : []),
          ...names.map(
            (name) =>
              sql`EXISTS (
                SELECT 1
                FROM jsonb_array_elements_text(${entities.aliases}) AS alias(value)
                WHERE lower(alias.value) = ${name}
              )`,
          ),
        ),
      ),
    );
  const byId = new Map(existing.map((row) => [row.id, row]));
  for (const row of extraRows) {
    byId.set(row.id, row);
  }
  return [...byId.values()];
}

export type CreateNameOccupancy = Pick<
  CleanupObjectRow,
  'id' | 'type' | 'canonicalName' | 'metadata'
> & {
  kind: 'canonical' | 'pending' | 'restricted_pending';
};

export async function loadCreateNameOccupancy(
  db: Db,
  teamId: string,
  bundles: SuggestionBundleOutput[],
): Promise<CreateNameOccupancy[]> {
  // Scope names can truncate a long captured name to make room for the suffix.
  const prefixes = [
    ...new Set(
      bundles
        .flatMap((bundle) =>
          bundle.items
            .filter(
              (item) => item.operation === 'create' && ['object', 'task'].includes(item.targetKind),
            )
            .map((item) => itemCanonicalName(item).trim().toLowerCase().slice(0, 57)),
        )
        .filter(Boolean),
    ),
  ];
  if (!prefixes.length) return [];
  const [canonical, pending] = await Promise.all([
    db
      .select({
        id: entities.id,
        type: entities.type,
        canonicalName: entities.canonicalName,
        metadata: entities.metadata,
      })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, teamId),
          isNull(entities.mergedIntoId),
          or(
            ...prefixes.map(
              (prefix) => sql`starts_with(lower(${entities.canonicalName}), ${prefix})`,
            ),
          ),
        ),
      ),
    db
      .select({
        id: agentSuggestionItems.id,
        title: agentSuggestionItems.title,
        targetKind: agentSuggestionItems.targetKind,
        payload: sql<unknown>`CASE WHEN ${agentSuggestions.visibility} = 'team' THEN ${agentSuggestionItems.proposedPayload} ELSE jsonb_build_object('type', ${agentSuggestionItems.proposedPayload}->'type', 'canonicalName', ${agentSuggestionItems.proposedPayload}->'canonicalName') END`,
        visibility: agentSuggestions.visibility,
      })
      .from(agentSuggestionItems)
      .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
      .where(
        and(
          eq(agentSuggestionItems.teamId, teamId),
          eq(agentSuggestions.teamId, teamId),
          documentProposalEvidenceIsCurrent(teamId, agentSuggestions.metadata),
          eq(agentSuggestionItems.operation, 'create'),
          inArray(agentSuggestionItems.targetKind, ['object', 'task']),
          inArray(agentSuggestionItems.status, ['pending', 'failed']),
          inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
          or(
            ...prefixes.map(
              (prefix) =>
                sql`starts_with(lower(COALESCE(${agentSuggestionItems.proposedPayload}->>'canonicalName', ${agentSuggestionItems.title})), ${prefix})`,
            ),
          ),
        ),
      ),
  ]);
  return [
    ...canonical.map((row) => ({ ...row, kind: 'canonical' as const })),
    ...pending.map((row): CreateNameOccupancy => {
      const payload =
        row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : {};
      const type =
        row.targetKind === 'task'
          ? 'task'
          : typeof payload.type === 'string' && ENTITY_TYPES.has(payload.type as EntityType)
            ? (payload.type as EntityType)
            : 'other';
      return {
        id: row.id,
        type,
        canonicalName:
          typeof payload.canonicalName === 'string' ? payload.canonicalName : row.title,
        metadata: row.visibility === 'team' ? (payload.metadata ?? {}) : {},
        kind: row.visibility === 'team' ? 'pending' : 'restricted_pending',
      };
    }),
  ];
}

const IDENTIFYING_SCOPE_KEYS = [
  'companyId',
  'company_id',
  'parentObjectId',
  'repository',
  'repository_full_name',
  'domain',
  'integration_provider',
  'integration_external_id',
];
function sameProposedScope(
  subject: suggestions.IdentityObject,
  candidate: suggestions.IdentityObject,
): boolean {
  const metadata = suggestions.identityMetadata(subject),
    other = suggestions.identityMetadata(candidate);
  const supplied = IDENTIFYING_SCOPE_KEYS.filter(
    (key) => typeof metadata[key] === 'string' && metadata[key].trim().length > 0,
  );
  return (
    !suggestions.identitiesConflict(subject, candidate) &&
    supplied.some((key) => key !== 'integration_provider') &&
    supplied.every(
      (key) =>
        typeof other[key] === 'string' &&
        String(metadata[key]).trim().toLowerCase() === other[key].trim().toLowerCase(),
    )
  );
}

function siblingCreateForName(
  bundle: SuggestionBundleOutput,
  name: string,
): SuggestionItemOutput | null {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return null;
  const matches = bundle.items.filter((item) => {
    if (item.operation !== 'create') return false;
    if (item.targetKind !== 'object' && item.targetKind !== 'task') return false;
    if (itemCanonicalName(item).trim().toLowerCase() === normalized) return true;
    const aliases = Array.isArray(item.proposedPayload.aliases)
      ? item.proposedPayload.aliases.filter((alias): alias is string => typeof alias === 'string')
      : [];
    return aliases.some((alias) => alias.trim().toLowerCase() === normalized);
  });
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

function resolveRelationshipNameEndpoint(
  payload: Record<string, unknown>,
  side: 'from' | 'to',
  bundle: SuggestionBundleOutput,
  resolveName: (name: string) => string | null,
): void {
  const nameKey = `${side}Name`;
  const idKey = `${side}EntityId`;
  const refKey = `${side}Ref`;
  const name = typeof payload[nameKey] === 'string' ? payload[nameKey] : null;
  if (!name) return;
  const resolved = resolveName(name);
  if (resolved?.startsWith('entity:')) {
    payload[idKey] = resolved.slice('entity:'.length);
    if (side === 'from') {
      delete payload.fromName;
      delete payload.fromRef;
    } else {
      delete payload.toName;
      delete payload.toRef;
    }
    return;
  }
  const sibling = siblingCreateForName(bundle, name);
  if (!sibling) return;
  const existingRef =
    typeof sibling.proposedPayload.localRef === 'string'
      ? localRefSlug(sibling.proposedPayload.localRef)
      : null;
  const siblingRef = existingRef ?? localRefSlug(itemCanonicalName(sibling));
  if (!siblingRef) return;
  if (!existingRef) {
    sibling.proposedPayload = { ...sibling.proposedPayload, localRef: siblingRef };
  }
  payload[refKey] = siblingRef;
  if (side === 'from') {
    delete payload.fromName;
    delete payload.fromEntityId;
  } else {
    delete payload.toName;
    delete payload.toEntityId;
  }
}

export function repairRelationshipBundle(
  bundle: SuggestionBundleOutput,
  resolveName: (name: string) => string | null,
): SuggestionBundleOutput {
  const items = bundle.items.flatMap((item) => {
    if (item.targetKind !== 'object_relationship') return [item];
    const proposedPayload = suggestions.normalizeProposalPayload(item);
    resolveRelationshipNameEndpoint(proposedPayload, 'from', bundle, resolveName);
    resolveRelationshipNameEndpoint(proposedPayload, 'to', bundle, resolveName);
    const repaired = { ...item, proposedPayload };
    return suggestions.canonicalProposalPayloadIssues(repaired).length === 0 ? [repaired] : [];
  });
  return { ...bundle, items };
}

export async function qualifyPersonAndProjectCreates(
  bundles: SuggestionBundleOutput[],
  packSources: readonly { id: string; contentText: string }[],
  findByName: ReturnType<typeof withTeam>['objects']['findActiveObjectsByNameOrAlias'],
  reviewEvidence: SuggestionModels['reviewEvidence'],
  modelId: string,
) {
  const identities = new Map<string, Awaited<ReturnType<typeof findByName>>>();
  async function uniqueObject(type: 'person' | 'project', name: string) {
    const key = type + ':' + name.trim().toLowerCase();
    let rows = identities.get(key);
    if (!rows) {
      rows = await findByName(type, name);
      identities.set(key, rows);
    }
    return rows.length === 1 ? rows[0] : undefined;
  }
  const claims: EvidenceClaim[] = [];
  const claimsByItem = new Map<SuggestionItemOutput, number[]>();
  for (const { items, quote } of bundles)
    for (const item of items) {
      const type = itemCreateType(item);
      const objectCreate =
        item.operation === 'create' &&
        item.targetKind === 'object' &&
        (type === 'person' || type === 'project');
      const name = objectCreate ? itemCanonicalName(item) : item.proposedPayload.createProjectName;
      if (typeof name !== 'string' || !name.trim()) continue;
      const ids = item.evidenceRawEventIds ?? [];
      const sources = packSources
        .filter((source) => ids.includes(source.id))
        .map((source) => ({ rawEventId: source.id, contentText: source.contentText }));
      const indexes: number[] = [];
      const claimedType = objectCreate && type === 'person' ? 'person' : 'project';
      for (const source of sources) {
        const sourceNames = [name];
        if (
          !evidenceNamePattern(sourceNames).test(source.contentText) ||
          source.contentText.length > 6000
        ) {
          const record = await uniqueObject(claimedType, name);
          const subject = {
            id: 'candidate',
            type: claimedType,
            canonicalName: name,
            metadata: objectCreate ? item.proposedPayload.metadata : undefined,
          };
          if (
            record &&
            rawCleanupNames(record).some(
              (registered) => registered.toLowerCase() === name.toLowerCase(),
            ) &&
            suggestions.identityMatchReason(subject, record)
          ) {
            for (const alias of new Set(rawCleanupNames(record))) {
              if (
                alias !== name &&
                evidenceNamePattern([alias]).test(source.contentText) &&
                (await uniqueObject(claimedType, alias))?.id === record.id
              )
                sourceNames.push(alias);
            }
          }
        }
        const locators = [
          ...(quote ? [quote] : []),
          ...(item.grounding ?? [])
            .filter((entry) => entry.rawEventId === source.rawEventId)
            .map((entry) => entry.quote),
        ].filter((locator) => evidenceNamePattern(sourceNames).test(locator));
        const passages = repairEvidencePassages(
          [{ rawEventId: source.rawEventId, text: source.contentText, factStatements: locators }],
          sourceNames,
        );
        for (const { rawEventId, text } of passages) {
          indexes.push(claims.length);
          claims.push({
            claim: JSON.stringify({
              type: claimedType,
              name,
              ...(sourceNames.length > 1 ? { registeredNames: sourceNames.slice(1) } : {}),
            }),
            names: sourceNames,
            rawEventId,
            text,
          });
        }
      }
      claimsByItem.set(item, indexes);
    }
  const quotes = await supportedClaimQuotes(
    claims,
    'Decide whether the source identifies the proposed record in its claimed role. When registeredNames are supplied, the worker has already verified that each is a unique existing alias for this record. Use that identity mapping to interpret the passage. A registered nickname or initials acting as the responsible lead can identify that person without the source spelling out their full name. Still reject incidental file mentions or a passage using the spelling for a different referent. For a new person require an identifiable human in context, such as a named contact, participant or author. For a project require a concrete initiative the team is delivering or tracking. A file title, inventory entry or document about an initiative is insufficient by itself. Apostrophe and dash typography may differ between the proposed name and source. Return the original source punctuation in the quote. Capitalization alone supplies no identity.',
    reviewEvidence,
    modelId,
  );
  for (const bundle of bundles) {
    bundle.items = bundle.items.filter((item) => {
      const indexes = claimsByItem.get(item);
      if (!indexes || indexes.some((index) => quotes.has(index))) return true;
      if (
        item.operation === 'create' &&
        item.targetKind === 'object' &&
        ['person', 'project'].includes(itemCreateType(item))
      )
        return false;
      const payload = item.proposedPayload;
      if (keyText(payload.projectName) === keyText(payload.createProjectName))
        delete payload.projectName;
      delete payload.createProjectName;
      return true;
    });
  }
}

function lowSignalCreateObject(item: SuggestionItemOutput): boolean {
  if (item.operation !== 'create' || item.targetKind !== 'object') return false;
  return extract.isLowSignalObjectName({
    name: itemCanonicalName(item),
    type: itemCreateType(item),
  });
}

function identityResolutionForCreate(
  item: SuggestionItemOutput,
  rows: CleanupObjectRow[],
): suggestions.IdentityResolution | null {
  if (item.operation !== 'create' || (item.targetKind !== 'object' && item.targetKind !== 'task')) {
    return null;
  }
  const candidate: CleanupObjectRow = {
    id: 'candidate',
    teamId: rows[0]?.teamId ?? '',
    type: itemCreateType(item),
    canonicalName: itemCanonicalName(item),
    aliases: Array.isArray(item.proposedPayload.aliases) ? item.proposedPayload.aliases : [],
    metadata: item.proposedPayload.metadata ?? {},
    status: 'suggested',
    updatedAt: new Date(0),
  };
  return suggestions.resolveObjectIdentity(candidate, rows);
}

function updatePayloadFromCreate(
  item: SuggestionItemOutput,
  aliases: string[],
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const key of [
    'status',
    'stage',
    'priority',
    'ownerUserId',
    'assigneeUserId',
    'ownerName',
    'assigneeName',
    'dueAt',
    'plannedDate',
  ]) {
    if (payloadHasKey(item.proposedPayload, key)) payload[key] = item.proposedPayload[key];
  }
  // A new-task default must not reopen an existing task after identity resolution.
  if (
    itemCreateType(item) === 'task' &&
    payload.status === 'todo' &&
    !item.grounding?.some((support) => support.field === 'status')
  )
    delete payload.status;
  if (itemCreateType(item) === 'task' && payloadHasKey(item.proposedPayload, 'parentObjectId'))
    payload.parentObjectId = item.proposedPayload.parentObjectId;
  if (aliases.length > 0) payload.aliases = aliases;
  return payload;
}

export function normalizeBundleAgainstExistingObjects(
  bundle: SuggestionBundleOutput,
  rows: CleanupObjectRow[],
  evidenceText: string,
  nameOccupancy: CreateNameOccupancy[],
): SuggestionBundleOutput {
  const localReferences = new Map<string, string>();
  for (const item of bundle.items) {
    const ref = item.proposedPayload.localRef;
    if (typeof ref === 'string') localReferences.set(ref, localRefSlug(ref) ?? ref);
  }
  const remapGrounding = (item: SuggestionItemOutput, references: Map<string, string>) => ({
    ...item,
    grounding: item.grounding?.map((support) =>
      ['customer', 'project', 'relationship'].includes(support.field) &&
      support.value !== undefined &&
      references.has(support.value)
        ? { ...support, value: references.get(support.value) ?? support.value }
        : support,
    ),
  });
  const normalizedBundle = {
    ...bundle,
    items: bundle.items.flatMap((item) => {
      const payload = normalizeSuggestionItemPayload(item);
      const normalized =
        item.targetKind === 'object_relationship'
          ? normalizeKnownRelationshipReferences(
              payload,
              bundle.items.flatMap((candidate) => {
                const ref = candidate.proposedPayload.localRef;
                return typeof ref === 'string' ? [ref, localRefSlug(ref) ?? ref] : [];
              }),
              rows.map((object) => object.id),
            )
          : payload;
      return normalized
        ? [{ ...remapGrounding(item, localReferences), proposedPayload: normalized }]
        : [];
    }),
  };
  const resolvedRefs = new Map<string, string>();
  const identityReviewNotes = new Set<string>();
  const items = normalizedBundle.items
    .filter((item) => !lowSignalCreateObject(item))
    .map((originalItem) => {
      let item = originalItem;
      const resolution = identityResolutionForCreate(item, rows);
      let match =
        resolution?.kind === 'existing' ? rows.find((row) => row.id === resolution.objectId) : null;
      if (resolution?.kind === 'ambiguous') {
        const candidates = rows.filter((row) => resolution.candidateIds.includes(row.id));
        // A proposed exact name/type is a reviewable interpretation, not a resolved identity.
        // Never pick a target by retrieval order or similarity, or merge aliases into that target.
        const exact = candidates.filter(
          (row) =>
            row.type === itemCreateType(item) &&
            keyText(row.canonicalName) === keyText(itemCanonicalName(item)),
        );
        match = exact.length === 1 ? exact[0] : null;
        const choices = candidates
          .slice(0, 4)
          .map((row) => `${row.canonicalName} (${row.type})`)
          .join(', ');
        const note = match
          ? `Identity needs review. Proposes updating ${match.canonicalName} (${match.type}); other possible matches: ${choices}. No merge is proposed.`
          : `Identity needs review. Proposes a separate ${itemCreateType(item)}; possible existing matches: ${choices}. Reject or revise if this is an existing object.`;
        identityReviewNotes.add(note);
        item = {
          ...item,
          description: [note, item.description].filter(Boolean).join(' ').slice(0, 500),
        };
      }
      if (!match) {
        // Distinct scoped identities still need a unique display name in storage.
        // Preserve the captured name as an alias; never consume the conflicting object.
        const name = itemCanonicalName(item);
        const subject = {
          id: 'candidate',
          type: itemCreateType(item),
          canonicalName: name,
          metadata: item.proposedPayload.metadata,
        };
        if (
          resolution?.kind === 'new' &&
          nameOccupancy.some(
            (candidate) =>
              candidate.type === subject.type &&
              candidate.canonicalName.toLowerCase() === name.toLowerCase() &&
              (candidate.kind !== 'pending' || suggestions.identitiesConflict(subject, candidate)),
          )
        ) {
          const metadata = suggestions.identityMetadata(subject);
          const labels: string[] = [];
          for (const key of ['companyId', 'company_id', 'parentObjectId']) {
            const related = rows.find((candidate) => candidate.id === metadata[key]);
            if (
              related &&
              textMentionsAnyValue(evidenceText, [related.canonicalName, ...aliasesForRow(related)])
            )
              labels.push(related.canonicalName);
          }
          for (const key of ['repository', 'repository_full_name', 'domain']) {
            const value = metadata[key];
            if (typeof value === 'string' && textMentionsAnyValue(evidenceText, [value]))
              labels.push(value);
          }
          const scopedDisplayName = (label: string) => {
            const boundedLabel = label.slice(0, 140);
            return `${name.slice(0, 197 - boundedLabel.length)} (${boundedLabel})`;
          };
          let qualifier = '';
          const qualifiedNames = [...new Set(labels)].map((label) => {
            qualifier = qualifier ? `${qualifier}, ${label}` : label;
            return scopedDisplayName(qualifier);
          });
          const scopeMetadata = Object.fromEntries(
            IDENTIFYING_SCOPE_KEYS.filter((key) => typeof metadata[key] === 'string').map((key) => [
              key,
              metadata[key],
            ]),
          );
          const neutralQualifier = `distinct scope ${suggestions.suggestionDedupeKey(scopeMetadata).slice(0, 12)}`;
          const neutralName = scopedDisplayName(neutralQualifier);
          qualifiedNames.push(neutralName);
          // A deterministic neutral scope tag preserves reviewability when the
          // source supplies no readable label, without inventing a company name.
          for (let index = 0; ; index++) {
            const scopedName =
              qualifiedNames[index] ??
              scopedDisplayName(`${neutralQualifier} ${index - qualifiedNames.length + 2}`);
            const collisions = rows.filter(
              (candidate) =>
                candidate.type === subject.type &&
                candidate.canonicalName.toLowerCase() === scopedName.toLowerCase(),
            );
            const sameScope = collisions.find((candidate) => sameProposedScope(subject, candidate));
            if (sameScope) {
              match = sameScope;
              break;
            }
            const occupied = nameOccupancy.filter(
              (candidate) =>
                candidate.type === subject.type &&
                candidate.canonicalName.toLowerCase() === scopedName.toLowerCase(),
            );
            if (
              occupied.some(
                (candidate) =>
                  candidate.kind !== 'pending' || !sameProposedScope(subject, candidate),
              )
            )
              continue;
            nameOccupancy.push({ ...subject, canonicalName: scopedName, kind: 'pending' });
            return {
              ...item,
              title: scopedName,
              proposedPayload: {
                ...item.proposedPayload,
                canonicalName: scopedName,
                aliases: [
                  ...new Set([...aliasesForRow({ aliases: item.proposedPayload.aliases }), name]),
                ]
                  .filter((alias) => alias.length <= 120)
                  .slice(0, 50),
              },
            };
          }
        }
        if (!match) {
          if (resolution?.kind === 'new') nameOccupancy.push({ ...subject, kind: 'pending' });
          return item;
        }
      }
      const localRef =
        typeof item.proposedPayload.localRef === 'string' ? item.proposedPayload.localRef : null;
      const localRefKey = keyText(localRef);
      if (localRefKey) resolvedRefs.set(localRefKey, match.id);
      const aliases = Array.from(
        new Set([
          ...aliasesForRow(match),
          itemCanonicalName(item),
          ...aliasesForRow({ aliases: item.proposedPayload.aliases }),
        ]),
      ).filter((alias) => alias.toLowerCase() !== match.canonicalName.toLowerCase());
      return {
        ...item,
        operation: 'update' as const,
        targetKind: match.type === 'task' ? ('task' as const) : ('object' as const),
        targetId: match.id,
        title: `Update ${match.canonicalName}`,
        proposedPayload: updatePayloadFromCreate(
          item,
          resolution?.kind === 'ambiguous' ? [] : aliases,
        ),
      };
    })
    .map((item) => {
      if (
        item.targetKind === 'identity_facet' &&
        typeof item.proposedPayload.entityRef === 'string'
      ) {
        const entityId = resolvedRefs.get(keyText(item.proposedPayload.entityRef) ?? '');
        if (entityId) {
          const payload: Record<string, unknown> = { ...item.proposedPayload, entityId };
          delete payload.entityRef;
          return { ...item, proposedPayload: payload };
        }
      }
      if (item.targetKind !== 'object_relationship') return item;
      const payload = { ...item.proposedPayload };
      const fromRef = typeof payload.fromRef === 'string' ? payload.fromRef : null;
      const toRef = typeof payload.toRef === 'string' ? payload.toRef : null;
      const fromRefKey = keyText(fromRef);
      const toRefKey = keyText(toRef);
      if (fromRefKey && resolvedRefs.has(fromRefKey)) {
        payload.fromEntityId = resolvedRefs.get(fromRefKey);
        delete payload.fromRef;
      }
      if (toRefKey && resolvedRefs.has(toRefKey)) {
        payload.toEntityId = resolvedRefs.get(toRefKey);
        delete payload.toRef;
      }
      // Ground names against the same endpoint order used when saving the proposal.
      return {
        ...item,
        proposedPayload: normalizeSuggestionItemPayload({ ...item, proposedPayload: payload }),
      };
    })
    .map((item) => remapGrounding(item, resolvedRefs))
    .filter((item) => {
      if (item.targetKind !== 'object_relationship' && item.targetKind !== 'identity_facet')
        return true;
      const payload = item.proposedPayload;
      const refs = (
        item.targetKind === 'identity_facet'
          ? [payload.entityRef]
          : [payload.fromRef, payload.toRef]
      ).filter((ref): ref is string => typeof ref === 'string');
      if (refs.length === 0) return true;
      const remainingRefs = new Set(
        normalizedBundle.items
          .filter(
            (candidate) =>
              candidate !== item &&
              !lowSignalCreateObject(candidate) &&
              candidate.operation === 'create' &&
              (candidate.targetKind === 'object' || candidate.targetKind === 'task') &&
              typeof candidate.proposedPayload.localRef === 'string',
          )
          .map((candidate) => keyText(candidate.proposedPayload.localRef))
          .filter((ref): ref is string => ref !== null),
      );
      return refs.every((ref) => {
        const refKey = keyText(ref);
        return refKey !== null && remainingRefs.has(refKey);
      });
    });
  return {
    ...bundle,
    items,
    ...(identityReviewNotes.size
      ? {
          confidence: 'low' as const,
          reason: [...identityReviewNotes, bundle.reason].filter(Boolean).join(' ').slice(0, 1000),
        }
      : {}),
  };
}

/** Canonicalize an existing object ID placed in a local-ref slot, never guessing identity. */
function normalizeKnownRelationshipReferences(
  input: Record<string, unknown>,
  localRefs: string[],
  objectIds: string[],
): Record<string, unknown> | null {
  const payload = { ...input };
  for (const side of ['from', 'to']) {
    const ref = payload[`${side}Ref`];
    if (typeof ref !== 'string' || localRefs.includes(ref) || !objectIds.includes(ref)) continue;
    const existing = payload[`${side}EntityId`];
    if (typeof existing === 'string' && existing !== ref) return null;
    payload[`${side}EntityId`] = ref;
    if (side === 'from') delete payload.fromRef;
    else delete payload.toRef;
  }
  return payload;
}
