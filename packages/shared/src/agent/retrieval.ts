import { fenceExternalContent } from '#src/agent/external-content.js';
import type {
  RetrievalRecipe,
  RetrieveWorkspaceContextInput,
  RetrievalExecutionContext,
} from '#src/agent/retrieval-contract.js';
import { searchAppGuide } from '#src/app-guide.js';
import { artifactRefCitation, parseCitations } from '#src/citation.js';
import {
  buildEvidencePack,
  evidenceSourceContextForPrompt,
  type EvidencePackMetrics,
} from '#src/evidence-pack/index.js';
import { UUID_RE } from '#src/identifiers.js';
import { type ObjectSummarySourceRef, sourceRefCitation } from '#src/objects/summaries.js';
import { enrichEvidenceContext, expandEvidenceConversations } from '#src/retrieval/context.js';
import type { SearchRankingSummary } from '#src/retrieval/ranking.js';
import type { TeamScope } from '#src/team-scope.js';

export type {
  RetrievalRecipe,
  RetrieveWorkspaceContextInput,
} from '#src/agent/retrieval-contract.js';

export interface WorkspaceContextResult {
  queriedObjects: boolean;
  queriedBoards: boolean;
  queriedDocuments: boolean;
  queriedCalendar: boolean;
  retrieval?: { timeline: SearchRankingSummary | null; documents: SearchRankingSummary | null };
  conflictContext?: Awaited<ReturnType<typeof enrichEvidenceContext>>;
  recipe: Exclude<RetrievalRecipe, 'auto'>;
  query: string;
  refs: string[];
  objects: unknown[];
  notes: unknown[];
  events: unknown[];
  tasks: unknown[];
  boards: unknown[];
  calendarEvents: unknown[];
  documents: unknown[];
  routes: unknown[];
  adapterFailures: WorkspaceContextAdapterFailure[];
  evidencePack:
    | {
        status: 'complete';
        version: string;
        policyVersion: string;
        fingerprint: string;
        items: unknown[];
        metrics: EvidencePackMetrics;
      }
    | { status: 'failed'; errorReason: string }
    | null;
}

export interface WorkspaceContextAdapterFailure {
  adapter:
    | 'object_search'
    | 'object_detail'
    | 'entity_profile'
    | 'notes'
    | 'timeline_events'
    | 'evidence_pack'
    | 'conversation_context'
    | 'boards'
    | 'documents'
    | 'calendar';
  errorReason: string;
}

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

async function recoverAdapter<T>(
  failures: WorkspaceContextAdapterFailure[],
  adapter: WorkspaceContextAdapterFailure['adapter'],
  promise: Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    failures.push({
      adapter,
      errorReason: error instanceof Error ? error.name : 'unknown_error',
    });
    return fallback;
  }
}

type ObjectCandidate = Awaited<ReturnType<TeamScope['objects']['searchObjects']>>[number];

// `s` is what a possessive or contraction leaves once apostrophes split words.
const OBJECT_NAME_STOPWORDS = new Set(
  (
    'a about after an and any are as at be been before by can did do does for from had has have ' +
    'how i in is it its latest me my new news of on or our recent s show status tell that the their ' +
    'them there this to up update updates was we were what whats when where which who why will ' +
    'with you'
  ).split(' '),
);
const MAX_NAME_TOKEN_SEARCHES = 8;
// Candidate discovery for name resolution is wider than the caller's result
// limit: uniqueness can only be judged from an untruncated candidate set.
const NAME_CANDIDATE_LIMIT = 50;

// Apostrophes separate words here, as they do in the stored-name tsvector
// object search matches tokens against, so "O'Reilly" and "OReilly" stay
// distinct names.
function normalizedPhrase(value: string): string {
  return value
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(' ');
}

/**
 * The words object search ANDs for `query`. Search deletes quotes instead of
 * splitting on them, so "O'Reilly" searches `oreilly` and misses a stored
 * "O'Reilly"; its results then cannot prove a name equal to the question is
 * unique.
 */
