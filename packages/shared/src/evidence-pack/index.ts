import { createHash } from 'node:crypto';

import { fenceExternalContent } from '#src/llm/external-content.js';
import { recordFromUnknown } from '#src/objects/row.js';
import type { SourceRef, VisibilityEnvelope } from '#src/reconciliation/core.js';
import { suggestionDedupeKey } from '#src/suggestions/dedupe-key.js';
import type { SearchEventArtifactClusterEvidence, TeamScope } from '#src/team-scope.js';
import {
  agentAttribution,
  agentCaptureFromEvent,
  agentLabel,
} from '#src/timeline/agent-capture.js';
import {
  emailEnvelopeAddress,
  emailSenderAddress,
  emailSenderLabel,
  telegramHandle,
} from '#src/timeline/sender-identity.js';
import { intersectVisibilityEnvelopes } from '#src/visibility.js';

export const EVIDENCE_PACK_VERSION = 'evidence-pack-v1';

export type EvidencePackPurpose = 'proposal' | 'answer';
export type EvidencePackRole = 'core' | 'supporting';
export type EvidencePackErrorCode =
  'missing_anchor' | 'inaccessible_anchor' | 'candidate_failure' | 'empty_audience';

export interface EvidencePackPolicy {
  version: string;
  purpose: EvidencePackPurpose;
  maxCoreEvents: number;
  maxSupportingEvents: number;
  maxSupportingEventsPerSurface: number;
  maxCandidates: number;
  maxEstimatedTokens: number;
  requireTeamVisibility: boolean;
}

export const EVIDENCE_PACK_POLICIES: Record<EvidencePackPurpose, EvidencePackPolicy> = {
  proposal: {
    version: 'proposal-v1',
    purpose: 'proposal',
    maxCoreEvents: 24,
    maxSupportingEvents: 8,
    maxSupportingEventsPerSurface: 4,
    maxCandidates: 500,
    maxEstimatedTokens: 6_000,
    requireTeamVisibility: true,
  },
  answer: {
    version: 'answer-v1',
    purpose: 'answer',
    maxCoreEvents: 24,
    maxSupportingEvents: 20,
    maxSupportingEventsPerSurface: 8,
    maxCandidates: 500,
    maxEstimatedTokens: 8_000,
    requireTeamVisibility: false,
  },
};

export interface EvidenceRelationshipSignal {
  kind:
    | 'anchor'
    | 'conversation_core'
    | 'work_reference'
    | 'artifact_association'
    | 'semantic_retrieval';
  strength: 'hard' | 'human' | 'provider' | 'structured' | 'semantic';
  reason?: string;
  clusterId?: string;
  authoritative?: boolean;
}

/** The document chunk a row quotes; its raw event is the document's lifecycle event. */
export interface EvidencePackDocumentChunk {
  documentId: string;
  documentVersionId: string;
  chunkId: string;
}

export interface EvidencePackItem {
  /** The id a consumer cites: the raw event id, or the chunk id for a document chunk row. */
  id: string;
  rawEventId: string;
  document?: EvidencePackDocumentChunk;
  surfaceKey: string;
  surface: string;
  source: string;
  role: EvidencePackRole;
  contentText: string;
  contentFingerprint: string;
  occurredAt: Date;
  authorUserId: string | null;
  sourceMetadata: unknown;
  relationshipSignals: EvidenceRelationshipSignal[];
  sourceRefs: SourceRef[];
  rank: number;
  rankReasons: string[];
  visibility: VisibilityEnvelope;
  truncated: boolean;
  truncationReason: 'content_limit' | null;
}

export interface EvidencePackMetrics {
  candidateCount: number;
  selectedCount: number;
  surfaceCount: number;
  estimatedTokens: number;
  truncated: boolean;
  omissionReasons: Record<string, number>;
  buildDurationMs: number;
}

export interface EvidencePack {
  version: string;
  policyVersion: string;
  fingerprint: string;
  purpose: EvidencePackPurpose;
  audience: VisibilityEnvelope;
  items: EvidencePackItem[];
  metrics: EvidencePackMetrics;
}

