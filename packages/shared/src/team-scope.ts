import { createHash } from 'node:crypto';

import {
  type Db,
  auditLog,
  artifactEvidenceAssociations,
  artifactClusters,
  agentSuggestionEvidence,
  agentSuggestionItems,
  boardImportLinks,
  documentChunks,
  documents,
  entities,
  entityType,
  factEntities,
  facts as factsTable,
  objectIdentityFacets,
  objectNotes,
  rawEvents,
  reconciliationEvidence,
  meetings,
  meetingTranscriptChunks,
  teamMembers,
  teamVisibilityDefaults,
  teams,
  users,
  visibilityDefaultSource,
} from '@timeline/db';
import type { EventSource } from '@timeline/db/contracts/event-sources';
import type { EventVisibility, TeamRole } from '@timeline/db/contracts/workspace-access';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import { createAuditScope } from '#src/audit/scope.js';
import { createBillingOperatorScope } from '#src/billing/operator-store.js';
import { createPolarBillingProvider } from '#src/billing/polar.js';
import { createBillingScope } from '#src/billing/scope.js';
import { createBoardScope } from '#src/boards/index.js';
import { createBoardQualificationScope } from '#src/boards/qualification.js';
import { createCalendarScope } from '#src/calendar/scope.js';
import { calendarCreatorRawEventAccess } from '#src/calendar/visibility.js';
import { createConversationSurfaceScope } from '#src/conversation-surfaces/scope.js';
import { sourceMetadataWithConversationArtifacts } from '#src/conversational/contact-artifacts.js';
import { reconcileLinkArtifactsForRawEvent } from '#src/conversational/link-artifacts.js';
import { createDiagnosticScope } from '#src/diagnostics/scope.js';
import { createDocumentScope } from '#src/documents/scope.js';
import { createEvaluationTracingScope } from '#src/evaluation-tracing/scope.js';
import {
  importedWorkEvents,
  importTargetsForEvents,
  relatedWorkReferences,
} from '#src/evidence-pack/work-references.js';
import { createGuestAccessScope } from '#src/guest-access/scope.js';
import { createHandoffScope } from '#src/handoffs.js';
import { NIL_UUID, UUID_RE } from '#src/identifiers.js';
import {
  acceptIngestWebhookEvidence,
  type AcceptIngestWebhookEvidenceInput,
  type AcceptIngestWebhookEvidenceResult,
} from '#src/ingest-webhooks/accept.js';
import { createIngestWebhookScope } from '#src/ingest-webhooks/scope.js';
import { createBoardImportScope } from '#src/integrations/board-imports.js';
import { lockBoardImports } from '#src/integrations/import-sources.js';
import { createIntegrationScope } from '#src/integrations/scope.js';
import { createJobRecoveryScope } from '#src/job-recovery/index.js';
import type { chatStructured } from '#src/llm/chat.js';
import type { EmbedResult } from '#src/llm/embed.js';
import { childLogger } from '#src/logger.js';
import type { McpAuthPrincipal } from '#src/mcp-server/oauth-core.js';
import { createMcpOAuthScope } from '#src/mcp-server/oauth-scope.js';
import { createMcpOutboundScope } from '#src/mcp-server/outbound.js';
import { createAgentReportingScope } from '#src/mcp-server/reporting.js';
import { createMeetingScope } from '#src/meetings/scope.js';
import { meetingVisibleToUser } from '#src/meetings/visibility.js';
import { createUpdatePreferencesScope } from '#src/messaging/update-preferences.js';
import { createUpdateScope } from '#src/messaging/update-scope.js';
import {
  createObject,
  createObjectScope,
  normalizeIdentityFacet,
  type ObjectScope,
} from '#src/objects/index.js';
import { invalidateObjectSummariesForRawEvent } from '#src/objects/summaries.js';
import { createOnboardingScope } from '#src/onboarding/index.js';
import { createPinScope } from '#src/pins/scope.js';
import {
  guardTeamAccess,
  guardOperatorScope,
  operatorDatabase,
  recordScopedReadAudit,
  reuseScopedAdmission,
} from '#src/platform-admin/runtime.js';
import { WORKSPACE_OPERATOR_POLICY } from '#src/platform-admin/workspace-policy.js';
import {
  getQdrantClient,
  type SearchHit,
  type SearchOpts,
  type SourceKind,
} from '#src/qdrant/client.js';
import type { QdrantOperationContext } from '#src/qdrant/operation.js';
import { createSemanticSearch, type QdrantSearchFn } from '#src/qdrant/search.js';
import { deleteSourcePoints } from '#src/qdrant/source-points.js';
import { isBillingEnrichmentDeferred } from '#src/raw-events/billing-deferral.js';
import { normalizeRawEventsToEvidenceBestEffort } from '#src/reconciliation/normalization.js';
import { createReconciliationScope } from '#src/reconciliation/scope.js';
import {
  inlineSourceSnapshotMetadata,
  sourcePayloadRefFromMetadata,
} from '#src/reconciliation/source-snapshot.js';
import {
  eventEvidenceDate,
  rankingSummary,
  balancedRanking,
  compareEvidence,
  evidenceRanking,
  FRESHNESS_CANDIDATE_LIMIT,
  type RankingInput,
  type RankingMetadata,
} from '#src/retrieval/ranking.js';
import { createSavedWorkViewScope } from '#src/saved-work-views.js';
import { createSourceHealthScope } from '#src/source-health.js';
import {
  createSuggestionAcceptanceUnitOfWork,
  type SuggestionAcceptanceTransaction,
} from '#src/suggestions/acceptance-transaction.js';
import { createSuggestionScope } from '#src/suggestions/index.js';
import { createEngineMaintenanceScope } from '#src/suggestions/maintenance-scope.js';
import type { LifecycleIntegrationCleanup } from '#src/team-lifecycle/maintenance.js';
import { createTeamLifecycleScope } from '#src/team-lifecycle/scope.js';
import type { TeamScopeCore } from '#src/team-scope-core.js';
import { createTelegramScope } from '#src/telegram/scope.js';
import { agentSurfaceLabelSql } from '#src/timeline/agent-capture-sql.js';
import { listTimelineImpactItems } from '#src/timeline/impact.js';
import {
  createTimelineReadScope,
  invalidateTimelineSourceFacets,
} from '#src/timeline/read-scope.js';
import {
  emailSenderAddressSql,
  resolveSenderContexts,
  type ResolvedSenderObject,
  type SenderContext,
  type SenderResolutionStatus,
} from '#src/timeline/sender-identity.js';
import { createTimelineMomentPresentationCache } from '#src/timeline-moments/presentation-cache.js';
import {
  flooredVisibilityVisibleToUser,
  normalizeVisibilityUserIds,
  rawEventIsActive,
  rawEventVisibleToUser,
} from '#src/visibility.js';
import { obsoleteWebsiteEventIds } from '#src/websites/retrieval.js';
import { createWebsiteScope } from '#src/websites/scope.js';

const _entityTypeValues = entityType.enumValues;
export type EntityType = (typeof _entityTypeValues)[number];

export type { EventSource };
export type CreatableEventSource = Exclude<EventSource, 'document'>;
const _visibilityDefaultSourceValues = visibilityDefaultSource.enumValues;
export type VisibilityDefaultSource = (typeof _visibilityDefaultSourceValues)[number];
export type { EventVisibility };
export type EmailEventVisibility = Exclude<EventVisibility, 'specific_users'>;

const ROLE_RANK: Record<TeamRole, number> = { member: 0, admin: 1, owner: 2 };
const SPECIFIC_USERS_DEFAULT_SOURCES = new Set<VisibilityDefaultSource>([
  'document',
  'meeting',
  'integration',
  'calendar',
]);
const DEFAULT_SENDER_SEARCH_EVENT_ID_BATCH_SIZE = 1000;
const ARTIFACT_MEMBER_SNIPPET_CHARS = 180;
const log = childLogger('team-scope');
const WEB_TEXT_SOURCE_SNAPSHOT_VERSION = 'web-text-source-snapshot-2026-07';

function webTextSourceMetadata(input: {
  teamId: string;
  authorUserId: string | null;
  visibilityOwnerUserId: string | null;
  contentText: string;
  occurredAt: Date;
  visibility: EventVisibility;
  visibilityUserIds: string[] | null;
}): Record<string, unknown> {
  const snapshot = {
    provider: 'timeline_web',
    source: 'web',
    capture_kind: 'text_note',
    team_id: input.teamId,
    author_user_id: input.authorUserId,
    visibility_owner_user_id: input.visibilityOwnerUserId,
    visibility: input.visibility,
    visibility_user_ids: input.visibilityUserIds,
    occurred_at: input.occurredAt.toISOString(),
    content_text: input.contentText,
  };
  return inlineSourceSnapshotMetadata({
    snapshot,
    kind: 'web_text_capture',
    version: WEB_TEXT_SOURCE_SNAPSHOT_VERSION,
    ref: (digest) => `inline://timeline/web/${digest.slice('sha256:'.length)}`,
  });
}

async function enqueueRawEventEmbed(input: { teamId: string; rawEventId: string }): Promise<void> {
  const { enqueueEmbedJob } = await import(/* webpackIgnore: true */ '#src/queue/queues.js');
  await enqueueEmbedJob({ scope: 'raw_event', teamId: input.teamId, rawEventId: input.rawEventId });
}

async function enqueueFactEmbed(input: {
  teamId: string;
  rawEventId: string;
  factId: string;
}): Promise<void> {
  const { enqueueEmbedJob } = await import(/* webpackIgnore: true */ '#src/queue/queues.js');
  await enqueueEmbedJob({ scope: 'fact', ...input });
}

async function normalizeRawEventEvidence(input: {
  db: Db;
  teamId: string;
  rawEventId: string;
}): Promise<void> {
  await normalizeRawEventsToEvidenceBestEffort({
    ...input,
    rawEventIds: [input.rawEventId],
    source: 'team_scope',
  });
}

export type {
  EventListFilters,
  TimelineImpactItem,
  TimelineImpactKind,
  TimelineOriginFilter,
  TimelineSourceFacet,
} from '#src/timeline/types.js';

export interface CreateEventInput {
  /** Stable capture key, hashed with team id; retries never rewrite source content. */
  idempotencyKey?: string;
  authorUserId: string | null;
  source: EventSource;
  contentText?: string | null;
  contentAudioUrl?: string | null;
  occurredAt?: Date;
  visibility?: EventVisibility;
  visibilityUserIds?: string[] | null;
  visibilityOwnerUserId?: string | null;
  sourceMetadata?: Record<string, unknown>;
}

export interface CreateEmailEventInput {
  authorUserId: string | null;
  visibility?: EmailEventVisibility;
  visibilityUserIds?: string[] | null;
  visibilityOwnerUserId?: string | null;
  /** RFC 5322 Message-ID, normalized (no angle brackets). Drives the
   *  per-team unique index that makes Resend retries idempotent. */
  messageId: string;
  /** Optional In-Reply-To Message-ID (normalized) for direct-parent linking. */
  inReplyTo?: string | null;
  /** References-list (normalized). Used as the fallback chain when In-Reply-To
   *  points at a Message-ID we never received. */
  references?: string[];
  contentText: string;
  occurredAt: Date;
  /** Full source_metadata payload to merge with the computed thread fields.
   *  The dispatcher composes this; team-scope only adds `thread_root_id`. */
  sourceMetadata: Record<string, unknown>;
}

export interface CreateEmailEventResult {
  id: string;
  teamId: string;
  threadRootId: string;
  /** True if the insert hit the unique index (Resend retry / duplicate
   *  delivery). The dispatcher replays downstream operations to recover partial failures. */
  deduplicated: boolean;
}

export interface SearchEventsInput extends RankingInput {
  operation?: QdrantOperationContext;
  query: string;
  /** Reuse a previously embedded query when scanning multiple semantic pages. */
  queryVector?: number[];
  from?: Date;
  to?: Date;
  source?: EventSource;
  entityIds?: string[];
  /** Restrict semantic search to caller-authorized raw event ids. */
  eventIds?: string[];
  /** Zero-based semantic-result offset for bounded candidate pagination. */
  offset?: number;
  /** Reports the raw semantic page size so internal paginated callers can detect exhaustion. */
  onCandidateCount?: (count: number) => void;
  /**
   * Narrow vector search to a subset of Qdrant source kinds. Phase 8 adds
   * `object`, `object_note`, `object_change`, and `entity` alongside
   * `raw_event` and `fact`. When unset, defaults to the event-anchored kinds
   * this hydration pipeline can resolve (raw, integration, fact and captured
   * document/meeting chunks). Callers
   * asking for non-event kinds get the Qdrant filter widened, but the
   * dedup-by-event_id step still drops hits without an event_id; richer
   * workspace-graph retrieval will need a separate `searchWorkspace`
   * helper (out of scope for this pass).
   */
  sourceKind?: SourceKind | SourceKind[];
  personObjectId?: string;
  senderHandle?: string;
  senderSource?: 'telegram' | 'slack' | 'email';
  limit?: number;
}

export type {
  ListIntegrationSearchEventIdsInput,
  IntegrationSearchEventIds,
  PaginatedResult,
} from '#src/timeline/types.js';

export interface SearchEventResult {
  ranking?: RankingMetadata;
  eventId: string;
  factIds: string[];
  score: number;
  occurredAt: string;
  source: EventSource;
  authorUserId: string | null;
  sender: SenderContext | null;
  resolvedSenderObject: ResolvedSenderObject | null;
  senderResolutionStatus: SenderResolutionStatus;
  entityIds: string[];
  snippet: string;
  artifactCluster?: SearchEventArtifactCluster | null;
}

export interface SearchEventArtifactCluster {
  id: string;
  artifactType: EntityType;
  canonicalName: string;
  status: string;
  relatedEvidence: SearchEventArtifactClusterEvidence[];
}

export interface SearchEventArtifactClusterEvidence {
  rawEventId: string | null;
  source: EventSource | null;
  provider: string | null;
  externalObjectId: string | null;
  role: string;
  strength: string;
  associationSource: string;
  authoritative: boolean;
  occurredAt: string | null;
  snippet: string | null;
}

export interface SearchObjectNoteEvidence {
  rawEventId: string;
  quote: string | null;
}

export interface SearchObjectNoteResult {
  noteId: string;
  objectId: string;
  objectName: string;
  objectType: EntityType;
  body: string;
  score: number;
  updatedAt: string;
  evidence: SearchObjectNoteEvidence[];
}

export type { UpsertTimelineMomentPresentationInput } from '#src/timeline-moments/presentation-cache.js';

export interface EntityFact {
  id: string;
  statement: string;
  confidence: number;
  rawEventId: string;
  extractedAt: Date;
}

export interface CoOccurringEntity {
  id: string;
  canonicalName: string;
  type: EntityType;
  count: number;
}

export interface EntityProfile {
  entity: {
    id: string;
    type: EntityType;
    canonicalName: string;
    aliases: string[];
    metadata: Record<string, unknown>;
  };
  facts: EntityFact[];
  /** Source events whose facts mention this entity, visibility-filtered. */
  events: {
    id: string;
    occurredAt: Date;
    source: EventSource;
    authorUserId: string | null;
    authorName: string | null;
    authorEmail: string | null;
    sender: SenderContext | null;
    resolvedSenderObject: ResolvedSenderObject | null;
    senderResolutionStatus: SenderResolutionStatus;
    contentText: string | null;
    contentAudioUrl: string | null;
  }[];
  coOccurring: CoOccurringEntity[];
}