function objectSearchPhrase(query: string): string {
  return normalizedPhrase(query.replace(/['"]/g, ''));
}

function isDistinctiveWord(word: string): boolean {
  return word.length >= 3 && !OBJECT_NAME_STOPWORDS.has(word);
}

function objectNames(object: ObjectCandidate): string[] {
  const aliases = Array.isArray(object.aliases) ? object.aliases : [];
  return [object.canonicalName, ...aliases].map(normalizedPhrase).filter(Boolean);
}

/**
 * Names specific enough to identify an object inside a longer question. A name
 * made only of stopwords cannot be told apart from ordinary phrasing (or looked
 * up by a word), so it resolves only by exact equality.
 */
function distinctiveNames(object: ObjectCandidate): string[] {
  return objectNames(object).filter(
    (name) => name.length >= 3 && name.split(' ').some((word) => !OBJECT_NAME_STOPWORDS.has(word)),
  );
}

/**
 * Search object names for name resolution. Returns undefined when the search
 * failed (the failure stays recorded) or filled the discovery limit, since
 * either way an unseen object could share the name.
 */
async function discoverNameCandidates(
  scope: TeamScope,
  query: string,
  failures: WorkspaceContextAdapterFailure[],
): Promise<ObjectCandidate[] | undefined> {
  const found = await recoverAdapter<ObjectCandidate[] | undefined>(
    failures,
    'object_search',
    scope.objects.searchObjects({ query, limit: NAME_CANDIDATE_LIMIT, archived: false }),
    undefined,
  );
  return found && found.length < NAME_CANDIDATE_LIMIT ? found : undefined;
}

/** Word-index spans `[start, end)` where `name` occurs as whole words in `words`. */
function nameSpans(words: string[], name: string): [number, number][] {
  const nameWords = name.split(' ');
  const spans: [number, number][] = [];
  for (let start = 0; start + nameWords.length <= words.length; start += 1) {
    if (nameWords.every((word, offset) => words[start + offset] === word)) {
      spans.push([start, start + nameWords.length]);
    }
  }
  return spans;
}

/**
 * Resolve the one object a question names. Exact canonical/alias equality wins;
 * otherwise exactly one candidate whose name or alias appears as whole words
 * in the question. Two or more plausible objects, or a candidate set that may
 * be incomplete, resolve to none.
 */
async function resolveNamedObjectId(
  scope: TeamScope,
  query: string,
  searched: ObjectCandidate[],
  limit: number,
  failures: WorkspaceContextAdapterFailure[],
): Promise<string | undefined> {
  const phrase = normalizedPhrase(query);
  if (!phrase) return undefined;
  // The caller's search is truncated to its result limit; a full page may hide
  // a second object with the same name.
  const candidates =
    searched.length < limit ? searched : await discoverNameCandidates(scope, query, failures);
  if (!candidates) return undefined;
  const words = phrase.split(' ');
  // Search deletes apostrophes, so a search for "What's New" (`whats new`)
  // cannot see names that normalize to `what s new`. Look the split words up
  // instead: they find every such name, so the equality check stays complete.
  const exactPool =
    objectSearchPhrase(query) === phrase
      ? candidates
      : await discoverNameCandidates(scope, phrase, failures);
  if (exactPool) {
    const exact = new Set(
      exactPool.filter((object) => objectNames(object).includes(phrase)).map(({ id }) => id),
    );
    if (exact.size > 0) return exact.size === 1 ? [...exact][0] : undefined;
  }

  // Object search ANDs every token, so a natural question rarely matches the
  // whole text. Look names up by their distinctive words instead.
  const lookups = new Set(words.filter(isDistinctiveWord));
  // A name with no distinctive word ("AC DC") is never found by a word lookup.
  // Each such name holds a short non-stopword word next to another
  // non-distinctive word, so look up those adjacent pairs too.
  words.forEach((word, index) => {
    if (isDistinctiveWord(word) || OBJECT_NAME_STOPWORDS.has(word)) return;
    const before = words[index - 1];
    const after = words[index + 1];
    if (before !== undefined && !isDistinctiveWord(before)) lookups.add(`${before} ${word}`);
    if (after !== undefined && !isDistinctiveWord(after)) lookups.add(`${word} ${after}`);
  });
  // Uniqueness needs every name looked up: an unsearched word could name a
  // second object, so a question too long to search fully resolves nothing.
  if (words.length > 1 && lookups.size > MAX_NAME_TOKEN_SEARCHES) return undefined;
  const lookupResults =
    words.length > 1
      ? await Promise.all(
          [...lookups].map((lookup) => discoverNameCandidates(scope, lookup, failures)),
        )
      : [];
  const tokenCandidates: ObjectCandidate[] = [];
  for (const result of lookupResults) {
    if (!result) return undefined;
    tokenCandidates.push(...result);
  }
  // Every place each object's names occur in the question.
  const matches = new Map<string, [number, number][]>();
  for (const object of [...candidates, ...tokenCandidates]) {
    for (const name of distinctiveNames(object)) {
      const spans = nameSpans(words, name);
      if (spans.length > 0) matches.set(object.id, [...(matches.get(object.id) ?? []), ...spans]);
    }
  }
  // "Acme Corp" in the question also contains "Acme"; the longer name is the
  // one asked about. A shorter name is dropped only when every occurrence sits
  // inside a longer match, so "Acme and Acme Corp" keeps both. Anything else
  // left over is ambiguous.
  const named = [...matches].filter(
    ([id, spans]) =>
      !spans.every(([start, end]) =>
        [...matches].some(
          ([otherId, otherSpans]) =>
            otherId !== id &&
            otherSpans.some(
              ([otherStart, otherEnd]) =>
                otherStart <= start && end <= otherEnd && otherEnd - otherStart > end - start,
            ),
        ),
      ),
  );
  return named.length === 1 ? named[0]?.[0] : undefined;
}

export async function retrieveWorkspaceContext(
  scope: TeamScope,
  input: RetrieveWorkspaceContextInput,
  executionContext: RetrievalExecutionContext = {},
): Promise<WorkspaceContextResult> {
  const currentDate = executionContext.currentDate ?? new Date();
  const query = input.query.trim();
  const recipe = input.recipe === 'auto' || !input.recipe ? classifyRecipe(query) : input.recipe;
  const limit = Math.min(Math.max(input.limit ?? 5, 1), 10);
  const includeDocuments =
    input.includeDocuments === true ||
    (input.includeDocuments !== false &&
      (recipe === 'document_knowledge' || recipe === 'object_profile' || recipe === 'task_status'));
  const includeCalendar = input.includeCalendar === true || recipe === 'calendar';
  const routes =
    recipe === 'product_guide' ? searchAppGuide(query, limit) : searchAppGuide(query, 2);
  const adapterFailures: WorkspaceContextAdapterFailure[] = [];
  const retrieval: {
    timeline: SearchRankingSummary | null;
    documents: SearchRankingSummary | null;
  } = { timeline: null, documents: null };

  const objectCandidates = input.objectId
    ? []
    : await recoverAdapter(
        adapterFailures,
        'object_search',
        scope.objects.searchObjects({ query, limit, archived: false }),
        [],
      );
  const primaryObjectId =
    input.objectId ??
    (await resolveNamedObjectId(scope, query, objectCandidates, limit, adapterFailures));

  const [objectDetail, entityProfile, notes, events, boardContext, documents, calendarEvents] =
    await Promise.all([
      primaryObjectId
        ? recoverAdapter(
            adapterFailures,
            'object_detail',
            scope.objects.getObject(primaryObjectId),
            null,
          )
        : null,
      primaryObjectId
        ? recoverAdapter(
            adapterFailures,
            'entity_profile',
            scope.timeline.getEntity(primaryObjectId, { factLimit: 12, coOccurringLimit: 8 }),
            null,
          )
        : null,
      primaryObjectId
        ? recoverAdapter(
            adapterFailures,
            'notes',
            scope.timeline.searchObjectNotes({ query, objectId: primaryObjectId, limit }),
            [],
          )
        : recoverAdapter(
            adapterFailures,
            'notes',
            scope.timeline.searchObjectNotes({ query, limit: Math.min(limit, 5) }),
            [],
          ),
      recoverAdapter(
        adapterFailures,
        'timeline_events',
        scope.timeline.searchEvents({
          ranking: input.ranking,
          onRanking: (value) => {
            retrieval.timeline = value;
          },
          rankingNow: currentDate,
          query,
          ...(primaryObjectId ? { entityIds: [primaryObjectId] } : {}),
          limit: Math.min(limit, 8),
        }),
        [],
      ),
      primaryObjectId
        ? recoverAdapter(
            adapterFailures,
            'boards',
            scope.boards.listObjectBoardContext(primaryObjectId),
            [],
          )
        : [],
      includeDocuments
        ? recoverAdapter(
            adapterFailures,
            'documents',
            scope.documents.searchDocumentChunks({
              query,
              onRanking: (value) => {
                retrieval.documents = value;
              },
              ranking: input.ranking,
              rankingNow: currentDate,
              limit: Math.min(limit, 5),
            }),
            [],
          )
        : [],
      includeCalendar
        ? recoverAdapter(
            adapterFailures,
            'calendar',
            scope.calendar.listCalendarEvents({
              from: new Date(currentDate.getTime() - 14 * MILLIS_PER_DAY),
              to: new Date(currentDate.getTime() + 30 * MILLIS_PER_DAY),
              limit: Math.min(limit, 10),
            }),
            [],
          )
        : [],
    ]);

  const objectDetailSummary = objectDetail?.summary?.summary
    ? {
        overview: objectDetail.summary.summary.overview,
        current_state: objectDetail.summary.summary.currentState.map((item) => ({
          label: item.label,
          text: item.text,
          citations: item.sourceRefs.flatMap(summarySourceRefCitationForChat),
        })),
        source_citations: objectDetail.summary.sourceRefs.flatMap(summarySourceRefCitationForChat),
        updated_at: objectDetail.summary.generatedAt?.toISOString() ?? null,
      }
    : null;
  const evidenceEventIds = [
    ...new Set([
      ...events.map((event) => event.eventId),
      ...documents.flatMap((doc) =>
        [doc.sourceEvidenceEventId].filter((id): id is string => Boolean(id)),
      ),
    ]),
  ];
  let evidencePack: WorkspaceContextResult['evidencePack'] = null;
  if (evidenceEventIds.length > 0) {
    try {
      const members = await scope.timeline.listMembers();
      const conversation = await expandEvidenceConversations(scope, evidenceEventIds);
      adapterFailures.push(...conversation.adapterFailures);
      const pack = await buildEvidencePack(scope, {
        purpose: 'answer',
        anchorRawEventIds: evidenceEventIds,
        semanticRawEventIds: evidenceEventIds,
        coreRawEventIds: conversation.eventIds,
      });
      evidencePack = {
        status: 'complete',
        version: pack.version,
        policyVersion: pack.policyVersion,
        fingerprint: pack.fingerprint,
        items: pack.items.map((item) => ({
          rawEventId: item.rawEventId,
          citation: artifactRefCitation({ kind: 'timeline_event', id: item.rawEventId }),
          surface:
            fenceExternalContent(item.surface, {
              source: 'evidence-pack-surface',
              eventId: item.rawEventId,
            }) ?? '',
          source: item.source,
          role: item.role,
          occurredAt: item.occurredAt.toISOString(),
          senderContext: evidenceSourceContextForPrompt(
            item.source,
            item.sourceMetadata,
            item.authorUserId,
            members,
            item.rawEventId,
          ),
          snippet:
            fenceExternalContent(item.contentText, {
              source: item.source,
              eventId: item.rawEventId,
            }) ?? '',
          relationshipSignals: item.relationshipSignals,
        })),
        metrics: { ...pack.metrics, truncated: pack.metrics.truncated || conversation.truncated },
      };
    } catch (error) {
      const errorReason = error instanceof Error ? error.name : 'evidence_pack_failure';
      adapterFailures.push({ adapter: 'evidence_pack', errorReason });
      evidencePack = { status: 'failed', errorReason };
    }
  }
  const relatedWork = (objectDetail?.connectedWork.timelineEvents ?? []).map((event) => ({
    citation: artifactRefCitation({ kind: 'timeline_event', id: event.id }),
    reason: fenceExternalContent(event.reason ?? 'Related evidence', {
      source: 'relationship',
      eventId: event.id,
    }),
    excerpt: fenceExternalContent((event.contentText ?? '').slice(0, 500), {
      source: event.source,
      eventId: event.id,
    }),
    start_ms: event.startMs,
    occurred_at: event.occurredAt,
  }));
  const objects = [
    ...objectCandidates.map((object) => ({
      id: object.id,
      citation: objectCitation(object.type, object.id),
      name: object.canonicalName,
      type: object.type,
      status: object.status,
      stage: object.stage,
      due_at: object.dueAt?.toISOString() ?? null,
      ...(objectDetail?.id === object.id
        ? { summary: objectDetailSummary, related_work: relatedWork }
        : {}),
    })),
    ...(objectDetail && !objectCandidates.some((object) => object.id === objectDetail.id)
      ? [
          {
            id: objectDetail.id,
            citation: objectCitation(objectDetail.type, objectDetail.id),
            name: objectDetail.canonicalName,
            type: objectDetail.type,
            status: objectDetail.status,
            stage: objectDetail.stage,
            due_at: objectDetail.dueAt?.toISOString() ?? null,
            summary: objectDetailSummary,
            related_work: relatedWork,
          },
        ]
      : []),
  ];

  const facts =
    entityProfile?.facts.slice(0, 12).map((fact) => ({
      fact_id: fact.id,
      statement: fact.statement,
      confidence: fact.confidence,
      event_citation: artifactRefCitation({ kind: 'timeline_event', id: fact.rawEventId }),
    })) ?? [];

  const result: WorkspaceContextResult = {
    queriedObjects: !input.objectId || Boolean(primaryObjectId),
    queriedBoards: Boolean(primaryObjectId),
    queriedDocuments: includeDocuments,
    queriedCalendar: includeCalendar,
    retrieval,
    conflictContext: await enrichEvidenceContext(scope, {
      includeConversation: false,
      objectIds: primaryObjectId ? [primaryObjectId] : [],
      eventIds: evidenceEventIds,
    }),
    recipe,
    query,
    refs: [],
    objects,
    notes: notes.map((note) => ({
      note_id: note.noteId,
      citation: artifactRefCitation({ kind: 'object_note', id: note.noteId }),
      object_id: note.objectId,
      object_citation: artifactRefCitation({ kind: 'object', id: note.objectId }),
      body: note.body,
      score: note.score,
    })),
    events: [
      ...events.map((event) => ({
        event_id: event.eventId,
        citation: artifactRefCitation({ kind: 'timeline_event', id: event.eventId }),
        source: event.source,
        sender: event.sender,
        resolved_sender_object: event.resolvedSenderObject,
        sender_resolution_status: event.senderResolutionStatus,
        occurred_at: event.occurredAt,
        score: event.score,
        ranking: event.ranking,
        snippet: event.snippet,
        artifact_cluster: event.artifactCluster
          ? {
              id: event.artifactCluster.id,
              type: event.artifactCluster.artifactType,
              name: event.artifactCluster.canonicalName,
              status: event.artifactCluster.status,
              related_evidence: event.artifactCluster.relatedEvidence.map((evidence) => ({
                event_citation: evidence.rawEventId
                  ? artifactRefCitation({ kind: 'timeline_event', id: evidence.rawEventId })
                  : null,
                provider: evidence.provider,
                external_object_id: evidence.externalObjectId,
                role: evidence.role,
                strength: evidence.strength,
                authoritative: evidence.authoritative,
                occurred_at: evidence.occurredAt,
                snippet: evidence.snippet,
              })),
            }
          : null,
      })),
      ...facts,
    ],
    tasks:
      objectDetail?.openTasks.slice(0, 10).map((task) => ({
        id: task.id,
        citation: artifactRefCitation({ kind: 'task', id: task.id }),
        name: task.canonicalName,
        status: task.status,
        due_at: task.dueAt?.toISOString() ?? null,
      })) ?? [],
    boards: boardContext.slice(0, 10).map((board) => ({
      board_id: board.boardId,
      board_citation: artifactRefCitation({ kind: 'board', id: board.boardId }),
      board_name: board.boardName,
      item_id: board.itemId,
      item_citation: artifactRefCitation({ kind: 'board_item', id: board.itemId }),
      lane_name: board.laneName,
      next_due_at: board.dueAt?.toISOString() ?? null,
      priority: board.priority,
    })),
    calendarEvents: calendarEvents.map((event) => ({
      id: event.id,
      citation: artifactRefCitation({ kind: 'calendar_event', id: event.id }),
      title: event.title,
      start_at: event.startAt.toISOString(),
      end_at: event.endAt.toISOString(),
      redacted: event.redacted,
    })),
    documents: documents.map((doc) => ({
      document_id: doc.documentId,
      chunk_id: doc.documentChunkId,
      citation: artifactRefCitation({
        kind: 'document_chunk',
        id: doc.documentChunkId,
        documentId: doc.documentId,
        version: doc.version,
        chunkId: doc.documentChunkId,
      }),
      document_name: doc.documentName,
      snippet: doc.summary ?? doc.text.slice(0, 500),
      score: doc.score,
      ranking: doc.ranking,
    })),
    routes: routes.map((route) => ({
      route_id: route.id,
      citation: route.citation,
      title: route.title,
      href: route.href,
      guide: route.guide,
      minimum_role: route.minRole,
      score: route.score,
    })),
    adapterFailures: adapterFailures.sort((left, right) =>
      left.adapter.localeCompare(right.adapter),
    ),
    evidencePack,
  };
  result.refs = collectRefs(result);
  return result;
}

function classifyRecipe(query: string): Exclude<RetrievalRecipe, 'auto'> {
  const q = query.toLowerCase();
  if (/\b(where|how do i|how can i|invite|settings|guide|use timeline)\b/.test(q)) {
    return 'product_guide';
  }
  if (
    /\b(what happened|who said|what did|where did|timeline|events?|activity|mentioned|mentioned by|log|history|recent)\b/.test(
      q,
    )
  ) {
    return 'timeline_evidence';
  }
  if (/\b(calendar|schedule|meeting|tomorrow|today|week)\b/.test(q)) return 'calendar';
  if (/\b(board|kanban|lane|pipeline)\b/.test(q)) return 'board_state';
  if (/\b(task|follow[- ]?up|todo|blocked|due)\b/.test(q)) return 'task_status';
  if (/\b(document|file|contract|pdf|doc)\b/.test(q)) return 'document_knowledge';
  if (UUID_RE.test(query)) return 'object_profile';
  return 'object_profile';
}

function objectCitation(type: string, id: string): string {
  return artifactRefCitation({
    kind: type === 'task' || type === 'follow_up' ? 'task' : 'object',
    id,
  });
}

function collectRefs(result: Omit<WorkspaceContextResult, 'refs'>): string[] {
  const refs = new Set<string>();
  const evidencePackItems =
    result.evidencePack?.status === 'complete' ? result.evidencePack.items : [];
  for (const group of [
    evidencePackItems,
    result.objects,
    result.notes,
    result.events,
    result.tasks,
    result.boards,
    result.calendarEvents,
    result.documents,
    result.routes,
  ]) {
    for (const item of group as Record<string, unknown>[]) {
      collectRefsFromValue(item, refs);
    }
  }
  return [...refs].slice(0, 50);
}

function collectRefsFromValue(value: unknown, refs: Set<string>): void {
  if (typeof value === 'string') {
    if (isExactSupportedCitation(value)) refs.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectRefsFromValue(item, refs);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const nested of Object.values(value)) collectRefsFromValue(nested, refs);
}

function summarySourceRefCitationForChat(ref: ObjectSummarySourceRef): string[] {
  return ref.kind === 'field' ? [] : [sourceRefCitation(ref)];
}

function isExactSupportedCitation(value: string): boolean {
  const parts = parseCitations(value);
  return parts.length === 1 && parts[0]?.type !== 'text';
}