export interface BuildEvidencePackInput {
  objectId?: string;
  purpose: EvidencePackPurpose;
  anchorRawEventIds: string[];
  coreRawEventIds?: string[];
  semanticRawEventIds?: string[];
  /**
   * Text that is not an event of its own, such as an uploaded document chunk. Each chunk
   * replaces the text row of the core event that carries it and inherits its visibility.
   */
  documentChunks?: (EvidencePackDocumentChunk & { rawEventId: string; text: string })[];
}

export class EvidencePackError extends Error {
  readonly code: EvidencePackErrorCode;
  constructor(code: EvidencePackErrorCode, message: string) {
    super(message);
    this.name = 'EvidencePackError';
    this.code = code;
  }
}

function metadataString(value: unknown, key: string): string | null {
  const field = recordFromUnknown(value)[key];
  return typeof field === 'string' && field.trim() ? field.trim() : null;
}

/** `email` names the original sender; `envelopeEmail` is who actually delivered the message. */
export function emailEvidenceSender(sourceMetadata: unknown) {
  return {
    name: emailSenderLabel(sourceMetadata),
    email: emailSenderAddress(sourceMetadata),
    envelopeEmail: emailEnvelopeAddress(sourceMetadata),
  };
}

export function evidenceSourceContextForPrompt(
  source: string,
  sourceMetadata: unknown,
  authorUserId: string | null,
  members: readonly { userId: string; name: string | null; email: string | null }[],
  eventId: string,
): string {
  const metadata = recordFromUnknown(sourceMetadata);
  let senderName: string | null = null;
  let senderHandle: string | null = null;
  let conversationName: string | null = null;

  if (source === 'telegram') {
    senderName = metadataString(metadata, 'tg_sender_name');
    const username = metadataString(metadata, 'tg_username');
    senderHandle = username ? telegramHandle(username) : null;
    conversationName =
      metadataString(metadata, 'tg_chat_title') ?? metadataString(metadata, 'tg_chat_id');
  } else if (source === 'slack') {
    senderName = metadataString(metadata, 'slack_sender_name');
    senderHandle = metadataString(metadata, 'slack_sender_id');
    conversationName =
      metadataString(metadata, 'slack_channel_name') ??
      metadataString(metadata, 'slack_channel_id');
  } else if (source === 'email') {
    const sender = emailEvidenceSender(metadata);
    senderName = sender.name;
    senderHandle = sender.email;
    conversationName = metadataString(metadata, 'subject');
  } else if (source === 'integration') {
    const actor = recordFromUnknown(metadata.actor);
    const github = recordFromUnknown(metadata.github);
    senderName =
      metadataString(actor, 'name') ??
      metadataString(actor, 'externalId') ??
      metadataString(github, 'login');
    const handle =
      metadataString(actor, 'externalId') ??
      metadataString(actor, 'login') ??
      metadataString(github, 'login');
    senderHandle = handle ? `@${handle.replace(/^@/, '')}` : null;
    conversationName =
      metadataString(github, 'repo') ??
      metadataString(metadata, 'external_object_id') ??
      metadataString(metadata, 'provider');
  } else {
    const agent = agentCaptureFromEvent({ source, sourceMetadata });
    if (agent) senderName = agentAttribution(agent.identity);
  }

  const member = authorUserId
    ? members.find((candidate) => candidate.userId === authorUserId)
    : undefined;
  const verifiedMember = source === 'integration' ? undefined : member;
  return (
    fenceExternalContent(
      JSON.stringify({
        source,
        senderName,
        senderHandle,
        conversationName,
        timelineAuthorUserId: authorUserId,
        verifiedTimelineMemberId: verifiedMember?.userId ?? null,
        verifiedTimelineMemberName: verifiedMember?.name ?? null,
        verifiedTimelineMemberEmail: verifiedMember?.email ?? null,
      }),
      { source: 'raw-event-source-context', eventId },
    ) ?? ''
  );
}

export function evidenceSurface(source: string, sourceMetadata: unknown): string {
  if (source === 'ingest_webhook') {
    const agent = agentCaptureFromEvent({ source, sourceMetadata });
    if (agent) return agentLabel(agent.identity);
    return metadataString(sourceMetadata, 'ingest_webhook_name') ?? 'Ingest webhook';
  }
  if (source === 'integration') {
    return metadataString(sourceMetadata, 'provider') ?? 'Integration';
  }
  const labels: Record<string, string> = {
    slack: 'Slack',
    telegram: 'Telegram',
    email: 'Email',
    meeting: 'Meetings',
    document: 'Documents',
    calendar: 'Calendar',
    web: 'Timeline',
    system: 'Timeline system',
  };
  return labels[source] ?? source;
}