export interface EventWithFacts {
  event: {
    id: string;
    occurredAt: Date;
    source: EventSource;
    authorUserId: string | null;
    sender: SenderContext | null;
    resolvedSenderObject: ResolvedSenderObject | null;
    senderResolutionStatus: SenderResolutionStatus;
    contentText: string | null;
    contentAudioUrl: string | null;
    visibility: EventVisibility;
    visibilityOwnerUserId: string | null;
  };
  facts: EntityFact[];
  entities: { id: string; canonicalName: string; type: string }[];
}

export interface VisibilityDefaultRow {
  source: VisibilityDefaultSource;
  visibility: EventVisibility;
  visibilityUserIds: string[] | null;
  sourceOwnerUserId: string | null;
  updatedByUserId: string | null;
  updatedAt: Date | null;
  inherited: boolean;
}

export interface SetVisibilityDefaultInput {
  source: VisibilityDefaultSource;
  visibility: EventVisibility;
  visibilityUserIds?: string[] | null;
  sourceOwnerUserId?: string | null;
}

export interface SetEventVisibilityInput {
  visibility: EventVisibility;
  visibilityUserIds?: string[] | null;
}

export interface TeamScopeDeps {
  websitePrincipal?: McpAuthPrincipal;
  /** Inject a custom embedder. Tests pass a deterministic stub; production
   *  uses the OpenRouter-backed `llm.embed`. */
  embed?: (input: { text: string }) => Promise<EmbedResult>;
  /** Inject a custom Qdrant client. Tests pass a fake; production uses the
   *  module-cached `getQdrantClient()`. */
  qdrantSearch?: QdrantSearchFn;
  /** Test seam for evidence-pack relevance from vectors already stored in Qdrant. */
  qdrantStoredEventSearch?: (
    teamId: string,
    userId: string,
    queryEventIds: string[],
    candidateEventIds: string[],
  ) => Promise<SearchHit[]>;
  /** Test seam for sender-scoped semantic search batching. */
  senderSearchEventIdBatchSize?: number;
  /** Inject raw-event embedding enqueue. Keeping this dependency lazy avoids
   *  pulling BullMQ worker internals into read-only web server bundles. */
  enqueueRawEventEmbed?: (input: { teamId: string; rawEventId: string }) => Promise<void>;
  /** Inject fact embedding enqueue; facts carry their raw event's audience. */
  enqueueFactEmbed?: (input: {
    teamId: string;
    rawEventId: string;
    factId: string;
  }) => Promise<void>;
  /** Inject structured chat for suggestion adjudication in tests. Production
   *  falls back to the shared OpenRouter-backed llm wrapper. */
  chatStructured?: typeof chatStructured;
  /** Pauses suggestion acceptance for race tests before application. */
  beforeSuggestionApply?: (itemId: string) => Promise<void>;
  /** Internal transaction context supplied by the suggestion acceptance unit of work. */
  suggestionAcceptanceTransaction?: SuggestionAcceptanceTransaction;
  recordMaintenanceWorker?: true;
  /**
   * Skip the team-membership check on first query. Set only by trusted
   * callers that have already authenticated the team boundary via some
   * other mechanism (e.g. the Phase 11 outbound MCP server uses a bearer
   * key that resolves to a team_id; the bearer-key check IS the
   * membership proof). Visibility filtering still applies — pass an
   * actor userId that the filter should treat as "not the author of any
   * private event" (e.g. the zero UUID) so `private` and
   * `specific_users` events stay invisible.
   */
  skipMembershipCheck?: boolean;
  /** Internal email-ingest recovery only; requires the zero-UUID system principal. */
  emailIngestRecovery?: true;
}

/**
 * Construct a query helper bound to a single (team, user) pair.
 *
 * Every query the helper runs is automatically scoped to `teamId`. Callers
 * cannot override the team_id after construction — this is the single
 * chokepoint that enforces team isolation. Row-level visibility for
 * `raw_events` is applied here too, so it cannot be forgotten by callers.
 *
 * Membership is verified on first query (cached) so isolation is enforced,
 * not advised. Callers may still invoke `requireMembership(role)` explicitly
 * to require a higher role than `member` (e.g. for admin-only operations).
 */