function evidenceSurfaceKey(source: string, sourceMetadata: unknown): string {
  if (source === 'ingest_webhook') {
    const webhookId = metadataString(sourceMetadata, 'ingest_webhook_id');
    if (webhookId) return `ingest_webhook:${webhookId}`;
    return 'ingest_webhook:legacy';
  }
  if (source === 'integration') {
    return `integration:${metadataString(sourceMetadata, 'provider') ?? 'unknown'}`;
  }
  return source;
}

function evidenceVisibility(event: {
  visibility: VisibilityEnvelope['visibility'];
  visibilityOwnerUserId: string | null;
  visibilityUserIds: string[] | null;
  authorUserId: string | null;
}): VisibilityEnvelope {
  if (event.visibility !== 'private') {
    return {
      visibility: event.visibility,
      visibilityOwnerUserId: null,
      visibilityUserIds: event.visibility === 'specific_users' ? event.visibilityUserIds : null,
    };
  }
  const allowedUserIds = [
    ...new Set(
      [event.visibilityOwnerUserId, event.authorUserId].filter((id): id is string => !!id),
    ),
  ].sort();
  if (allowedUserIds.length <= 1) {
    return {
      visibility: 'private',
      visibilityOwnerUserId: allowedUserIds[0] ?? null,
      visibilityUserIds: null,
    };
  }
  return {
    visibility: 'specific_users',
    visibilityOwnerUserId: null,
    visibilityUserIds: allowedUserIds,
  };
}

function strengthRank(strength: string): number {
  return { human: 5, hard: 4, provider: 3, structured: 2, semantic: 0 }[strength] ?? 1;
}

function candidateSignal(
  evidence: SearchEventArtifactClusterEvidence,
  clusterId: string,
): EvidenceRelationshipSignal | null {
  if (
    !evidence.rawEventId ||
    evidence.strength === 'semantic' ||
    evidence.associationSource === 'model_candidate'
  ) {
    return null;
  }
  const strength = ['hard', 'human', 'provider', 'structured'].includes(evidence.strength)
    ? (evidence.strength as EvidenceRelationshipSignal['strength'])
    : 'structured';
  return {
    kind: 'artifact_association',
    strength,
    clusterId,
    authoritative: evidence.authoritative,
  };
}

function canonicalRelationshipSignals(
  signals: readonly EvidenceRelationshipSignal[],
): EvidenceRelationshipSignal[] {
  const byKey = new Map<string, EvidenceRelationshipSignal>();
  for (const signal of signals) {
    const key = JSON.stringify([
      signal.kind,
      signal.strength,
      signal.clusterId ?? null,
      signal.authoritative ?? null,
      signal.reason ?? null,
    ]);
    byKey.set(key, signal);
  }
  return [...byKey.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, signal]) => signal);
}

function audienceFor(items: EvidencePackItem[]): VisibilityEnvelope {
  try {
    return intersectVisibilityEnvelopes(items.map((item) => item.visibility));
  } catch {
    throw new EvidencePackError('empty_audience', 'selected evidence has no common audience');
  }
}

function fingerprintFor(pack: Omit<EvidencePack, 'fingerprint'>): string {
  const stable = JSON.stringify({
    version: pack.version,
    policyVersion: pack.policyVersion,
    purpose: pack.purpose,
    audience: pack.audience,
    items: pack.items.map((item) => ({
      id: item.id === item.rawEventId ? undefined : item.id,
      document: item.document,
      rawEventId: item.rawEventId,
      role: item.role,
      surfaceKey: item.surfaceKey,
      surface: item.surface,
      contentFingerprint: item.contentFingerprint,
      occurredAt: item.occurredAt.toISOString(),
      signals: canonicalRelationshipSignals(item.relationshipSignals),
      truncated: item.truncated,
      truncationReason: item.truncationReason,
    })),
  });
  return createHash('sha256').update(stable).digest('hex');
}