export function withTeam(db: Db, teamId: string, userId: string, deps: TeamScopeDeps = {}) {
  db = operatorDatabase(db);
  reuseScopedAdmission(db);
  const visibilityFilter = rawEventVisibleToUser(userId);
  const activeRawEventFilter = rawEventIsActive();

  let membershipPromise: Promise<TeamRole> | undefined;

  async function ensureMember(minRole: TeamRole = 'member'): Promise<TeamRole> {
    await guardTeamAccess(db, teamId, userId, deps.skipMembershipCheck);
    if (deps.skipMembershipCheck) {
      // Trusted-caller path (Phase 11 outbound MCP): membership has
      // already been proven by the bearer-key resolution. Resolve as
      // 'member' so any `requireMembership('admin')` call still throws —
      // outbound MCP keys must never reach admin-only mutations.
      return Promise.resolve('member' as TeamRole);
    }
    membershipPromise ??= (async () => {
      const rows = await db
        .select({ role: teamMembers.role })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.teamId, teamId),
            eq(teamMembers.userId, userId),
            isNull(teamMembers.removedAt),
          ),
        )
        .limit(1);
      const row = rows[0];
      if (!row) throw new Error('Not a member of this team');
      return row.role;
    })();
    return membershipPromise.then((role) => {
      if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
        throw new Error(`Requires ${minRole} role`);
      }
      return role;
    });
  }

  const {
    listEvents,
    listEventsPage,
    listAllEventsInWindow,
    listEventsArrivedInWindow,
    getEvent,
    getEventsByIds: getEventsByIdsImpl,
    listIntegrationSearchEventIds: listIntegrationSearchEventIdsImpl,
    listSourceFacets,
    listEventsForMomentLookup,
    listMomentsPage,
    getMomentsByPublicIds,
    getMomentByPublicId,
    teamMomentPublicIdsExisting,
    getMoment,
    getMomentForEvent,
    listMomentEvents,
    listMomentEventIds,
    listMomentsForEvents,
  } = createTimelineReadScope({ db, teamId, userId, ensureMember, senderFilterCondition });
  function displayNameForVisibleArtifactEvidence(row: {
    artifactType: EntityType;
    memberMetadata: unknown;
    objectName: string | null;
    contentText: string | null;
  }): string {
    const meta = metadataObject(row.memberMetadata);
    return (
      metadataString(meta, 'canonical_name') ??
      row.objectName ??
      row.contentText?.slice(0, 80) ??
      `Related ${row.artifactType}`
    );
  }

  function statusForVisibleArtifactEvidence(row: { memberMetadata: unknown }): string | null {
    const status = metadataString(metadataObject(row.memberMetadata), 'status');
    return status;
  }

  async function hydrateArtifactClustersForVisibleEventIds(
    accessibleEventIds: string[],
    maxRelatedEvidencePerCluster = 5,
    maxRelatedEvidenceTotal?: number,
    uniqueCandidateLimit?: number,
    returnClustersById = false,
    candidateLimitState?: { truncatedCount: number },
  ): Promise<Map<string, SearchEventArtifactCluster>> {
    if (accessibleEventIds.length === 0) return new Map();

    const associationRawEventId = sql<string>`COALESCE(${artifactEvidenceAssociations.rawEventId}, ${reconciliationEvidence.rawEventId})`;
    const associationVisibilityFilter = flooredVisibilityVisibleToUser(
      artifactEvidenceAssociations,
      userId,
      rawEvents.authorUserId,
    );

    // `COALESCE(association.raw_event_id, evidence.raw_event_id) IN (...)`
    // cannot use an index, so match each side separately: the association's
    // own raw event, else (only when it has none) the evidence's raw event.
    // The branches are disjoint, so concatenating keeps the original rows.
    const associationEventClusterBranch = (matchColumn: 'association' | 'evidence') => {
      const branchRawEventId =
        matchColumn === 'association'
          ? artifactEvidenceAssociations.rawEventId
          : reconciliationEvidence.rawEventId;
      return db
        .select({
          rawEventId: sql<string>`${branchRawEventId}`,
          clusterId: artifactClusters.id,
        })
        .from(artifactEvidenceAssociations)
        .innerJoin(
          reconciliationEvidence,
          and(
            eq(reconciliationEvidence.id, artifactEvidenceAssociations.evidenceId),
            eq(reconciliationEvidence.teamId, teamId),
          ),
        )
        .innerJoin(
          artifactClusters,
          and(
            eq(artifactClusters.id, artifactEvidenceAssociations.clusterId),
            eq(artifactClusters.teamId, teamId),
          ),
        )
        .leftJoin(rawEvents, and(eq(rawEvents.id, branchRawEventId), eq(rawEvents.teamId, teamId)))
        .where(
          and(
            eq(artifactEvidenceAssociations.teamId, teamId),
            ...(matchColumn === 'association'
              ? [inArray(artifactEvidenceAssociations.rawEventId, accessibleEventIds)]
              : [
                  isNull(artifactEvidenceAssociations.rawEventId),
                  inArray(reconciliationEvidence.rawEventId, accessibleEventIds),
                ]),
            ...(uniqueCandidateLimit
              ? [
                  ne(artifactEvidenceAssociations.associationSource, 'model_candidate'),
                  ne(artifactEvidenceAssociations.strength, 'semantic'),
                ]
              : []),
            associationVisibilityFilter,
            isNull(artifactClusters.archivedAt),
          ),
        );
    };
    const associationEventClusterRows = (
      await Promise.all([
        associationEventClusterBranch('association'),
        associationEventClusterBranch('evidence'),
      ])
    ).flat();
    const clusterIds = [...new Set(associationEventClusterRows.map((row) => row.clusterId))];
    if (clusterIds.length === 0) return new Map();

    const eligibleCandidateRows = uniqueCandidateLimit
      ? await db
          .select({
            rawEventId: rawEvents.id,
            totalCount: sql<number>`COUNT(*) OVER()`,
          })
          .from(artifactEvidenceAssociations)
          .innerJoin(
            artifactClusters,
            and(
              eq(artifactClusters.id, artifactEvidenceAssociations.clusterId),
              eq(artifactClusters.teamId, teamId),
            ),
          )
          .innerJoin(
            reconciliationEvidence,
            and(
              eq(reconciliationEvidence.id, artifactEvidenceAssociations.evidenceId),
              eq(reconciliationEvidence.teamId, teamId),
            ),
          )
          .leftJoin(
            rawEvents,
            and(eq(rawEvents.id, associationRawEventId), eq(rawEvents.teamId, teamId)),
          )
          .where(
            and(
              eq(artifactEvidenceAssociations.teamId, teamId),
              inArray(artifactEvidenceAssociations.clusterId, clusterIds),
              notInArray(rawEvents.id, accessibleEventIds),
              ne(artifactEvidenceAssociations.associationSource, 'model_candidate'),
              ne(artifactEvidenceAssociations.strength, 'semantic'),
              isNull(artifactClusters.archivedAt),
              associationVisibilityFilter,
              visibilityFilter,
              activeRawEventFilter,
            ),
          )
          .groupBy(rawEvents.id)
          .orderBy(
            desc(
              sql<number>`MAX(CASE ${artifactEvidenceAssociations.strength}
                WHEN 'human' THEN 5
                WHEN 'hard' THEN 4
                WHEN 'provider' THEN 3
                WHEN 'structured' THEN 2
                ELSE 0
              END)`,
            ),
            desc(
              sql<number>`MAX(CASE WHEN ${artifactEvidenceAssociations.associationSource} = 'authoritative_provider' THEN 1 ELSE 0 END)`,
            ),
            desc(sql<Date>`MAX(${rawEvents.occurredAt})`),
            asc(rawEvents.id),
          )
          .limit(uniqueCandidateLimit)
      : null;
    if (candidateLimitState) {
      candidateLimitState.truncatedCount = Math.max(
        0,
        (eligibleCandidateRows?.[0]?.totalCount ?? 0) - (uniqueCandidateLimit ?? 0),
      );
    }
    const eligibleCandidateIds =
      eligibleCandidateRows?.flatMap((row) => row.rawEventId ?? []) ?? null;
    const associationStrengthRank = sql<number>`CASE ${artifactEvidenceAssociations.strength}
      WHEN 'human' THEN 5
      WHEN 'hard' THEN 4
      WHEN 'provider' THEN 3
      WHEN 'structured' THEN 2
      ELSE 0
    END`;

    const memberAuthoritative = sql<boolean>`${artifactEvidenceAssociations.associationSource} = 'authoritative_provider'`;
    // Snippets and fallback names read at most 180 characters.
    const memberContentText = sql<
      string | null
    >`left(${rawEvents.contentText}, ${sql.raw(String(ARTIFACT_MEMBER_SNIPPET_CHARS))})`;
    const memberWhere = and(
      eq(artifactEvidenceAssociations.teamId, teamId),
      inArray(artifactEvidenceAssociations.clusterId, clusterIds),
      ...(eligibleCandidateIds ? [inArray(rawEvents.id, eligibleCandidateIds)] : []),
      ...(uniqueCandidateLimit
        ? [
            ne(artifactEvidenceAssociations.associationSource, 'model_candidate'),
            ne(artifactEvidenceAssociations.strength, 'semantic'),
          ]
        : []),
      isNull(artifactClusters.archivedAt),
      associationVisibilityFilter,
      visibilityFilter,
      activeRawEventFilter,
    );
    const associationClusterMemberRows =
      !uniqueCandidateLimit && !maxRelatedEvidenceTotal
        ? await boundedAssociationClusterMembers({
            memberWhere,
            memberAuthoritative,
            memberContentText,
            associationRawEventId,
            maxRelatedEvidencePerCluster,
          })
        : await unboundedAssociationClusterMembers({
            memberWhere,
            memberAuthoritative,
            memberContentText,
            associationRawEventId,
            associationStrengthRank,
            uniqueCandidateLimit,
            maxRelatedEvidenceTotal,
          });

    const clusterById = new Map<string, SearchEventArtifactCluster>();
    const evidenceSeenByCluster = new Map<string, Set<string>>();
    const candidateEventsByCluster = new Map<string, Set<string>>();
    for (const row of associationClusterMemberRows) {
      const existing = clusterById.get(row.clusterId);
      const cluster =
        existing ??
        ({
          id: row.clusterId,
          artifactType: row.artifactType,
          canonicalName: displayNameForVisibleArtifactEvidence(row),
          status: statusForVisibleArtifactEvidence(row) ?? 'open',
          relatedEvidence: [],
        } satisfies SearchEventArtifactCluster);
      if (!existing) clusterById.set(row.clusterId, cluster);
      if (uniqueCandidateLimit && row.rawEventId) {
        const candidateEvents = candidateEventsByCluster.get(row.clusterId) ?? new Set<string>();
        if (
          !candidateEvents.has(row.rawEventId) &&
          candidateEvents.size >= maxRelatedEvidencePerCluster
        ) {
          continue;
        }
        candidateEvents.add(row.rawEventId);
        candidateEventsByCluster.set(row.clusterId, candidateEvents);
      } else if (cluster.relatedEvidence.length >= maxRelatedEvidencePerCluster) {
        continue;
      }
      const evidenceKey = [
        row.rawEventId ?? '',
        row.provider ?? '',
        row.externalObjectId ?? '',
        row.role,
        row.strength,
        row.associationSource,
      ].join('\0');
      const seen = evidenceSeenByCluster.get(row.clusterId) ?? new Set<string>();
      if (seen.has(evidenceKey)) continue;
      seen.add(evidenceKey);
      evidenceSeenByCluster.set(row.clusterId, seen);
      cluster.relatedEvidence.push({
        rawEventId: row.rawEventId,
        source: row.source,
        provider: row.provider,
        externalObjectId: row.externalObjectId,
        role: row.role,
        strength: row.strength,
        associationSource: row.associationSource,
        authoritative: row.authoritative,
        occurredAt: row.occurredAt?.toISOString() ?? null,
        snippet: row.contentText?.slice(0, ARTIFACT_MEMBER_SNIPPET_CHARS) ?? null,
      });
    }

    const clusterByEventId = new Map<string, SearchEventArtifactCluster>();
    for (const row of associationEventClusterRows) {
      if (!row.rawEventId) continue;
      const cluster = clusterById.get(row.clusterId);
      if (cluster) clusterByEventId.set(row.rawEventId, cluster);
    }
    return returnClustersById ? clusterById : clusterByEventId;
  }

  interface ArtifactClusterMemberQueryInput {
    memberWhere: SQL | undefined;
    memberAuthoritative: SQL<boolean>;
    memberContentText: SQL<string | null>;
    associationRawEventId: SQL<string>;
  }

  /**
   * Per-cluster evidence bounded in SQL. Mirrors the JS loop over the
   * unbounded query: rows dedupe on the evidence key (first in member order
   * wins), then each cluster keeps its first `maxRelatedEvidencePerCluster`.
   */
  async function boundedAssociationClusterMembers({
    memberWhere,
    memberAuthoritative,
    memberContentText,
    associationRawEventId,
    maxRelatedEvidencePerCluster,
  }: ArtifactClusterMemberQueryInput & { maxRelatedEvidencePerCluster: number }) {
    const memberOrder = sql`${memberAuthoritative} DESC, ${rawEvents.occurredAt} DESC, ${rawEvents.id} ASC`;
    const deduped = db
      .select({
        clusterId: sql<string>`${artifactClusters.id}`.as('member_cluster_id'),
        artifactType: sql<string>`${artifactClusters.artifactType}`.as('member_artifact_type'),
        rawEventId: sql<string | null>`${rawEvents.id}`.as('member_raw_event_id'),
        source: sql<string | null>`${rawEvents.source}`.as('member_source'),
        provider: sql<
          string | null
        >`COALESCE(${agentSurfaceLabelSql()}, ${reconciliationEvidence.provider})`.as(
          'member_provider',
        ),
        externalObjectId: sql<string | null>`${reconciliationEvidence.externalObjectId}`.as(
          'member_external_object_id',
        ),
        role: sql<string>`${artifactEvidenceAssociations.role}`.as('member_role'),
        strength: sql<string>`${artifactEvidenceAssociations.strength}`.as('member_strength'),
        associationSource: sql<string>`${artifactEvidenceAssociations.associationSource}`.as(
          'member_association_source',
        ),
        authoritative: sql<boolean>`${memberAuthoritative}`.as('member_authoritative'),
        memberMetadata: sql<unknown>`${artifactEvidenceAssociations.metadata}`.as(
          'member_metadata',
        ),
        occurredAt: sql<unknown>`${rawEvents.occurredAt}`.as('member_occurred_at'),
        contentText: sql<string | null>`${memberContentText}`.as('member_content_text'),
        dedupeRank: sql<number>`row_number() OVER (
          PARTITION BY ${artifactClusters.id}, ${rawEvents.id}, ${reconciliationEvidence.provider},
            ${reconciliationEvidence.externalObjectId}, ${artifactEvidenceAssociations.role},
            ${artifactEvidenceAssociations.strength}, ${artifactEvidenceAssociations.associationSource}
          ORDER BY ${memberOrder}
        )`.as('member_dedupe_rank'),
      })
      .from(artifactEvidenceAssociations)
      .innerJoin(
        artifactClusters,
        and(
          eq(artifactClusters.id, artifactEvidenceAssociations.clusterId),
          eq(artifactClusters.teamId, teamId),
        ),
      )
      .innerJoin(
        reconciliationEvidence,
        and(
          eq(reconciliationEvidence.id, artifactEvidenceAssociations.evidenceId),
          eq(reconciliationEvidence.teamId, teamId),
        ),
      )
      .leftJoin(
        rawEvents,
        and(eq(rawEvents.id, associationRawEventId), eq(rawEvents.teamId, teamId)),
      )
      .where(memberWhere)
      .as('cluster_member_rows');
    const ranked = db
      .select({
        clusterId: deduped.clusterId,
        artifactType: deduped.artifactType,
        rawEventId: deduped.rawEventId,
        source: deduped.source,
        provider: deduped.provider,
        externalObjectId: deduped.externalObjectId,
        role: deduped.role,
        strength: deduped.strength,
        associationSource: deduped.associationSource,
        authoritative: deduped.authoritative,
        memberMetadata: deduped.memberMetadata,
        occurredAt: deduped.occurredAt,
        contentText: deduped.contentText,
        clusterRank: sql<number>`row_number() OVER (
          PARTITION BY ${deduped.clusterId}
          ORDER BY ${deduped.authoritative} DESC, ${deduped.occurredAt} DESC, ${deduped.rawEventId} ASC
        )`.as('member_cluster_rank'),
      })
      .from(deduped)
      .where(eq(deduped.dedupeRank, 1))
      .as('ranked_cluster_member_rows');
    const rows = await db
      .select({
        clusterId: ranked.clusterId,
        artifactType: ranked.artifactType,
        rawEventId: ranked.rawEventId,
        source: ranked.source,
        provider: ranked.provider,
        externalObjectId: ranked.externalObjectId,
        role: ranked.role,
        strength: ranked.strength,
        associationSource: ranked.associationSource,
        authoritative: ranked.authoritative,
        memberMetadata: sql`${ranked.memberMetadata}`.mapWith(
          artifactEvidenceAssociations.metadata,
        ),
        occurredAt: sql<Date | null>`${ranked.occurredAt}`.mapWith(rawEvents.occurredAt),
        contentText: ranked.contentText,
      })
      .from(ranked)
      .where(lte(ranked.clusterRank, maxRelatedEvidencePerCluster))
      .orderBy(
        desc(ranked.authoritative),
        desc(ranked.occurredAt),
        asc(ranked.clusterId),
        asc(ranked.rawEventId),
      );
    return rows.map((row) => ({
      ...row,
      artifactType: row.artifactType as (typeof artifactClusters.$inferSelect)['artifactType'],
      source: row.source as (typeof rawEvents.$inferSelect)['source'] | null,
      role: row.role as (typeof artifactEvidenceAssociations.$inferSelect)['role'],
      strength: row.strength as (typeof artifactEvidenceAssociations.$inferSelect)['strength'],
      associationSource:
        row.associationSource as (typeof artifactEvidenceAssociations.$inferSelect)['associationSource'],
      objectName: null as string | null,
    }));
  }

  async function unboundedAssociationClusterMembers({
    memberWhere,
    memberAuthoritative,
    memberContentText,
    associationRawEventId,
    associationStrengthRank,
    uniqueCandidateLimit,
    maxRelatedEvidenceTotal,
  }: ArtifactClusterMemberQueryInput & {
    associationStrengthRank: SQL<number>;
    uniqueCandidateLimit: number | undefined;
    maxRelatedEvidenceTotal: number | undefined;
  }) {
    const query = db
      .select({
        clusterId: artifactClusters.id,
        artifactType: artifactClusters.artifactType,
        rawEventId: rawEvents.id,
        source: rawEvents.source,
        provider: sql<
          string | null
        >`COALESCE(${agentSurfaceLabelSql()}, ${reconciliationEvidence.provider})`,
        externalObjectId: reconciliationEvidence.externalObjectId,
        role: artifactEvidenceAssociations.role,
        strength: artifactEvidenceAssociations.strength,
        associationSource: artifactEvidenceAssociations.associationSource,
        authoritative: memberAuthoritative,
        memberMetadata: artifactEvidenceAssociations.metadata,
        occurredAt: rawEvents.occurredAt,
        contentText: memberContentText,
        objectName: sql<string | null>`NULL`,
      })
      .from(artifactEvidenceAssociations)
      .innerJoin(
        artifactClusters,
        and(
          eq(artifactClusters.id, artifactEvidenceAssociations.clusterId),
          eq(artifactClusters.teamId, teamId),
        ),
      )
      .innerJoin(
        reconciliationEvidence,
        and(
          eq(reconciliationEvidence.id, artifactEvidenceAssociations.evidenceId),
          eq(reconciliationEvidence.teamId, teamId),
        ),
      )
      .leftJoin(
        rawEvents,
        and(eq(rawEvents.id, associationRawEventId), eq(rawEvents.teamId, teamId)),
      )
      .where(memberWhere)
      .orderBy(
        ...(uniqueCandidateLimit ? [desc(associationStrengthRank)] : []),
        desc(memberAuthoritative),
        desc(rawEvents.occurredAt),
        asc(artifactClusters.id),
        asc(rawEvents.id),
      );
    return maxRelatedEvidenceTotal ? query.limit(maxRelatedEvidenceTotal) : query;
  }

  async function listTimelineArtifactClusters(
    rawEventIds: string[],
  ): Promise<Record<string, SearchEventArtifactCluster>> {
    const ids = [...new Set(rawEventIds.filter((id) => UUID_RE.test(id)))];
    if (ids.length === 0) return {};
    const clusterByEventId = await hydrateArtifactClustersForVisibleEventIds(
      await visibleActiveEventIds(ids),
    );
    return Object.fromEntries(clusterByEventId);
  }

  /** Same visibility as `getEventsByIds`, projecting only ids. */
  async function visibleActiveEventIds(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    await ensureMember();
    const rows = await db
      .select({ id: rawEvents.id })
      .from(rawEvents)
      .where(
        and(
          inArray(rawEvents.id, ids),
          eq(rawEvents.teamId, teamId),
          or(visibilityFilter, calendarCreatorRawEventAccess(teamId, userId)),
          activeRawEventFilter,
        ),
      );
    return rows.map((row) => row.id);
  }

  async function resolveEvidenceObjectIds(
    rawEventIds: string[],
  ): Promise<{ objectIds: string[]; truncated: boolean }> {
    await ensureMember();
    const ids = [...new Set(rawEventIds.filter((id) => UUID_RE.test(id)))];
    if (!ids.length) return { objectIds: [], truncated: false };
    const associationRawEventId = sql<string>`COALESCE(${artifactEvidenceAssociations.rawEventId}, ${reconciliationEvidence.rawEventId})`;
    const rows = await db
      .select({ id: entities.id })
      .from(artifactEvidenceAssociations)
      .innerJoin(
        reconciliationEvidence,
        and(
          eq(reconciliationEvidence.id, artifactEvidenceAssociations.evidenceId),
          eq(reconciliationEvidence.teamId, teamId),
        ),
      )
      .innerJoin(
        rawEvents,
        and(eq(rawEvents.id, associationRawEventId), eq(rawEvents.teamId, teamId)),
      )
      .innerJoin(
        artifactClusters,
        and(
          eq(artifactClusters.id, artifactEvidenceAssociations.clusterId),
          eq(artifactClusters.teamId, teamId),
        ),
      )
      .innerJoin(
        entities,
        and(
          eq(entities.id, artifactClusters.canonicalEntityId),
          eq(entities.teamId, teamId),
          isNull(entities.mergedIntoId),
        ),
      )
      .where(
        and(
          eq(artifactEvidenceAssociations.teamId, teamId),
          inArray(rawEvents.id, ids.slice(0, 20)),
          visibilityFilter,
          activeRawEventFilter,
          isNull(artifactClusters.archivedAt),
          ne(artifactEvidenceAssociations.associationSource, 'model_candidate'),
          ne(artifactEvidenceAssociations.strength, 'semantic'),
          flooredVisibilityVisibleToUser(
            artifactEvidenceAssociations,
            userId,
            rawEvents.authorUserId,
          ),
        ),
      )
      .groupBy(entities.id)
      .orderBy(asc(entities.id))
      .limit(6);
    const related = await relatedWorkReferences(db, { teamId, userId }, ids.slice(0, 20), false);
    const targets = await importTargetsForEvents(
      db,
      { teamId, userId },
      [...ids.slice(0, 20), ...related.map(({ event }) => event.id)],
      false,
    );
    const objectIds = [
      ...new Set([...targets.map((target) => target.entityId), ...rows.map((row) => row.id)]),
    ];
    return { objectIds: objectIds.slice(0, 6), truncated: ids.length > 20 || objectIds.length > 5 };
  }

  /**
   * Entities linked through each event's facts, in input order. Same visibility
   * and read audit as `getEventWithFacts`, without one read per event.
   */
  async function listFactEntityIdsForEvents(rawEventIds: string[]): Promise<string[]> {
    const ids = [...new Set(rawEventIds.filter((id) => UUID_RE.test(id)))];
    if (ids.length === 0) return [];
    await ensureMember();
    const events = await db
      .select({
        id: rawEvents.id,
        source: rawEvents.source,
        visibility: rawEvents.visibility,
        visibilityOwnerUserId: rawEvents.visibilityOwnerUserId,
        visibilityUserIds: rawEvents.visibilityUserIds,
      })
      .from(rawEvents)
      .where(
        and(
          inArray(rawEvents.id, ids),
          eq(rawEvents.teamId, teamId),
          visibilityFilter,
          activeRawEventFilter,
        ),
      );
    if (events.length === 0) return [];
    await Promise.all(
      events
        .filter((event) => event.visibility !== 'team')
        .map((event) =>
          recordScopedReadAudit(db, {
            teamId,
            actorUserId: userId,
            action: 'event.detail_read',
            targetType: 'raw_event',
            targetId: event.id,
            targetVisibility: event.visibility,
            targetOwnerUserId: event.visibilityOwnerUserId,
            targetVisibilityUserIds: event.visibilityUserIds,
            metadata: { source: event.source },
          }),
        ),
    );
    const rows = await db
      .selectDistinct({ rawEventId: factsTable.rawEventId, entityId: entities.id })
      .from(factsTable)
      .innerJoin(factEntities, eq(factEntities.factId, factsTable.id))
      .innerJoin(entities, eq(factEntities.entityId, entities.id))
      .where(
        and(
          inArray(
            factsTable.rawEventId,
            events.map((event) => event.id),
          ),
          eq(factsTable.teamId, teamId),
          eq(entities.teamId, teamId),
          isNull(entities.mergedIntoId),
        ),
      )
      .orderBy(entities.id);
    const inputOrder = new Map(ids.map((id, index) => [id, index]));
    rows.sort((a, b) => (inputOrder.get(a.rawEventId) ?? 0) - (inputOrder.get(b.rawEventId) ?? 0));
    return [...new Set(rows.map((row) => row.entityId))];
  }

  async function listEvidencePackArtifactClusters(
    rawEventIds: string[],
    maxCandidates = 500,
  ): Promise<{
    clusters: Record<string, SearchEventArtifactCluster>;
    truncatedCandidateCount: number;
  }> {
    const ids = [...new Set(rawEventIds.filter((id) => UUID_RE.test(id)))];
    if (ids.length === 0) return { clusters: {}, truncatedCandidateCount: 0 };
    const accessibleEventIds = await visibleActiveEventIds(ids);
    const candidateLimitState = { truncatedCount: 0 };
    const clusterByEventId = await hydrateArtifactClustersForVisibleEventIds(
      accessibleEventIds,
      Math.min(Math.max(maxCandidates, 1), 500),
      undefined,
      Math.min(Math.max(maxCandidates, 1), 500),
      true,
      candidateLimitState,
    );
    return {
      clusters: Object.fromEntries(clusterByEventId),
      truncatedCandidateCount: candidateLimitState.truncatedCount,
    };
  }

  /**
   * Verify the given userId is a member of THIS team. Used by helpers
   * that write a user reference into a team-scoped row (owner_user_id,
   * assignee_user_id, etc.) — the FK only proves the user exists in the
   * system, not in this team, so without this check an actor could
   * plant a foreign user into a team-scoped column and any later
   * notification fan-out on that row would leak the entity name to a
   * non-member. Cached per (teamId,otherUserId) for the lifetime of the
   * scope so repeated calls within one transaction are cheap.
   */
  const otherMemberCache = new Map<string, Promise<boolean>>();
  async function isTeamMember(otherUserId: string): Promise<boolean> {
    let p = otherMemberCache.get(otherUserId);
    if (!p) {
      p = (async () => {
        const rows = await db
          .select({ id: teamMembers.userId })
          .from(teamMembers)
          .where(
            and(
              eq(teamMembers.teamId, teamId),
              eq(teamMembers.userId, otherUserId),
              isNull(teamMembers.removedAt),
            ),
          )
          .limit(1);
        return rows.length > 0;
      })();
      otherMemberCache.set(otherUserId, p);
    }
    return p;
  }
  async function requireTeamMember(otherUserId: string): Promise<void> {
    if (!(await isTeamMember(otherUserId))) {
      throw new Error('Referenced user is not a member of this team');
    }
  }

  function metadataObject(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  function metadataString(meta: Record<string, unknown>, key: string): string | null {
    const value = meta[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number') return String(value);
    return null;
  }

  async function senderFilterCondition(filters: {
    personObjectId?: string;
    senderHandle?: string;
    senderSource?: 'telegram' | 'slack' | 'email';
  }) {
    const filterGroups = [];
    if (filters.senderHandle) {
      const handle = filters.senderHandle.trim();
      const source = filters.senderSource;
      const handleConditions = [];
      if (!source || source === 'telegram') {
        handleConditions.push(
          and(
            eq(rawEvents.source, 'telegram'),
            sql`lower(regexp_replace(${rawEvents.sourceMetadata} ->> 'tg_username', '^@', '')) = ${normalizeIdentityFacet('telegram', handle)}`,
          ),
        );
      }
      if (!source || source === 'slack') {
        handleConditions.push(
          and(
            eq(rawEvents.source, 'slack'),
            sql`${rawEvents.sourceMetadata} ->> 'slack_sender_id' = ${handle}`,
          ),
        );
      }
      if (!source || source === 'email') {
        handleConditions.push(
          and(
            eq(rawEvents.source, 'email'),
            sql`${emailSenderAddressSql()} = ${normalizeIdentityFacet('email', handle)}`,
          ),
        );
      }
      filterGroups.push(handleConditions.length > 0 ? or(...handleConditions) : sql`false`);
    }
    if (filters.personObjectId) {
      if (!UUID_RE.test(filters.personObjectId)) return sql`false`;
      const personConditions = [];
      const facets = await db
        .select()
        .from(objectIdentityFacets)
        .where(
          and(
            eq(objectIdentityFacets.teamId, teamId),
            eq(objectIdentityFacets.entityId, filters.personObjectId),
            eq(objectIdentityFacets.status, 'approved'),
          ),
        );
      for (const facet of facets) {
        if (facet.kind === 'timeline_user' && facet.linkedUserId) {
          personConditions.push(eq(rawEvents.authorUserId, facet.linkedUserId));
        } else if (facet.kind === 'telegram') {
          personConditions.push(
            and(
              eq(rawEvents.source, 'telegram'),
              or(
                sql`lower(regexp_replace(${rawEvents.sourceMetadata} ->> 'tg_username', '^@', '')) = ${facet.normalizedValue}`,
                facet.externalId
                  ? sql`${rawEvents.sourceMetadata} ->> 'tg_user_id' = ${facet.externalId}`
                  : sql`false`,
              ),
            ),
          );
        } else if (facet.kind === 'slack') {
          personConditions.push(
            and(
              eq(rawEvents.source, 'slack'),
              sql`${rawEvents.sourceMetadata} ->> 'slack_sender_id' = ${facet.externalId ?? facet.normalizedValue}`,
            ),
          );
        } else if (facet.kind === 'email') {
          personConditions.push(
            and(
              eq(rawEvents.source, 'email'),
              sql`${emailSenderAddressSql()} = ${facet.normalizedValue}`,
            ),
          );
        }
      }
      filterGroups.push(personConditions.length > 0 ? or(...personConditions) : sql`false`);
    }
    if (filters.senderSource) {
      filterGroups.push(eq(rawEvents.source, filters.senderSource));
    }
    return filterGroups.length > 0 ? and(...filterGroups) : null;
  }

  async function searchSenderFilteredHits(input: {
    searchInput: SearchEventsInput;
    vector: number[];
    searchOpts: SearchOpts;
    searchFn: (
      teamId: string,
      userId: string,
      vector: number[],
      opts: SearchOpts,
    ) => Promise<SearchHit[]>;
  }): Promise<{ hits: SearchHit[]; usedSqlSenderFilter: boolean }> {
    const { searchInput, vector, searchOpts, searchFn } = input;
    if (!searchInput.personObjectId && !searchInput.senderHandle) {
      return {
        hits: await searchFn(teamId, userId, vector, searchOpts),
        usedSqlSenderFilter: false,
      };
    }

    const senderCondition = await senderFilterCondition(searchInput);
    if (!senderCondition) return { hits: [], usedSqlSenderFilter: true };
    const batchSize =
      deps.senderSearchEventIdBatchSize ?? DEFAULT_SENDER_SEARCH_EVENT_ID_BATCH_SIZE;
    const batchSearchLimit = Math.max(searchOpts.limit ?? 20, batchSize);
    const conditions = [
      eq(rawEvents.teamId, teamId),
      visibilityFilter,
      activeRawEventFilter,
      senderCondition,
    ];
    if (searchInput.from) conditions.push(gte(rawEvents.occurredAt, searchInput.from));
    if (searchInput.to) conditions.push(lt(rawEvents.occurredAt, searchInput.to));
    if (searchInput.source) {
      conditions.push(eq(rawEvents.source, searchInput.source));
    }

    const hits: SearchHit[] = [];
    let cursor: { occurredAt: Date; id: string } | null = null;
    for (;;) {
      const pageConditions = [...conditions];
      if (cursor) {
        pageConditions.push(
          or(
            lt(rawEvents.occurredAt, cursor.occurredAt),
            and(eq(rawEvents.occurredAt, cursor.occurredAt), lt(rawEvents.id, cursor.id)),
          ),
        );
      }
      const rows = await db
        .select({ id: rawEvents.id, occurredAt: rawEvents.occurredAt })
        .from(rawEvents)
        .where(and(...pageConditions))
        .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
        .limit(batchSize);
      if (rows.length === 0) break;

      hits.push(
        ...(await searchFn(teamId, userId, vector, {
          ...searchOpts,
          limit: batchSearchLimit,
          eventIds: rows.map((row) => row.id),
        })),
      );

      if (rows.length < batchSize) break;
      const last = rows[rows.length - 1];
      if (!last) break;
      cursor = { occurredAt: last.occurredAt, id: last.id };
    }
    return { hits, usedSqlSenderFilter: true };
  }

  function sameVisibilityUsers(
    a: string[] | null | undefined,
    b: string[] | null | undefined,
  ): boolean {
    const left = [...new Set(a ?? [])].sort();
    const right = [...new Set(b ?? [])].sort();
    if (left.length !== right.length) return false;
    return left.every((id, index) => id === right[index]);
  }

  async function validateVisibilityPatch(
    input: { visibility: EventVisibility; visibilityUserIds?: string[] | null },
    opts: { defaultSource?: VisibilityDefaultSource; allowSpecificUsers?: boolean } = {},
  ): Promise<string[] | null> {
    if (
      input.visibility === 'specific_users' &&
      !opts.allowSpecificUsers &&
      (!opts.defaultSource || !SPECIFIC_USERS_DEFAULT_SOURCES.has(opts.defaultSource))
    ) {
      throw new Error('specific_users visibility is not supported for this source');
    }
    const normalized = normalizeVisibilityUserIds(input.visibility, input.visibilityUserIds);
    if (normalized) {
      for (const uid of normalized) await requireTeamMember(uid);
    }
    return normalized;
  }

  async function resolveVisibilityDefault(
    source: VisibilityDefaultSource,
  ): Promise<VisibilityDefaultRow> {
    await ensureMember();
    const rows = await db
      .select()
      .from(teamVisibilityDefaults)
      .where(
        and(
          eq(teamVisibilityDefaults.teamId, teamId),
          inArray(teamVisibilityDefaults.source, source === 'team' ? ['team'] : [source, 'team']),
        ),
      );
    const bySource = new Map(rows.map((r) => [r.source, r] as const));
    return materializeVisibilityDefault(source, bySource);
  }

  function materializeVisibilityDefault(
    source: VisibilityDefaultSource,
    bySource: Map<VisibilityDefaultSource, typeof teamVisibilityDefaults.$inferSelect>,
  ): VisibilityDefaultRow {
    const row = bySource.get(source) ?? (source === 'team' ? undefined : bySource.get('team'));
    if (!row) {
      return {
        source,
        visibility: 'team',
        visibilityUserIds: null,
        sourceOwnerUserId: null,
        updatedByUserId: null,
        updatedAt: null,
        inherited: source !== 'team',
      };
    }
    const inherited = row.source !== source;
    const supportsSpecificUsers =
      !inherited && SPECIFIC_USERS_DEFAULT_SOURCES.has(source) && row.source !== 'team';
    const visibility =
      row.visibility === 'specific_users' && !supportsSpecificUsers ? 'team' : row.visibility;
    return {
      source,
      visibility,
      visibilityUserIds: visibility === 'specific_users' ? row.visibilityUserIds : null,
      sourceOwnerUserId: row.sourceOwnerUserId,
      updatedByUserId: row.updatedByUserId,
      updatedAt: row.updatedAt,
      inherited,
    };
  }

  // Bumped by every visibility change and by its point delete; see the embed
  // worker's marker write.
  const nextVisibilityGeneration = sql`jsonb_build_object('visibility_generation', COALESCE((${rawEvents.sourceMetadata} ->> 'visibility_generation')::int, 0) + 1)`;

  async function deleteRawEventEmbeddingPoints(rawEventId: string): Promise<void> {
    try {
      const factRows = await db
        .select({ id: factsTable.id })
        .from(factsTable)
        .where(and(eq(factsTable.teamId, teamId), eq(factsTable.rawEventId, rawEventId)));
      await deleteSourcePoints(teamId, [
        { scope: 'event', sourceId: rawEventId },
        ...factRows.map((fact) => ({ scope: 'fact' as const, sourceId: fact.id })),
      ]);
    } catch (err) {
      // Postgres visibility is authoritative and still gates hydrated results.
      log.warn({ err, teamId, rawEventId }, 'raw event vector cleanup failed');
    }
  }

  const semanticSearch = createSemanticSearch({ db, teamId, userId }, deps);

  // Phase 9 — document drive methods, spread in below. Document methods
  // share `ensureMember` / `requireTeamMember` so they participate in the
  // same membership-cache and team-isolation chokepoints.
  const documentScope = createDocumentScope({
    db,
    teamId,
    userId,
    ensureMember,
    requireTeamMember,
    semanticSearch,
  });

  const meetingScope = createMeetingScope({
    db,
    teamId,
    userId,
    ensureMember,
    requireTeamMember,
  });

  const integrationScope = createIntegrationScope({
    db,
    teamId,
    userId,
    ensureMember,
    requireTeamMember,
    createObjectInTransaction: (tx, postCommit, input): Promise<{ id: string }> =>
      createObject(
        tx,
        {
          ...withTeam(tx, teamId, userId),
          postCommitDb: postCommit.db,
          postCommitEffects: postCommit.effects,
        },
        input,
      ),
  });

  const mcpOAuthScope = createMcpOAuthScope({
    db,
    teamId,
    userId,
  });

  const mcpOutboundScope = createMcpOutboundScope({
    db,
    teamId,
    userId,
    ensureMember,
  });

  const ingestWebhookScope = createIngestWebhookScope({
    db,
    teamId,
    userId,
    ensureMember,
  });

  const calendarScope = createCalendarScope({
    db,
    teamId,
    userId,
    ensureMember,
    requireTeamMember,
    ...(deps.suggestionAcceptanceTransaction
      ? { postCommitEffects: deps.suggestionAcceptanceTransaction.postCommitEffects }
      : {}),
  });

  const auditScope = createAuditScope({
    db,
    teamId,
    userId,
    ensureMember,
  });

  const onboardingScope = createOnboardingScope({
    db,
    teamId,
    userId,
    ensureMember,
    getSuggestion: (id) => suggestionScope.getSuggestion(id),
  });

  const billingProvider = createPolarBillingProvider() ?? undefined;
  const billingScope = createBillingScope({
    db,
    teamId,
    userId,
    ensureMember,
    ...(billingProvider ? { provider: billingProvider } : {}),
  });

  const jobRecoveryScope = createJobRecoveryScope({
    db,
    teamId,
    userId,
    ensureMember,
  });
  const telegramScope = createTelegramScope({
    db,
    teamId,
    userId,
    ensureMember,
  });

  const core: TeamScopeCore = {
    teamId,
    userId,
    requireMembership: ensureMember,
    requireTeamMember,
    isTeamMember,
    ...(deps.suggestionAcceptanceTransaction
      ? { postCommitEffects: deps.suggestionAcceptanceTransaction.postCommitEffects }
      : {}),
    ...(deps.suggestionAcceptanceTransaction
      ? { postCommitDb: deps.suggestionAcceptanceTransaction.rootDb }
      : {}),
  };

  const {
    listMomentPresentations: listTimelineMomentPresentations,
    upsertMomentPresentation: upsertTimelineMomentPresentation,
  } = createTimelineMomentPresentationCache({ db, teamId, ensureMember });

  const objectScope = createObjectScope(db, core);
  const conversationSurfaceScope = createConversationSurfaceScope(db, core);
  const boardScope = createBoardScope({ db, scope: core, objects: objectScope });
  const suggestionScope = createSuggestionScope({
    db,
    teamId,
    userId,
    ensureMember,
    requireTeamMember,
    objects: objectScope,
    boards: boardScope,
    calendar: calendarScope,
    recordMaintenanceWorker: Boolean(
      deps.recordMaintenanceWorker && deps.skipMembershipCheck && userId === NIL_UUID,
    ),
    systemObjects: (): ObjectScope =>
      withTeam(db, teamId, NIL_UUID, { skipMembershipCheck: true }).objects,
    ...(deps.chatStructured ? { chatStructured: deps.chatStructured } : {}),
    ...(deps.beforeSuggestionApply ? { beforeApplyItem: deps.beforeSuggestionApply } : {}),
    acceptance:
      deps.suggestionAcceptanceTransaction ??
      createSuggestionAcceptanceUnitOfWork(db, (tx, context) => {
        const { beforeSuggestionApply: _beforeSuggestionApply, ...transactionDeps } = deps;
        return withTeam(tx as unknown as Db, teamId, userId, {
          ...transactionDeps,
          suggestionAcceptanceTransaction: context,
        }).suggestions;
      }),
  });
  const pinScope = createPinScope({
    db,
    scope: core,
    calendar: calendarScope,
    getMomentsByPublicIds,
    teamMomentPublicIdsExisting,
  });

  const guardedScope = {
    ...core,
    guests: createGuestAccessScope(db, teamId, userId, () => ensureMember('admin')),
    timeline: {
      /** Internal recovery metadata, never a user-visible event read. */
      async getEmailIngestRecoveryState(id: string) {
        if (!deps.emailIngestRecovery || userId !== NIL_UUID) {
          throw new Error('Email ingest recovery requires the system principal');
        }
        const [row] = await db
          .select({
            visibility: rawEvents.visibility,
            owner: rawEvents.visibilityOwnerUserId,
            metadata: rawEvents.sourceMetadata,
          })
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.teamId, teamId),
              eq(rawEvents.id, id),
              eq(rawEvents.source, 'email'),
              activeRawEventFilter,
            ),
          )
          .limit(1);
        return row ?? null;
      },

      async team() {
        await ensureMember();
        const rows = await db.select().from(teams).where(eq(teams.id, teamId)).limit(1);
        return rows[0] ?? null;
      },

      resolveVisibilityDefault,

      async getVisibilityDefaults(): Promise<VisibilityDefaultRow[]> {
        await ensureMember('admin');
        const sources = visibilityDefaultSource.enumValues;
        const rows = await db
          .select()
          .from(teamVisibilityDefaults)
          .where(eq(teamVisibilityDefaults.teamId, teamId));
        const bySource = new Map(rows.map((row) => [row.source, row] as const));
        return sources.map((source) => materializeVisibilityDefault(source, bySource));
      },

      async setVisibilityDefault(input: SetVisibilityDefaultInput): Promise<VisibilityDefaultRow> {
        await ensureMember('admin');
        const visibilityUserIds = await validateVisibilityPatch(
          { visibility: input.visibility, visibilityUserIds: input.visibilityUserIds ?? null },
          { defaultSource: input.source },
        );
        if (input.sourceOwnerUserId) await requireTeamMember(input.sourceOwnerUserId);

        await db
          .insert(teamVisibilityDefaults)
          .values({
            teamId,
            source: input.source,
            visibility: input.visibility,
            visibilityUserIds,
            sourceOwnerUserId: input.sourceOwnerUserId ?? null,
            updatedByUserId: userId,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [teamVisibilityDefaults.teamId, teamVisibilityDefaults.source],
            set: {
              visibility: input.visibility,
              visibilityUserIds,
              sourceOwnerUserId: input.sourceOwnerUserId ?? null,
              updatedByUserId: userId,
              updatedAt: new Date(),
            },
          });
        return resolveVisibilityDefault(input.source);
      },

      async setEventVisibility(
        id: string,
        input: SetEventVisibilityInput,
      ): Promise<typeof rawEvents.$inferSelect | null> {
        await ensureMember();
        const visibilityUserIds = await validateVisibilityPatch(
          { visibility: input.visibility, visibilityUserIds: input.visibilityUserIds ?? null },
          { allowSpecificUsers: true },
        );
        const existingRows = await db
          .select()
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.id, id),
              eq(rawEvents.teamId, teamId),
              or(visibilityFilter, eq(rawEvents.visibilityOwnerUserId, userId)),
              activeRawEventFilter,
            ),
          )
          .limit(1);
        const existing = existingRows[0];
        if (!existing) return null;
        if (existing.visibilityOwnerUserId === null) {
          throw new Error('This event has no visibility owner');
        }
        if (existing.visibilityOwnerUserId !== userId) {
          throw new Error('Only the visibility owner can change this event');
        }
        const sameVisibility = existing.visibility === input.visibility;
        if (sameVisibility && sameVisibilityUsers(existing.visibilityUserIds, visibilityUserIds)) {
          return existing;
        }

        const updated = await db.transaction(async (tx) => {
          const restrictImport = existing.source === 'integration' && input.visibility !== 'team';
          if (restrictImport) await lockBoardImports(tx, teamId);
          const updatedRows = await tx
            .update(rawEvents)
            .set({
              visibility: input.visibility,
              visibilityUserIds,
              // The stored points carry the old audience, so the row is no
              // longer indexed until the re-embed lands. Dropping the marker
              // (and a legacy visibility skip) keeps a failed re-embed in the
              // orphan reconciler's recovery set.
              sourceMetadata: sql`(CASE
                WHEN COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) ->> 'embedding_skipped_reason' LIKE 'visibility=%'
                  THEN COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - 'embedding_skipped_at' - 'embedding_skipped_reason'
                ELSE COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb)
              END - 'embedded_at') || ${JSON.stringify({
                visibility_changed_at: new Date().toISOString(),
              })}::jsonb || ${nextVisibilityGeneration}`,
            })
            .where(and(eq(rawEvents.id, id), eq(rawEvents.teamId, teamId)))
            .returning();
          const row = updatedRows[0];
          if (!row) return null;

          if (restrictImport) {
            await tx
              .update(boardImportLinks)
              .set({ state: 'paused' })
              .where(
                and(
                  eq(boardImportLinks.teamId, teamId),
                  eq(boardImportLinks.sourceEventId, id),
                  eq(boardImportLinks.state, 'active'),
                ),
              );
          }

          await tx.insert(auditLog).values({
            teamId,
            actorUserId: userId,
            action: 'visibility_change',
            targetType: 'raw_event',
            targetId: id,
            targetVisibility: row.visibility,
            targetOwnerUserId: row.visibilityOwnerUserId,
            targetVisibilityUserIds: row.visibilityUserIds,
            metadata: {
              previous: {
                visibility: existing.visibility,
                visibilityUserIds: existing.visibilityUserIds,
              },
              next: {
                visibility: row.visibility,
                visibilityUserIds: row.visibilityUserIds,
              },
              source: row.source,
            },
          });
          await invalidateTimelineSourceFacets(tx, teamId);
          return row;
        });
        if (!updated) return null;

        // Vector payloads carry the audience. A narrowed or re-targeted audience
        // drops the old points now so a permissive payload cannot outlive the
        // change; the re-embed below writes points with the new audience.
        if (updated.visibility !== 'team') {
          await deleteRawEventEmbeddingPoints(id);
          // A job that found its points before this delete may mark the row
          // indexed before or after it; the points are gone either way. Clear
          // the marker and advance the generation, which the embed worker's
          // marker write requires unchanged since its point check.
          await db
            .update(rawEvents)
            .set({
              sourceMetadata: sql`(COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - 'embedded_at') || ${nextVisibilityGeneration}`,
            })
            .where(and(eq(rawEvents.id, id), eq(rawEvents.teamId, teamId)));
        }
        if (!isBillingEnrichmentDeferred(updated.sourceMetadata)) {
          await (deps.enqueueRawEventEmbed ?? enqueueRawEventEmbed)({
            teamId,
            rawEventId: id,
          }).catch(() => {
            // Postgres visibility still gates hydrated results. The update
            // above cleared `embedded_at`, so the orphan reconciler re-embeds
            // an admitted row; deferred rows wait for the accepted-source flush.
          });
          // Fact points carry the event's audience too: a narrowing deleted
          // them above, and a widening left their restricted payloads behind.
          const factRows = await db
            .select({ id: factsTable.id })
            .from(factsTable)
            .where(and(eq(factsTable.teamId, teamId), eq(factsTable.rawEventId, id)));
          for (const fact of factRows) {
            await (deps.enqueueFactEmbed ?? enqueueFactEmbed)({
              teamId,
              rawEventId: id,
              factId: fact.id,
            }).catch((err: unknown) => {
              log.warn(
                { err, teamId, rawEventId: id, factId: fact.id },
                'fact re-embed enqueue failed',
              );
            });
          }
        }
        if (existing.visibility === 'team' && updated.visibility !== 'team') {
          await invalidateObjectSummariesForRawEvent(db, core, id, {
            trigger: 'raw_event_visibility_hidden',
          });
        } else if (
          existing.visibility !== 'team' &&
          updated.visibility === 'team' &&
          !isBillingEnrichmentDeferred(updated.sourceMetadata)
        ) {
          await invalidateObjectSummariesForRawEvent(
            db,
            core,
            id,
            {
              trigger: 'raw_event_visibility_team',
            },
            {
              preserveExisting: true,
            },
          );
        }
        return updated;
      },

      listEvents,

      async resolveEventSenders(
        events: {
          id: string;
          source: EventSource;
          authorUserId: string | null;
          sourceMetadata: unknown;
        }[],
      ) {
        return resolveSenderContexts(db, teamId, events);
      },

      async currentUserIdentityContext() {
        const role = await ensureMember();
        const userRows = await db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);
        const linkedFacetRows = await db
          .select({
            id: objectIdentityFacets.id,
            kind: objectIdentityFacets.kind,
            value: objectIdentityFacets.value,
            normalizedValue: objectIdentityFacets.normalizedValue,
            provider: objectIdentityFacets.provider,
            externalId: objectIdentityFacets.externalId,
            entityId: entities.id,
            canonicalName: entities.canonicalName,
            aliases: entities.aliases,
          })
          .from(objectIdentityFacets)
          .innerJoin(entities, eq(entities.id, objectIdentityFacets.entityId))
          .where(
            and(
              eq(objectIdentityFacets.teamId, teamId),
              eq(objectIdentityFacets.linkedUserId, userId),
              eq(objectIdentityFacets.kind, 'timeline_user'),
              eq(objectIdentityFacets.status, 'approved'),
              eq(entities.teamId, teamId),
              isNull(entities.mergedIntoId),
            ),
          )
          .orderBy(objectIdentityFacets.kind, objectIdentityFacets.value);
        const linkedEntityIds = Array.from(new Set(linkedFacetRows.map((facet) => facet.entityId)));
        const facetRows = linkedEntityIds.length
          ? await db
              .select({
                id: objectIdentityFacets.id,
                kind: objectIdentityFacets.kind,
                value: objectIdentityFacets.value,
                normalizedValue: objectIdentityFacets.normalizedValue,
                provider: objectIdentityFacets.provider,
                externalId: objectIdentityFacets.externalId,
                entityId: entities.id,
                canonicalName: entities.canonicalName,
                aliases: entities.aliases,
              })
              .from(objectIdentityFacets)
              .innerJoin(entities, eq(entities.id, objectIdentityFacets.entityId))
              .where(
                and(
                  eq(objectIdentityFacets.teamId, teamId),
                  inArray(objectIdentityFacets.entityId, linkedEntityIds),
                  eq(objectIdentityFacets.status, 'approved'),
                  eq(entities.teamId, teamId),
                  isNull(entities.mergedIntoId),
                ),
              )
              .orderBy(objectIdentityFacets.kind, objectIdentityFacets.value)
          : [];
        const person = facetRows[0]
          ? {
              id: facetRows[0].entityId,
              canonicalName: facetRows[0].canonicalName,
              aliases: Array.isArray(facetRows[0].aliases)
                ? (facetRows[0].aliases as unknown[]).filter(
                    (value): value is string => typeof value === 'string',
                  )
                : [],
            }
          : null;
        return {
          userId,
          role,
          name: userRows[0]?.name ?? null,
          email: userRows[0]?.email ?? null,
          person,
          facets: facetRows.map((facet) => ({
            id: facet.id,
            kind: facet.kind,
            value: facet.value,
            normalizedValue: facet.normalizedValue,
            provider: facet.provider,
            externalId: facet.externalId,
          })),
        };
      },

      async listImpactItems(rawEventIds: string[]) {
        if (!rawEventIds.some((id) => UUID_RE.test(id))) return {};
        await ensureMember();
        return listTimelineImpactItems(db, { teamId, userId }, rawEventIds);
      },

      listArtifactClusters: listTimelineArtifactClusters,

      listEvidencePackArtifactClusters,
      async importTargets(ids: string[], sharedOnly: boolean) {
        await ensureMember();
        return importTargetsForEvents(
          db,
          { teamId, userId },
          ids.filter((id) => UUID_RE.test(id)),
          sharedOnly,
        );
      },
      async relatedWork(ids: string[], sharedOnly: boolean, objectId?: string) {
        await ensureMember();
        const scope = { teamId, userId };
        const imports = objectId ? await importedWorkEvents(db, scope, objectId, sharedOnly) : [];
        const references = await relatedWorkReferences(db, scope, [...imports, ...ids], sharedOnly);
        return [
          ...imports.map((id) => ({ id, reason: 'Imported source record' })),
          ...references.map(({ event, reason }) => ({ id: event.id, reason })),
        ];
      },
      resolveEvidenceObjectIds,
      listFactEntityIdsForEvents,

      async rankEvidencePackSupportByStoredVectors(
        anchorRawEventIds: string[],
        candidateRawEventIds: string[],
      ): Promise<{ rawEventId: string; score: number }[]> {
        await ensureMember();
        const anchors = [...new Set(anchorRawEventIds.filter((id) => UUID_RE.test(id)))];
        const candidates = [...new Set(candidateRawEventIds.filter((id) => UUID_RE.test(id)))];
        if (anchors.length === 0 || candidates.length === 0) return [];
        const searchFn =
          deps.qdrantStoredEventSearch ??
          ((tId: string, uId: string, queryIds: string[], candidateIds: string[]) =>
            getQdrantClient().searchByStoredEventVectors(tId, uId, queryIds, candidateIds));
        try {
          const hits = await searchFn(teamId, userId, anchors, candidates);
          const candidateSet = new Set(candidates);
          const scores = new Map<string, number>();
          for (const hit of hits) {
            if (hit.payload.team_id !== teamId) continue;
            const rawEventId = hit.payload.event_id;
            if (!rawEventId || !candidateSet.has(rawEventId) || !Number.isFinite(hit.score)) {
              continue;
            }
            const previous = scores.get(rawEventId) ?? Number.NEGATIVE_INFINITY;
            if (hit.score > previous) scores.set(rawEventId, hit.score);
          }
          return [...scores.entries()]
            .map(([rawEventId, score]) => ({ rawEventId, score }))
            .sort(
              (left, right) =>
                right.score - left.score || left.rawEventId.localeCompare(right.rawEventId),
            );
        } catch (err) {
          log.warn(
            { err, teamId, anchorCount: anchors.length, candidateCount: candidates.length },
            'stored-vector evidence-pack ranking failed',
          );
          return [];
        }
      },

      listSourceFacets,

      listEventsForMomentLookup,

      listMomentsPage,
      getMomentsByPublicIds,
      getMomentByPublicId,
      getMoment,
      getMomentForEvent,
      listMomentEvents,
      listMomentEventIds,
      listMomentsForEvents,

      listMomentPresentations: listTimelineMomentPresentations,

      upsertMomentPresentation: upsertTimelineMomentPresentation,

      listEventsPage,
      listAllEventsInWindow,
      listEventsArrivedInWindow,
      getEvent,

      /**
       * Bulk-load events by id with team + visibility enforced at the SQL
       * layer. Used by global search to hydrate result rows in a single
       * round-trip rather than N getEvent() calls. Returns only rows visible
       * to (teamId, userId); ids that fail the filter are silently dropped —
       * callers must reconcile by id, not by index.
       */
      getEventsByIds: getEventsByIdsImpl,

      listIntegrationSearchEventIds: listIntegrationSearchEventIdsImpl,

      async removeConversationalMessage(id: string): Promise<boolean> {
        const role = await ensureMember();
        const removedIds = await db.transaction(async (tx) => {
          const rows = await tx
            .select({
              id: rawEvents.id,
              source: rawEvents.source,
              authorUserId: rawEvents.authorUserId,
              sourceMetadata: rawEvents.sourceMetadata,
            })
            .from(rawEvents)
            .where(
              and(
                eq(rawEvents.id, id),
                eq(rawEvents.teamId, teamId),
                visibilityFilter,
                activeRawEventFilter,
              ),
            )
            .limit(1);
          const row = rows[0];
          if (!row) return [];
          if (row.source !== 'telegram' && row.source !== 'slack') {
            throw new Error('Only Telegram and Slack events can be removed this way');
          }
          const isAdmin = role === 'owner' || role === 'admin';
          if (!isAdmin && row.authorUserId !== userId) {
            throw new Error('Only the message author or a team admin can remove this event');
          }

          const meta = (row.sourceMetadata ?? {}) as Record<string, unknown>;
          const isTelegram = row.source === 'telegram';
          const chatId = meta.tg_chat_id;
          const messageId = meta.tg_message_id;
          const workspaceId = meta.slack_workspace_id;
          const channelId = meta.slack_channel_id;
          const slackTs = meta.slack_message_ts;
          if (isTelegram) {
            if (
              (typeof chatId !== 'number' && typeof chatId !== 'string') ||
              (typeof messageId !== 'number' && typeof messageId !== 'string')
            ) {
              throw new Error('Telegram event is missing message metadata');
            }
          } else if (
            typeof workspaceId !== 'string' ||
            typeof channelId !== 'string' ||
            typeof slackTs !== 'string'
          ) {
            throw new Error('Slack event is missing message metadata');
          }

          const patch = JSON.stringify({
            deleted: true,
            delete_reason: isTelegram
              ? 'telegram_removed_in_timeline'
              : 'slack_removed_in_timeline',
            deleted_at: new Date().toISOString(),
            deleted_by_user_id: userId,
            deleted_from_event_id: row.id,
          });
          const baseConditions = [
            eq(rawEvents.teamId, teamId),
            eq(rawEvents.source, row.source),
            activeRawEventFilter,
          ];
          const sourceConditions = isTelegram
            ? [
                sql`${rawEvents.sourceMetadata} ->> 'tg_chat_id' = ${String(chatId)}`,
                sql`${rawEvents.sourceMetadata} ->> 'tg_message_id' = ${String(messageId)}`,
              ]
            : [
                sql`${rawEvents.sourceMetadata} ->> 'slack_workspace_id' = ${workspaceId}`,
                sql`${rawEvents.sourceMetadata} ->> 'slack_channel_id' = ${channelId}`,
                sql`${rawEvents.sourceMetadata} ->> 'slack_message_ts' = ${slackTs}`,
              ];
          const removed = await tx
            .update(rawEvents)
            .set({
              sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${patch}::jsonb`,
            })
            .where(and(...baseConditions, ...sourceConditions))
            .returning({ id: rawEvents.id });
          return removed.map((event) => event.id);
        });
        for (const rawEventId of removedIds) {
          await invalidateObjectSummariesForRawEvent(db, core, rawEventId, {
            trigger: 'raw_event_tombstone',
          });
        }
        return removedIds.length > 0;
      },

      async removeTelegramMessage(id: string): Promise<boolean> {
        return this.removeConversationalMessage(id);
      },

      async createEvent(input: CreateEventInput) {
        await ensureMember();
        const contentText = input.contentText ?? null;
        const occurredAt = input.occurredAt ?? new Date();
        const visibilityUserIds = await validateVisibilityPatch(
          {
            visibility: input.visibility ?? 'team',
            visibilityUserIds: input.visibilityUserIds ?? null,
          },
          { allowSpecificUsers: true },
        );
        const visibility = input.visibility ?? 'team';
        const visibilityOwnerUserId = input.visibilityOwnerUserId ?? input.authorUserId;
        const sourceMetadata = input.sourceMetadata ?? {};
        const replayMetadata =
          input.source === 'web' &&
          !input.contentAudioUrl &&
          contentText &&
          !sourcePayloadRefFromMetadata(sourceMetadata)
            ? webTextSourceMetadata({
                teamId,
                authorUserId: input.authorUserId,
                visibilityOwnerUserId,
                contentText,
                occurredAt,
                visibility,
                visibilityUserIds,
              })
            : {};
        const digest = input.idempotencyKey
          ? createHash('sha256').update(`${teamId}\0${input.idempotencyKey}`).digest('hex')
          : null;
        const stableId = digest
          ? `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`
          : undefined;
        const rows = await db
          .insert(rawEvents)
          .values({
            ...(stableId ? { id: stableId } : {}),
            teamId,
            authorUserId: input.authorUserId,
            source: input.source,
            contentText,
            contentAudioUrl: input.contentAudioUrl ?? null,
            occurredAt,
            visibility,
            visibilityUserIds,
            visibilityOwnerUserId,
            sourceMetadata: sourceMetadataWithConversationArtifacts(
              {
                ...sourceMetadata,
                ...replayMetadata,
              },
              contentText,
            ),
          })
          .onConflictDoNothing()
          .returning();
        const row =
          rows[0] ??
          (stableId
            ? (
                await db
                  .select()
                  .from(rawEvents)
                  .where(and(eq(rawEvents.teamId, teamId), eq(rawEvents.id, stableId)))
                  .limit(1)
              )[0]
            : undefined);
        if (!row) throw new Error('Failed to create event');
        await normalizeRawEventEvidence({ db, teamId, rawEventId: row.id });
        await reconcileLinkArtifactsForRawEvent(db, {
          teamId,
          rawEventId: row.id,
          text: row.contentText,
          occurredAt: row.occurredAt,
        });
        return row;
      },

      /**
       * Evidence-only ingest capture (ADR 0009). Stores a raw event, normalizes
       * cited evidence, and enqueues extract/embed/suggestion jobs. Never updates
       * canonical workspace records.
       */
      async captureIngestEvidence(
        input: Omit<AcceptIngestWebhookEvidenceInput, 'db' | 'teamId'>,
      ): Promise<AcceptIngestWebhookEvidenceResult> {
        await ensureMember();
        return acceptIngestWebhookEvidence({ ...input, db, teamId });
      },

      /**
       * Phase 7 email-specific create that wraps insert + thread-root lookup
       * in one transaction so the email dispatcher cannot bypass team isolation
       * or forget to thread-link. Idempotent against the partial unique index
       * on `(team_id, source_metadata->>'message_id')`: a Resend retry returns
       * `{ deduplicated: true }` so the dispatcher can recover downstream operations.
       *
       * Thread linking strategy: probe in-reply-to first (direct parent), then
       * walk references[] oldest-to-newest looking for any ancestor in this
       * team. Inherit the *root* id from the matched ancestor so every email in
       * the thread shares one `thread_root_id` — render is a single GROUP BY.
       * If no ancestor exists, the new row's thread_root_id is its own id.
       *
       * Sender membership is NOT re-verified here (unlike the Telegram path).
       * Email's sender_unverified semantics are decided by the dispatcher
       * before this call, because the From address need not correspond to a
       * team member at all — that's the whole point of the unverified-sender
       * carve-out.
       */
      async createEmailEvent(input: CreateEmailEventInput): Promise<CreateEmailEventResult | null> {
        await ensureMember();
        const visibility = (input.visibility ?? 'team') as EventVisibility;
        if (visibility === 'specific_users') {
          throw new Error('specific_users visibility is not supported for email events');
        }
        const result = await db.transaction(async (tx) => {
          // Probe parent: in-reply-to first, then any reference we know about.
          let parentRootId: string | null = null;
          // Inherit the parent's unverified flag when threading. A child reply
          // attributed to a verified member should not "launder" an unverified
          // parent's content — the thread surfaces together in the UI and the
          // user has to be able to see "this thread started with an unverified
          // sender." Without this inheritance, an attacker who plants a Message-ID
          // by guessing then catches a legitimate reply turns the whole thread
          // into verified-looking history.
          let inheritedUnverified = false;
          // RFC 5322 §3.6.4 priority: `In-Reply-To` names the DIRECT parent;
          // `References` is an oldest-to-newest chain of ancestors. For
          // `thread_root_id` inheritance any ancestor works (they all share a
          // root), but for `sender_unverified` inheritance picking the wrong
          // ancestor is observable — a verified deeper ancestor would clear
          // the flag set by an unverified direct parent, defeating the
          // sticky-unverified guarantee. Probe both, then resolve priority
          // in memory: in-reply-to wins, then references newest-to-oldest.
          const probeIds = [input.inReplyTo, ...(input.references ?? [])].filter(
            (s): s is string => typeof s === 'string' && s.length > 0,
          );
          if (probeIds.length > 0) {
            const probeRows = await tx
              .select({
                id: rawEvents.id,
                metadata: rawEvents.sourceMetadata,
              })
              .from(rawEvents)
              .where(
                and(
                  eq(rawEvents.teamId, teamId),
                  eq(rawEvents.source, 'email'),
                  // Restates the predicate of the partial unique index so Postgres can use it.
                  sql`${rawEvents.sourceMetadata} ? 'message_id'`,
                  inArray(sql`${rawEvents.sourceMetadata} ->> 'message_id'`, probeIds),
                ),
              );
            // Index by message_id so we can look up matches in priority order
            // without re-querying. Tolerant of rows whose metadata is missing
            // the field (shouldn't happen, but cheap defense).
            const byMid = new Map<string, (typeof probeRows)[number]>();
            for (const r of probeRows) {
              const mid = ((r.metadata ?? {}) as Record<string, unknown>).message_id;
              if (typeof mid === 'string') byMid.set(mid, r);
            }
            let parent: (typeof probeRows)[number] | undefined;
            if (input.inReplyTo) parent = byMid.get(input.inReplyTo);
            if (!parent && input.references && input.references.length > 0) {
              // References goes oldest-first per RFC; walk reverse for newest
              // (closest) ancestor first.
              for (let i = input.references.length - 1; i >= 0; i--) {
                const ref = input.references[i];
                if (!ref) continue;
                const hit = byMid.get(ref);
                if (hit) {
                  parent = hit;
                  break;
                }
              }
            }
            if (parent) {
              const meta = (parent.metadata ?? {}) as Record<string, unknown>;
              const inheritedRoot =
                typeof meta.thread_root_id === 'string' ? meta.thread_root_id : parent.id;
              parentRootId = inheritedRoot;
              if (meta.sender_unverified === true) inheritedUnverified = true;
            }
          }

          const composedMetadata: Record<string, unknown> = {
            ...input.sourceMetadata,
            message_id: input.messageId,
          };
          if (inheritedUnverified) {
            composedMetadata.sender_unverified = true;
            composedMetadata.unverified_inherited_from_thread = true;
          }
          if (input.inReplyTo) composedMetadata.in_reply_to = input.inReplyTo;
          if (input.references && input.references.length > 0) {
            composedMetadata.references = input.references;
          }
          // thread_root_id is a placeholder when there's no parent — we'll
          // backfill it to the row's own id after insert. Setting it
          // pre-insert lets us emit the canonical metadata shape on the
          // ON CONFLICT path too.
          if (parentRootId) composedMetadata.thread_root_id = parentRootId;

          const inserted = await tx
            .insert(rawEvents)
            .values({
              teamId,
              authorUserId: input.authorUserId,
              source: 'email',
              contentText: input.contentText,
              occurredAt: input.occurredAt,
              visibility,
              visibilityUserIds: null,
              visibilityOwnerUserId: input.visibilityOwnerUserId ?? input.authorUserId,
              sourceMetadata: sourceMetadataWithConversationArtifacts(
                composedMetadata,
                input.contentText,
              ),
            })
            .onConflictDoNothing()
            .returning({ id: rawEvents.id, teamId: rawEvents.teamId });

          const row = inserted[0];
          if (!row) {
            // Resend retry; the original row is already on disk with its
            // own thread_root_id. Look it up so callers can still link.
            const existing = await tx
              .select({ id: rawEvents.id, metadata: rawEvents.sourceMetadata })
              .from(rawEvents)
              .where(
                and(
                  eq(rawEvents.teamId, teamId),
                  eq(rawEvents.source, 'email'),
                  sql`${rawEvents.sourceMetadata} ? 'message_id'`,
                  sql`(${rawEvents.sourceMetadata} ->> 'message_id') = ${input.messageId}`,
                ),
              )
              .limit(1);
            const existingRow = existing[0];
            if (!existingRow) return null;
            const meta = (existingRow.metadata ?? {}) as Record<string, unknown>;
            const rootId =
              typeof meta.thread_root_id === 'string' ? meta.thread_root_id : existingRow.id;
            return {
              id: existingRow.id,
              teamId,
              threadRootId: rootId,
              deduplicated: true,
            };
          }

          const rootId = parentRootId ?? row.id;
          if (!parentRootId) {
            // No parent found at insert time — stamp the row as its own root
            // so a later child can inherit it without an extra query.
            const patch = JSON.stringify({ thread_root_id: rootId });
            await tx
              .update(rawEvents)
              .set({
                sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${patch}::jsonb`,
              })
              .where(eq(rawEvents.id, row.id));
          }
          return { id: row.id, teamId: row.teamId, threadRootId: rootId, deduplicated: false };
        });
        if (result) {
          const [stored] = await db
            .select({ contentText: rawEvents.contentText, occurredAt: rawEvents.occurredAt })
            .from(rawEvents)
            .where(and(eq(rawEvents.teamId, teamId), eq(rawEvents.id, result.id)))
            .limit(1);
          if (!stored) throw new Error('Email event missing during reconciliation');
          await normalizeRawEventEvidence({ db, teamId, rawEventId: result.id });
          await reconcileLinkArtifactsForRawEvent(db, {
            teamId,
            rawEventId: result.id,
            text: stored.contentText,
            occurredAt: stored.occurredAt,
          });
        }
        return result;
      },

      async listMembers() {
        await ensureMember();
        return db
          .select({
            userId: teamMembers.userId,
            role: teamMembers.role,
            name: users.name,
            email: users.email,
            createdAt: teamMembers.createdAt,
          })
          .from(teamMembers)
          .innerJoin(users, eq(users.id, teamMembers.userId))
          .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.removedAt)))
          .orderBy(asc(teamMembers.createdAt));
      },

      /**
       * Fetch one event with its linked facts and entities. Used by the agent
       * `get_event` tool and by `/api/chat` citation expansion. Returns `null`
       * if the event isn't in this team OR if it isn't visible to this user —
       * the visibility filter runs at the SQL layer, so a leaked id from
       * another team or a private event from another user both resolve to
       * `null` indistinguishably (intentional: do not reveal existence).
       */
      async getEventWithFacts(id: string): Promise<EventWithFacts | null> {
        if (!UUID_RE.test(id)) return null;
        await ensureMember();
        const eventRows = await db
          .select()
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.id, id),
              eq(rawEvents.teamId, teamId),
              visibilityFilter,
              activeRawEventFilter,
            ),
          )
          .limit(1);
        const event = eventRows[0];
        if (!event) return null;
        const senderMap = await resolveSenderContexts(db, teamId, [event]);
        const senderInfo = senderMap.get(event.id);
        if (event.visibility !== 'team') {
          await recordScopedReadAudit(db, {
            teamId,
            actorUserId: userId,
            action: 'event.detail_read',
            targetType: 'raw_event',
            targetId: event.id,
            targetVisibility: event.visibility,
            targetOwnerUserId: event.visibilityOwnerUserId,
            targetVisibilityUserIds: event.visibilityUserIds,
            metadata: { source: event.source },
          });
        }

        const factRows = await db
          .select({
            id: factsTable.id,
            statement: factsTable.statement,
            confidence: factsTable.confidence,
            rawEventId: factsTable.rawEventId,
            extractedAt: factsTable.extractedAt,
          })
          .from(factsTable)
          .where(and(eq(factsTable.rawEventId, event.id), eq(factsTable.teamId, teamId)))
          .orderBy(desc(factsTable.extractedAt));

        const factIds = factRows.map((f) => f.id);
        const entityRows =
          factIds.length > 0
            ? await db
                .select({
                  id: entities.id,
                  canonicalName: entities.canonicalName,
                  type: entities.type,
                })
                .from(factEntities)
                .innerJoin(entities, eq(factEntities.entityId, entities.id))
                .where(
                  and(
                    inArray(factEntities.factId, factIds),
                    eq(entities.teamId, teamId),
                    isNull(entities.mergedIntoId),
                  ),
                )
                .groupBy(entities.id, entities.canonicalName, entities.type)
            : [];

        return {
          event: {
            id: event.id,
            occurredAt: event.occurredAt,
            source: event.source,
            authorUserId: event.authorUserId,
            sender: senderInfo?.sender ?? null,
            resolvedSenderObject: senderInfo?.resolvedSenderObject ?? null,
            senderResolutionStatus: senderInfo?.senderResolutionStatus ?? 'unresolved',
            contentText: event.contentText,
            contentAudioUrl: event.contentAudioUrl,
            visibility: event.visibility,
            visibilityOwnerUserId: event.visibilityOwnerUserId,
          },
          facts: factRows,
          entities: entityRows,
        };
      },

      /**
       * Resolve an entity by UUID or by canonical-name / alias (case-insensitive),
       * then load its facts + visibility-filtered source events + co-occurring
       * entities — the same payload the entity profile page renders. Single
       * source of truth: the profile page and the agent `get_entity` tool both
       * call this.
       *
       * Name resolution is exact case-insensitive on `canonical_name` OR alias
       * membership. Multi-match (e.g. a person "Apple" and a company "Apple")
       * resolves to the most recently updated row. Embedding-similarity match
       * remains deferred (see Phase 4/5 carryovers).
       */
      async getEntity(
        idOrName: string,
        opts: { factLimit?: number; coOccurringLimit?: number } = {},
      ): Promise<EntityProfile | null> {
        await ensureMember();
        const trimmed = idOrName.trim();
        if (!trimmed) return null;
        const factLimit = opts.factLimit ?? 200;
        const coLimit = opts.coOccurringLimit ?? 20;

        let entityRow: typeof entities.$inferSelect | undefined;
        if (UUID_RE.test(trimmed)) {
          // Explicit UUID lookup. If the UUID matches no row (or matches a
          // merged entity), do NOT fall through to name search — name
          // matching a UUID-shaped string against canonical_name is dead
          // code, and the fall-through used to mask "wrong team / merged"
          // as "name not found". Be honest and return null.
          const rows = await db
            .select()
            .from(entities)
            .where(
              and(
                eq(entities.id, trimmed),
                eq(entities.teamId, teamId),
                isNull(entities.mergedIntoId),
              ),
            )
            .limit(1);
          if (!rows[0]) return null;
          entityRow = rows[0];
        } else {
          // case-insensitive name OR alias-array contains
          const rows = await db
            .select()
            .from(entities)
            .where(
              and(
                eq(entities.teamId, teamId),
                isNull(entities.mergedIntoId),
                or(
                  sql`lower(${entities.canonicalName}) = lower(${trimmed})`,
                  sql`${entities.aliases} @> ${JSON.stringify([trimmed])}::jsonb`,
                ),
              ),
            )
            .orderBy(desc(entities.updatedAt))
            .limit(1);
          if (!rows[0]) return null;
          entityRow = rows[0];
        }

        const factRows = await db
          .select({
            id: factsTable.id,
            statement: factsTable.statement,
            confidence: factsTable.confidence,
            rawEventId: factsTable.rawEventId,
            extractedAt: factsTable.extractedAt,
          })
          .from(factsTable)
          .innerJoin(factEntities, eq(factEntities.factId, factsTable.id))
          .where(and(eq(factEntities.entityId, entityRow.id), eq(factsTable.teamId, teamId)))
          .orderBy(desc(factsTable.extractedAt))
          .limit(factLimit);

        const eventIds = Array.from(new Set(factRows.map((f) => f.rawEventId)));
        const eventRows =
          eventIds.length > 0
            ? await db
                .select({
                  id: rawEvents.id,
                  occurredAt: rawEvents.occurredAt,
                  source: rawEvents.source,
                  authorUserId: rawEvents.authorUserId,
                  sourceMetadata: rawEvents.sourceMetadata,
                  contentText: rawEvents.contentText,
                  contentAudioUrl: rawEvents.contentAudioUrl,
                  authorName: users.name,
                  authorEmail: users.email,
                })
                .from(rawEvents)
                .leftJoin(users, eq(rawEvents.authorUserId, users.id))
                .where(
                  and(
                    inArray(rawEvents.id, eventIds),
                    eq(rawEvents.teamId, teamId),
                    visibilityFilter,
                    activeRawEventFilter,
                  ),
                )
                .orderBy(desc(rawEvents.occurredAt))
            : [];
        const senderMap = await resolveSenderContexts(db, teamId, eventRows);

        const visibleEventIds = new Set(eventRows.map((e) => e.id));
        const visibleFacts = factRows.filter((f) => visibleEventIds.has(f.rawEventId));
        const visibleFactIds = visibleFacts.map((f) => f.id);

        const coRows =
          visibleFactIds.length > 0
            ? await db
                .select({
                  id: entities.id,
                  canonicalName: entities.canonicalName,
                  type: entities.type,
                  count: sql<number>`COUNT(*)::int`,
                })
                .from(factEntities)
                .innerJoin(entities, eq(factEntities.entityId, entities.id))
                .where(
                  and(
                    inArray(factEntities.factId, visibleFactIds),
                    ne(factEntities.entityId, entityRow.id),
                    eq(entities.teamId, teamId),
                    isNull(entities.mergedIntoId),
                  ),
                )
                .groupBy(entities.id, entities.canonicalName, entities.type)
                .orderBy(sql`COUNT(*) DESC`)
                .limit(coLimit)
            : [];

        const aliases = Array.isArray(entityRow.aliases)
          ? (entityRow.aliases as unknown[]).filter((v): v is string => typeof v === 'string')
          : [];
        const metadata =
          entityRow.metadata && typeof entityRow.metadata === 'object'
            ? (entityRow.metadata as Record<string, unknown>)
            : {};

        return {
          entity: {
            id: entityRow.id,
            type: entityRow.type,
            canonicalName: entityRow.canonicalName,
            aliases,
            metadata,
          },
          facts: visibleFacts,
          events: eventRows.map((event) => {
            const senderInfo = senderMap.get(event.id);
            return {
              ...event,
              sender: senderInfo?.sender ?? null,
              resolvedSenderObject: senderInfo?.resolvedSenderObject ?? null,
              senderResolutionStatus: senderInfo?.senderResolutionStatus ?? 'unresolved',
            };
          }),
          coOccurring: coRows,
        };
      },

      /**
       * Semantic search across the team's events. Embeds the query, runs a
       * filtered Qdrant search (team_id + visibility baked into the wrapper),
       * dedups by event_id, then hydrates from Postgres via `getEventsByIds`
       * — the second-line-of-defense visibility filter at the SQL layer.
       *
       * This collapses what used to live inline in the legacy search endpoint so
       * the agent's `search_timeline` tool and app search share one implementation.
       * The dedup invariant matters: a fact-level point and its parent event
       * point can both match; we merge entity_ids across them so the UI doesn't
       * silently drop entity badges.
       */
      async embedEventQuery(query: string): Promise<number[]> {
        await ensureMember();
        return semanticSearch.embedQuery(query);
      },

      async searchEvents(input: SearchEventsInput): Promise<SearchEventResult[]> {
        await ensureMember();
        const balanced = balancedRanking(input, input.eventIds !== undefined);
        const rankingNow = input.rankingNow ?? new Date();
        const searchFn = semanticSearch.search;
        const vector = input.queryVector ?? (await semanticSearch.embedQuery(input.query));
        if (input.source && input.senderSource && input.source !== input.senderSource) return [];
        if (input.eventIds?.length === 0) return [];

        const searchOpts: SearchOpts = {
          operation: input.operation ?? {},
          limit: balanced ? FRESHNESS_CANDIDATE_LIMIT : (input.limit ?? 20),
        };
        if (!input.from && !input.to && !input.eventIds)
          searchOpts.obsoleteWebsiteEventIds = await obsoleteWebsiteEventIds(db, teamId);
        if (input.offset && !balanced) searchOpts.offset = input.offset;
        if (input.from) searchOpts.from = input.from;
        if (input.to) searchOpts.to = input.to;
        const sourceFilter = input.source ?? input.senderSource;
        if (sourceFilter) searchOpts.source = sourceFilter;
        if (input.entityIds) searchOpts.entityIds = input.entityIds;
        if (input.eventIds) searchOpts.eventIds = input.eventIds;
        // Timeline search includes event-backed captured-file representations
        // by default. Curated documents stay in search_documents.
        if (input.sourceKind) {
          searchOpts.sourceKind = input.sourceKind;
        } else {
          // Integration events embed as `integration_event`; leaving them out
          // hides every connected tool from default timeline search.
          searchOpts.sourceKind = [
            'raw_event',
            'integration_event',
            'fact',
            'doc_chunk',
            'meeting_chunk',
          ];
          searchOpts.fileKinds = ['captured'];
        }

        const { hits: candidateHits, usedSqlSenderFilter } = await searchSenderFilteredHits({
          searchInput: input,
          vector,
          searchOpts,
          searchFn,
        });
        const hits = balanced
          ? candidateHits
              .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
              .slice(0, FRESHNESS_CANDIDATE_LIMIT)
          : candidateHits;
        input.onCandidateCount?.(hits.length);
        input.onRanking?.(rankingSummary(balanced, candidateHits.length));

        // Dedupe by event_id. Keep highest score; collect fact_ids; merge
        // entity_ids across event-level + fact-level points on the same event.
        const dedup = new Map<string, SearchEventResult>();
        const docChunkIdsByEvent = new Map<string, string[]>();
        const meetingChunkIdsByEvent = new Map<string, string[]>();
        for (const hit of hits) {
          // Defense in depth: Qdrant's wrapper already filters team_id, but
          // verify here so a misconfigured payload can't leak across teams.
          if (hit.payload.team_id !== teamId) continue;
          // Skip non-event-anchored hits (object/object_note/object_change/
          // entity scopes write event_id=null). This hydration pipeline
          // resolves results via getEventsByIds, so a null event_id has
          // nothing to hydrate; the workspace-graph kinds need a separate
          // helper. Without this check, null keys collide in the dedup map.
          if (!hit.payload.event_id) continue;
          // Qdrant payloads CAN drift — schema changes, manual point edits,
          // older embed worker versions. Spread on undefined throws and kills
          // the whole search. Treat each field as best-effort.
          const entityIds = Array.isArray(hit.payload.entity_ids) ? hit.payload.entity_ids : [];
          const factId = hit.payload.fact_id ?? null;
          const docChunkId =
            hit.payload.source_kind === 'doc_chunk' ? hit.payload.document_chunk_id : null;
          const meetingChunkId =
            hit.payload.source_kind === 'meeting_chunk' ? hit.payload.meeting_chunk_id : null;
          const existing = dedup.get(hit.payload.event_id);
          if (existing) {
            if (hit.score > existing.score) existing.score = hit.score;
            if (factId && !existing.factIds.includes(factId)) existing.factIds.push(factId);
            if (docChunkId) {
              const chunkIds = docChunkIdsByEvent.get(hit.payload.event_id) ?? [];
              if (!chunkIds.includes(docChunkId)) {
                chunkIds.push(docChunkId);
                docChunkIdsByEvent.set(hit.payload.event_id, chunkIds);
              }
            }
            if (meetingChunkId) {
              const chunkIds = meetingChunkIdsByEvent.get(hit.payload.event_id) ?? [];
              if (!chunkIds.includes(meetingChunkId)) {
                chunkIds.push(meetingChunkId);
                meetingChunkIdsByEvent.set(hit.payload.event_id, chunkIds);
              }
            }
            for (const entId of entityIds) {
              if (!existing.entityIds.includes(entId)) existing.entityIds.push(entId);
            }
            continue;
          }
          dedup.set(hit.payload.event_id, {
            eventId: hit.payload.event_id,
            factIds: factId ? [factId] : [],
            score: hit.score,
            occurredAt: hit.payload.occurred_at,
            source: hit.payload.source,
            authorUserId: hit.payload.author_user_id,
            entityIds: [...entityIds],
            snippet: '',
            sender: null,
            resolvedSenderObject: null,
            senderResolutionStatus: 'unresolved',
          });
          if (docChunkId) docChunkIdsByEvent.set(hit.payload.event_id, [docChunkId]);
          if (meetingChunkId) meetingChunkIdsByEvent.set(hit.payload.event_id, [meetingChunkId]);
        }

        const orderedEventIds = Array.from(dedup.values())
          .sort((a, b) => b.score - a.score)
          .map((r) => r.eventId);
        if (orderedEventIds.length === 0) return [];

        // Hydrate via the shared getEventsByIds helper — same SQL the public
        // method runs, so the visibility filter can't drift across the two
        // call sites.
        const accessibleEvents = await getEventsByIdsImpl(orderedEventIds);
        const senderMap = await resolveSenderContexts(db, teamId, accessibleEvents);
        const eventMap = new Map<string, (typeof accessibleEvents)[number]>();
        for (const ev of accessibleEvents) eventMap.set(ev.id, ev);
        const accessibleEventIds = accessibleEvents.map((event) => event.id);
        const clusterByEventId =
          await hydrateArtifactClustersForVisibleEventIds(accessibleEventIds);

        const allFactIds = Array.from(dedup.values()).flatMap((r) => r.factIds);
        const factRows =
          allFactIds.length > 0
            ? await db
                .select({
                  id: factsTable.id,
                  statement: factsTable.statement,
                  teamId: factsTable.teamId,
                  rawEventId: factsTable.rawEventId,
                })
                .from(factsTable)
                .where(inArray(factsTable.id, allFactIds))
            : [];
        const factMap = new Map<string, (typeof factRows)[number]>();
        for (const f of factRows) {
          // Cross-team fact id from a stale Qdrant write must not leak.
          if (f.teamId === teamId) factMap.set(f.id, f);
        }

        const allDocChunkIds = Array.from(docChunkIdsByEvent.values()).flat();
        const docChunkRows =
          allDocChunkIds.length > 0
            ? await db
                .select({
                  id: documentChunks.id,
                  text: documentChunks.text,
                  representationKind: documentChunks.representationKind,
                  documentId: documentChunks.documentId,
                  teamId: documentChunks.teamId,
                })
                .from(documentChunks)
                .innerJoin(documents, eq(documents.id, documentChunks.documentId))
                .where(
                  and(
                    inArray(documentChunks.id, allDocChunkIds),
                    eq(documentChunks.teamId, teamId),
                    eq(documents.fileKind, 'captured'),
                    isNull(documents.deletedAt),
                  ),
                )
            : [];
        const docChunkMap = new Map(docChunkRows.map((chunk) => [chunk.id, chunk]));
        const allMeetingChunkIds = Array.from(meetingChunkIdsByEvent.values()).flat();
        const meetingChunkRows =
          allMeetingChunkIds.length > 0
            ? await db
                .select({
                  id: meetingTranscriptChunks.id,
                  text: meetingTranscriptChunks.text,
                  speaker: meetingTranscriptChunks.speaker,
                  teamId: meetingTranscriptChunks.teamId,
                })
                .from(meetingTranscriptChunks)
                // Transcript text follows the meeting's audience, not only the
                // parent event's: revalidate it before it becomes a snippet.
                .innerJoin(meetings, eq(meetings.id, meetingTranscriptChunks.meetingId))
                .where(
                  and(
                    inArray(meetingTranscriptChunks.id, allMeetingChunkIds),
                    eq(meetingTranscriptChunks.teamId, teamId),
                    eq(meetings.teamId, teamId),
                    meetingVisibleToUser(userId),
                  ),
                )
            : [];
        const meetingChunkMap = new Map(meetingChunkRows.map((chunk) => [chunk.id, chunk]));

        const results: SearchEventResult[] = [];
        for (const eventId of orderedEventIds) {
          const ev = eventMap.get(eventId);
          if (!ev) continue;
          if (input.source && ev.source !== input.source) continue;
          if (input.from && ev.occurredAt < input.from) continue;
          if (input.to && ev.occurredAt >= input.to) continue;
          const senderInfo = senderMap.get(ev.id);
          if (
            !usedSqlSenderFilter &&
            input.personObjectId &&
            senderInfo?.resolvedSenderObject?.id !== input.personObjectId
          ) {
            continue;
          }
          if (!usedSqlSenderFilter && input.senderHandle) {
            const needle = input.senderHandle.replace(/^@/, '').toLowerCase();
            const senderHaystack = [
              senderInfo?.sender?.handle?.replace(/^@/, '').toLowerCase(),
              senderInfo?.sender?.externalId?.toLowerCase(),
            ].filter(Boolean);
            if (!senderHaystack.includes(needle)) continue;
          }
          if (input.senderSource && ev.source !== input.senderSource) continue;
          const row = dedup.get(eventId);
          if (!row) continue;
          const verifiedFactIds = row.factIds.filter((fid) => factMap.has(fid));
          const factSnippet = verifiedFactIds
            .map((fid) => factMap.get(fid)?.statement)
            .filter((s): s is string => Boolean(s))
            .join(' · ');
          const docSnippet = (docChunkIdsByEvent.get(eventId) ?? [])
            .map((id) => docChunkMap.get(id))
            .filter((chunk): chunk is NonNullable<typeof chunk> => Boolean(chunk))
            .map((chunk) => `${chunk.representationKind.replace(/_/g, ' ')}: ${chunk.text}`)
            .join(' · ');
          const meetingSnippet = (meetingChunkIdsByEvent.get(eventId) ?? [])
            .map((id) => meetingChunkMap.get(id))
            .filter((chunk): chunk is NonNullable<typeof chunk> => Boolean(chunk))
            .map((chunk) => (chunk.speaker ? `${chunk.speaker}: ${chunk.text}` : chunk.text))
            .join(' · ');
          const snippet =
            factSnippet ||
            (meetingSnippet ? meetingSnippet.slice(0, 240) : '') ||
            (docSnippet ? docSnippet.slice(0, 240) : '') ||
            (ev.contentText ? ev.contentText.slice(0, 240) : '[audio event — no transcript]');
          const evidenceDate = eventEvidenceDate(ev.source, ev.occurredAt, ev.sourceMetadata);
          results.push({
            eventId: ev.id,
            factIds: verifiedFactIds,
            score: row.score,
            ranking: evidenceRanking(
              row.score,
              evidenceDate.date,
              evidenceDate.basis,
              rankingNow,
              balanced,
              balanced && hits.length >= FRESHNESS_CANDIDATE_LIMIT,
            ),
            occurredAt: ev.occurredAt.toISOString(),
            source: ev.source,
            authorUserId: ev.authorUserId,
            sender: senderInfo?.sender ?? null,
            resolvedSenderObject: senderInfo?.resolvedSenderObject ?? null,
            senderResolutionStatus: senderInfo?.senderResolutionStatus ?? 'unresolved',
            entityIds: row.entityIds,
            snippet,
            artifactCluster: clusterByEventId.get(ev.id) ?? null,
          });
          if (!balanced && results.length >= (input.limit ?? 20)) break;
        }
        if (balanced) {
          results.sort((a, b) =>
            compareEvidence(
              { ...a, id: a.eventId, ranking: a.ranking },
              { ...b, id: b.eventId, ranking: b.ranking },
            ),
          );
          return results.slice(input.offset ?? 0, (input.offset ?? 0) + (input.limit ?? 20));
        }
        return results;
      },

      async searchObjectNotes(input: {
        operation?: QdrantOperationContext;
        query: string;
        objectId?: string;
        updatedAfter?: Date;
        updatedBefore?: Date;
        excludeArchived?: boolean;
        useObjectUpdatedAt?: boolean;
        onCandidateLimitReached?: () => void;
        limit?: number;
      }): Promise<SearchObjectNoteResult[]> {
        await ensureMember();
        const limit = Math.min(Math.max(input.limit ?? 10, 1), 20);
        const objectConditions = [
          eq(entities.teamId, teamId),
          isNull(entities.mergedIntoId),
          input.objectId ? eq(entities.id, input.objectId) : undefined,
          input.excludeArchived ? isNull(entities.archivedAt) : undefined,
          input.updatedAfter ? gte(entities.updatedAt, input.updatedAfter) : undefined,
          input.updatedBefore ? lt(entities.updatedAt, input.updatedBefore) : undefined,
        ];
        let objectIds: string[] | undefined;
        if (input.updatedAfter || input.updatedBefore) {
          const objectLimit = 500;
          const eligibleObjects = await db
            .selectDistinct({ id: entities.id, updatedAt: entities.updatedAt })
            .from(entities)
            .innerJoin(
              objectNotes,
              and(
                eq(objectNotes.entityId, entities.id),
                eq(objectNotes.teamId, teamId),
                isNull(objectNotes.deletedAt),
              ),
            )
            .where(and(...objectConditions))
            .orderBy(desc(entities.updatedAt), entities.id)
            .limit(objectLimit + 1);
          if (!eligibleObjects.length) return [];
          if (eligibleObjects.length > objectLimit) input.onCandidateLimitReached?.();
          objectIds = eligibleObjects.slice(0, objectLimit).map((object) => object.id);
        }
        const vector = await semanticSearch.embedQuery(input.query);
        const hits = await semanticSearch.search(teamId, userId, vector, {
          limit: limit * 3,
          operation: input.operation ?? {},
          sourceKind: 'object_note',
          ...(objectIds ? { objectIds } : {}),
        });

        const orderedNoteIds: string[] = [];
        const scoreByNoteId = new Map<string, number>();
        for (const hit of hits) {
          if (hit.payload.team_id !== teamId) continue;
          if (hit.payload.source_kind !== 'object_note') continue;
          const noteId = hit.payload.note_id;
          const objectId = hit.payload.object_id;
          if (!noteId || !objectId) continue;
          if (input.objectId && objectId !== input.objectId) continue;
          if (!scoreByNoteId.has(noteId)) orderedNoteIds.push(noteId);
          const previous = scoreByNoteId.get(noteId) ?? Number.NEGATIVE_INFINITY;
          if (hit.score > previous) scoreByNoteId.set(noteId, hit.score);
        }
        if (orderedNoteIds.length === 0) return [];

        const noteRows = await db
          .select({
            noteId: objectNotes.id,
            objectId: objectNotes.entityId,
            body: objectNotes.body,
            updatedAt: input.useObjectUpdatedAt ? entities.updatedAt : objectNotes.updatedAt,
            objectName: entities.canonicalName,
            objectType: entities.type,
          })
          .from(objectNotes)
          .innerJoin(entities, eq(entities.id, objectNotes.entityId))
          .where(
            and(
              eq(objectNotes.teamId, teamId),
              isNull(objectNotes.deletedAt),
              ...objectConditions,
              inArray(objectNotes.id, orderedNoteIds),
            ),
          );
        const noteMap = new Map(noteRows.map((row) => [row.noteId, row]));

        const auditRows = await db
          .select({
            noteId: sql<string>`${rawEvents.sourceMetadata} ->> 'note_id'`,
            suggestionItemId: sql<
              string | null
            >`${rawEvents.sourceMetadata} ->> 'agent_suggestion_item_id'`,
          })
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.teamId, teamId),
              eq(rawEvents.source, 'system'),
              inArray(sql<string>`${rawEvents.sourceMetadata} ->> 'note_id'`, orderedNoteIds),
              sql`${rawEvents.sourceMetadata} ->> 'kind' in ('object_note_create', 'object_note_update')`,
            ),
          );
        const itemToNoteIds = new Map<string, string[]>();
        for (const row of auditRows) {
          if (!row.suggestionItemId || !row.noteId) continue;
          const existing = itemToNoteIds.get(row.suggestionItemId) ?? [];
          existing.push(row.noteId);
          itemToNoteIds.set(row.suggestionItemId, existing);
        }

        const evidenceByNoteId = new Map<string, SearchObjectNoteEvidence[]>();
        const suggestionItemIds = Array.from(itemToNoteIds.keys());
        if (suggestionItemIds.length > 0) {
          const itemRows = await db
            .select({
              itemId: agentSuggestionItems.id,
              suggestionId: agentSuggestionItems.suggestionId,
            })
            .from(agentSuggestionItems)
            .where(inArray(agentSuggestionItems.id, suggestionItemIds));
          const suggestionIds = Array.from(new Set(itemRows.map((row) => row.suggestionId)));
          const suggestionIdToNoteIds = new Map<string, string[]>();
          for (const row of itemRows) {
            const noteIds = itemToNoteIds.get(row.itemId) ?? [];
            const existing = suggestionIdToNoteIds.get(row.suggestionId) ?? [];
            existing.push(...noteIds);
            suggestionIdToNoteIds.set(row.suggestionId, existing);
          }
          if (suggestionIds.length > 0) {
            const evidenceRows = await db
              .select({
                suggestionId: agentSuggestionEvidence.suggestionId,
                rawEventId: agentSuggestionEvidence.rawEventId,
                quote: agentSuggestionEvidence.quote,
              })
              .from(agentSuggestionEvidence)
              .where(inArray(agentSuggestionEvidence.suggestionId, suggestionIds));
            for (const row of evidenceRows) {
              for (const noteId of suggestionIdToNoteIds.get(row.suggestionId) ?? []) {
                const existing = evidenceByNoteId.get(noteId) ?? [];
                if (!existing.some((ev) => ev.rawEventId === row.rawEventId)) {
                  existing.push({ rawEventId: row.rawEventId, quote: row.quote });
                }
                evidenceByNoteId.set(noteId, existing);
              }
            }
          }
        }

        const results: SearchObjectNoteResult[] = [];
        for (const noteId of orderedNoteIds) {
          const row = noteMap.get(noteId);
          if (!row) continue;
          results.push({
            noteId: row.noteId,
            objectId: row.objectId,
            objectName: row.objectName,
            objectType: row.objectType,
            body: row.body,
            score: scoreByNoteId.get(noteId) ?? 0,
            updatedAt: row.updatedAt.toISOString(),
            evidence: evidenceByNoteId.get(noteId) ?? [],
          });
          if (results.length >= limit) break;
        }
        return results;
      },
    },
    documents: documentScope,
    meetings: meetingScope,
    objects: objectScope,
    conversations: conversationSurfaceScope,
    boards: boardScope,
    boardImports: createBoardImportScope(db, core),
    boardQualification: createBoardQualificationScope(
      db,
      core,
      (transactionDb): ReturnType<typeof createSuggestionScope> =>
        withTeam(transactionDb, teamId, userId, deps).suggestions,
    ),
    pins: pinScope,
    suggestions: suggestionScope,
    engineMaintenance: createEngineMaintenanceScope(db, core),
    reconciliation: createReconciliationScope({ db, scope: core }),
    integrations: integrationScope,
    mcpOAuth: mcpOAuthScope,
    mcpOutbound: mcpOutboundScope,
    evaluationTracing: createEvaluationTracingScope({ db, teamId, userId, ensureMember }),
    diagnostics: createDiagnosticScope({ db, teamId, userId, ensureMember }),
    agentReporting: createAgentReportingScope({ db, teamId, userId, ensureMember }),
    ingestWebhooks: ingestWebhookScope,
    onboarding: onboardingScope,
    websites: createWebsiteScope({
      db,
      teamId,
      userId,
      ensureMember,
      ...(deps.websitePrincipal ? { principal: deps.websitePrincipal } : {}),
    }),
    billing: billingScope,
    lifecycle: createTeamLifecycleScope(db, core, {
      system: deps.skipMembershipCheck === true,
      integrationsFor: (tx, actorUserId): ReturnType<LifecycleIntegrationCleanup> =>
        withTeam(tx, teamId, actorUserId, { skipMembershipCheck: true }).integrations,
    }),
    billingOperator: createBillingOperatorScope({ db, teamId }),
    calendar: calendarScope,
    jobRecovery: jobRecoveryScope,
    handoffs: createHandoffScope(db, teamId, userId, ensureMember),
    updates: createUpdateScope({ db, teamId, userId, ensureMember }),
    updatePreferences: createUpdatePreferencesScope(db, teamId, userId, ensureMember),
    savedViews: createSavedWorkViewScope({
      db,
      teamId,
      userId,
      ensureMember,
      objects: objectScope,
      boards: boardScope,
      calendar: calendarScope,
      suggestions: suggestionScope,
    }),
    sourceHealth: createSourceHealthScope(db, teamId, userId, ensureMember),
    audit: auditScope,
    telegram: telegramScope,
  };
  return guardOperatorScope(
    db,
    teamId,
    userId,
    guardedScope,
    WORKSPACE_OPERATOR_POLICY,
    '',
    deps.skipMembershipCheck,
  );
}

export type TeamScope = ReturnType<typeof withTeam>;