export async function buildEvidencePack(
  scope: TeamScope,
  input: BuildEvidencePackInput,
): Promise<EvidencePack> {
  const startedAt = performance.now();
  const policy = EVIDENCE_PACK_POLICIES[input.purpose];
  const anchors = [...new Set(input.anchorRawEventIds)];
  if (anchors.length === 0) {
    throw new EvidencePackError('missing_anchor', 'at least one evidence anchor is required');
  }
  const coreIds = [...new Set([...anchors, ...(input.coreRawEventIds ?? [])])].slice(
    0,
    policy.maxCoreEvents,
  );
  const hydratedCoreEvents = await scope.timeline.getEventsByIds(coreIds);
  if (hydratedCoreEvents.length !== coreIds.length) {
    throw new EvidencePackError(
      'inaccessible_anchor',
      'required evidence anchors are missing or inaccessible',
    );
  }
  if (
    policy.requireTeamVisibility &&
    hydratedCoreEvents.some((event) => event.visibility !== 'team')
  ) {
    throw new EvidencePackError(
      'inaccessible_anchor',
      'required evidence anchors are missing or inaccessible',
    );
  }
  const coreEventById = new Map(hydratedCoreEvents.map((event) => [event.id, event] as const));
  const coreEvents = coreIds.flatMap((id) => {
    const event = coreEventById.get(id);
    return event ? [event] : [];
  });
  if (coreEvents.some((event) => !event.contentText?.trim())) {
    throw new EvidencePackError(
      'inaccessible_anchor',
      'required evidence anchors are missing or inaccessible',
    );
  }
  const chunksByEvent = new Map<string, NonNullable<BuildEvidencePackInput['documentChunks']>>();
  for (const chunk of input.documentChunks ?? []) {
    if (!coreEventById.has(chunk.rawEventId) || !chunk.text.trim()) {
      throw new EvidencePackError('missing_anchor', 'document chunk evidence has no core carrier');
    }
    chunksByEvent.set(chunk.rawEventId, [...(chunksByEvent.get(chunk.rawEventId) ?? []), chunk]);
  }

  const clusterDiscovery = await scope.timeline.listEvidencePackArtifactClusters(
    coreIds,
    policy.maxCandidates,
  );
  const clusters = clusterDiscovery.clusters;
  const relatedSignals = new Map<string, EvidenceRelationshipSignal[]>();
  for (const reference of await scope.timeline.relatedWork(
    coreIds,
    policy.requireTeamVisibility,
    input.objectId,
  )) {
    if (!coreIds.includes(reference.id))
      relatedSignals.set(reference.id, [
        { kind: 'work_reference', strength: 'structured', reason: reference.reason },
      ]);
  }
  for (const cluster of Object.values(clusters)) {
    for (const evidence of cluster.relatedEvidence) {
      const signal = candidateSignal(evidence, cluster.id);
      if (!signal || coreIds.includes(evidence.rawEventId ?? '')) continue;
      const signals = relatedSignals.get(evidence.rawEventId ?? '') ?? [];
      signals.push(signal);
      relatedSignals.set(evidence.rawEventId ?? '', signals);
    }
  }
  const semanticSet = new Set(input.purpose === 'answer' ? (input.semanticRawEventIds ?? []) : []);
  const semanticScores = new Map<string, number>();
  if (input.purpose === 'proposal' && relatedSignals.size > 0) {
    const storedRelevance = await scope.timeline.rankEvidencePackSupportByStoredVectors(anchors, [
      ...relatedSignals.keys(),
    ]);
    for (const { rawEventId, score } of storedRelevance) {
      if (!relatedSignals.has(rawEventId)) continue;
      semanticSet.add(rawEventId);
      semanticScores.set(rawEventId, score);
    }
  }
  for (const rawEventId of semanticSet) {
    if (coreIds.includes(rawEventId)) continue;
    const signals = relatedSignals.get(rawEventId) ?? [];
    signals.push({ kind: 'semantic_retrieval', strength: 'semantic' });
    relatedSignals.set(rawEventId, signals);
  }
  const supportingIds = [...relatedSignals.keys()].slice(0, policy.maxCandidates);
  const hydratedSupportingEvents = await scope.timeline.getEventsByIds(supportingIds);
  const supportingEvents = policy.requireTeamVisibility
    ? hydratedSupportingEvents.filter((event) => event.visibility === 'team')
    : hydratedSupportingEvents;
  const excludedByVisibility = hydratedSupportingEvents.length - supportingEvents.length;
  const coreSet = new Set(coreIds);
  const anchorSet = new Set(anchors);
  const coreRowCount = coreEvents.reduce(
    (count, event) => count + (chunksByEvent.get(event.id)?.length ?? 1),
    0,
  );
  const maxCoreChars = Math.max(
    200,
    Math.floor((policy.maxEstimatedTokens * 4) / Math.max(coreRowCount, 1)),
  );
  const events = [...coreEvents, ...supportingEvents].filter(
    (event, index, all) => all.findIndex((candidate) => candidate.id === event.id) === index,
  );

  const emptySupportingCount = supportingEvents.filter(
    (event) => !event.contentText?.trim(),
  ).length;
  const rawItems = events.flatMap((event) => {
    const core = coreSet.has(event.id);
    const chunks = core ? chunksByEvent.get(event.id) : undefined;
    const rows = chunks
      ? chunks.map(({ rawEventId: _carrier, text, ...document }) => ({
          id: document.chunkId,
          text,
          document,
        }))
      : [{ id: event.id, text: event.contentText ?? '', document: undefined }];
    return rows.flatMap((row) => {
      const originalContent = row.text.trim();
      if (!originalContent) return [];
      const maxChars = core ? Math.min(4_000, maxCoreChars) : 1_000;
      const contentText = originalContent.slice(0, maxChars);
      const relationshipSignals: EvidenceRelationshipSignal[] = core
        ? [
            anchorSet.has(event.id)
              ? { kind: 'anchor', strength: 'hard' }
              : { kind: 'conversation_core', strength: 'hard' },
            ...(semanticSet.has(event.id)
              ? [{ kind: 'semantic_retrieval' as const, strength: 'semantic' as const }]
              : []),
          ]
        : canonicalRelationshipSignals(relatedSignals.get(event.id) ?? []);
      const truncated = contentText.length < originalContent.length;
      return [
        {
          id: row.id,
          rawEventId: event.id,
          ...(row.document ? { document: row.document } : {}),
          surfaceKey: evidenceSurfaceKey(event.source, event.sourceMetadata),
          surface: evidenceSurface(event.source, event.sourceMetadata),
          source: event.source,
          role: core ? ('core' as const) : ('supporting' as const),
          contentText,
          contentFingerprint: suggestionDedupeKey({
            contentText: originalContent,
            occurredAt: event.occurredAt.toISOString(),
          }),
          occurredAt: event.occurredAt,
          authorUserId: event.authorUserId,
          sourceMetadata: event.sourceMetadata,
          relationshipSignals,
          sourceRefs: [{ source: event.source, rawEventId: event.id }],
          rank: 0,
          rankReasons: core
            ? ['protected_core']
            : [
                relationshipSignals.some((signal) => signal.kind === 'work_reference')
                  ? 'explicit_work_reference'
                  : 'direct_artifact_relationship',
                ...(relationshipSignals.some((signal) => signal.authoritative)
                  ? ['authoritative_source']
                  : []),
              ],
          visibility: evidenceVisibility(event),
          truncated,
          truncationReason: truncated ? 'content_limit' : null,
        } satisfies EvidencePackItem,
      ];
    });
  });

  const coreItems = rawItems.filter((item) => item.role === 'core');
  const supporting = rawItems.filter((item) => item.role === 'supporting');
  const compareSupporting = (
    a: EvidencePackItem,
    b: EvidencePackItem,
    selectedSurfaces: ReadonlySet<string>,
  ) => {
    const aSignal = Math.max(
      ...a.relationshipSignals.map((signal) => strengthRank(signal.strength)),
    );
    const bSignal = Math.max(
      ...b.relationshipSignals.map((signal) => strengthRank(signal.strength)),
    );
    const authority =
      Number(b.relationshipSignals.some((signal) => signal.authoritative)) -
      Number(a.relationshipSignals.some((signal) => signal.authoritative));
    const diversity =
      Number(!selectedSurfaces.has(b.surfaceKey)) - Number(!selectedSurfaces.has(a.surfaceKey));
    const semantic =
      (semanticScores.get(b.rawEventId) ??
        Number(b.relationshipSignals.some((signal) => signal.kind === 'semantic_retrieval'))) -
      (semanticScores.get(a.rawEventId) ??
        Number(a.relationshipSignals.some((signal) => signal.kind === 'semantic_retrieval')));
    return (
      bSignal - aSignal ||
      authority ||
      b.occurredAt.getTime() - a.occurredAt.getTime() ||
      diversity ||
      semantic ||
      a.rawEventId.localeCompare(b.rawEventId)
    );
  };
  const perSurface = new Map<string, number>();
  const selectedSupporting: EvidencePackItem[] = [];
  const remaining = [...supporting];
  let estimatedTokens = coreItems.reduce(
    (total, item) => total + Math.ceil(item.contentText.length / 4),
    0,
  );
  let tokenBudgetOmissionCount = 0;
  while (remaining.length > 0 && selectedSupporting.length < policy.maxSupportingEvents) {
    const selectedSurfaces = new Set(perSurface.keys());
    remaining.sort((a, b) => compareSupporting(a, b, selectedSurfaces));
    const eligibleIndex = remaining.findIndex(
      (item) => (perSurface.get(item.surfaceKey) ?? 0) < policy.maxSupportingEventsPerSurface,
    );
    if (eligibleIndex < 0) break;
    const [item] = remaining.splice(eligibleIndex, 1);
    if (!item) break;
    const itemTokens = Math.ceil(item.contentText.length / 4);
    if (estimatedTokens + itemTokens > policy.maxEstimatedTokens) {
      tokenBudgetOmissionCount += 1;
      continue;
    }
    const count = perSurface.get(item.surfaceKey) ?? 0;
    selectedSupporting.push({
      ...item,
      rankReasons: [
        ...item.rankReasons,
        ...(count === 0 ? ['source_diversity'] : []),
        ...(item.relationshipSignals.some((signal) => signal.kind === 'semantic_retrieval')
          ? ['semantic_relevance']
          : []),
      ],
    });
    estimatedTokens += itemTokens;
    perSurface.set(item.surfaceKey, count + 1);
  }

  const omissionReasons: Record<string, number> = {};
  if (clusterDiscovery.truncatedCandidateCount > 0) {
    omissionReasons.candidate_limit = clusterDiscovery.truncatedCandidateCount;
  }
  if (excludedByVisibility > 0) omissionReasons.visibility = excludedByVisibility;
  if (emptySupportingCount > 0) omissionReasons.empty_content = emptySupportingCount;
  const surfaceLimitCount = remaining.filter(
    (item) => (perSurface.get(item.surfaceKey) ?? 0) >= policy.maxSupportingEventsPerSurface,
  ).length;
  if (surfaceLimitCount > 0) omissionReasons.surface_limit = surfaceLimitCount;
  const supportingLimitCount = remaining.length - surfaceLimitCount;
  if (supportingLimitCount > 0) omissionReasons.supporting_limit = supportingLimitCount;
  if (tokenBudgetOmissionCount > 0) {
    omissionReasons.token_budget = tokenBudgetOmissionCount;
  }
  const contentLimitCount = rawItems.filter((item) => item.truncated).length;
  if (contentLimitCount > 0) omissionReasons.content_limit = contentLimitCount;
  const selected = [...coreItems, ...selectedSupporting].map((item, index) => ({
    ...item,
    rank: index + 1,
  }));
  const audience = audienceFor(selected);
  const metrics: EvidencePackMetrics = {
    candidateCount: rawItems.length,
    selectedCount: selected.length,
    surfaceCount: new Set(selected.map((item) => item.surfaceKey)).size,
    estimatedTokens,
    truncated: Object.keys(omissionReasons).length > 0 || selected.some((item) => item.truncated),
    omissionReasons,
    buildDurationMs: Math.max(0, performance.now() - startedAt),
  };
  const withoutFingerprint = {
    version: EVIDENCE_PACK_VERSION,
    policyVersion: policy.version,
    purpose: input.purpose,
    audience,
    items: selected,
    metrics,
  } satisfies Omit<EvidencePack, 'fingerprint'>;
  return { ...withoutFingerprint, fingerprint: fingerprintFor(withoutFingerprint) };
}
