import { createHash } from 'node:crypto';

import { PRIVACY_VERSION, TERMS_VERSION } from '@timeline/shared/legal-versions';

import {
  DEMO_DATES,
  DEMO_SEED_NOW_METADATA_KEY,
  DEMO_TIME_OFFSETS,
  demoSeedNowIso,
  isoAt,
  readDemoSeedNowFromMetadata,
  resolveDemoOffsetFromReference,
  setDemoSeedNow,
  teamDate,
  type DemoTimeOffset,
} from './demo-clock.js';

export const LOCAL_DEV_SEED_OVERRIDE = 'I_UNDERSTAND_THIS_SEEDS_KNOWN_DEV_CREDENTIALS';
export const LOCAL_DEV_SEED_STORAGE_OVERRIDE =
  'I_UNDERSTAND_THIS_WRITES_DEMO_DATA_TO_ISOLATED_STORAGE';
export const LOCAL_DEMO_DOCUMENTS_BUCKET = 'timeline-documents';

export const DEMO_FIXTURE_VERSION = 'demo-seed-v1';

export const DEMO_LOGIN_PASSWORD = 'timeline-dev';

export const DEMO_TEAM_SLUG = 'acme-labs';

export const DEMO_IDS = {
  owner: '10000000-0000-4000-8000-000000000001',
  member: '10000000-0000-4000-8000-000000000002',
  team: '20000000-0000-4000-8000-000000000001',
  linearIntegration: '40000000-0000-4000-8000-000000000002',
  linearSelection: '60000000-0000-4000-8000-000000000002',
  eventNote: '91000000-0000-4000-8000-000000000001',
  eventEmail: '91000000-0000-4000-8000-000000000002',
  eventMeeting: '91000000-0000-4000-8000-000000000003',
  eventProvider: '91000000-0000-4000-8000-000000000004',
  objectPilot: 'a3000000-0000-4000-8000-000000000001',
  objectDelivery: 'a3000000-0000-4000-8000-000000000002',
  objectDecision: 'a3000000-0000-4000-8000-000000000003',
  clusterPilot: 'e3000000-0000-4000-8000-000000000001',
  clusterDelivery: 'e3000000-0000-4000-8000-000000000002',
  clusterDecision: 'e3000000-0000-4000-8000-000000000003',
  factCommitment: 'c3000000-0000-4000-8000-000000000001',
  factHandoff: 'c3000000-0000-4000-8000-000000000002',
  factDecision: 'c3000000-0000-4000-8000-000000000003',
  factBlocker: 'c3000000-0000-4000-8000-000000000004',
  factStatus: 'c3000000-0000-4000-8000-000000000005',
  evidenceNote: 'f3000000-0000-4000-8000-000000000001',
  evidenceEmail: 'f3000000-0000-4000-8000-000000000002',
  evidenceMeeting: 'f3000000-0000-4000-8000-000000000003',
  evidenceProvider: 'f3000000-0000-4000-8000-000000000004',
  associationNote: 'f4000000-0000-4000-8000-000000000001',
  associationCommitment: 'f4000000-0000-4000-8000-000000000002',
  associationHandoff: 'f4000000-0000-4000-8000-000000000003',
  associationDecision: 'f4000000-0000-4000-8000-000000000004',
  associationBlocker: 'f4000000-0000-4000-8000-000000000005',
  associationStatus: 'f4000000-0000-4000-8000-000000000006',
  document: '44000000-0000-4000-8000-000000000001',
  documentVersion: '44000000-0000-4000-8000-000000000002',
  documentChunk: '44000000-0000-4000-8000-000000000003',
  meeting: '55000000-0000-4000-8000-000000000001',
  meetingChunk: '55000000-0000-4000-8000-000000000002',
  emptyUser: '10000000-0000-4000-8000-000000000010',
  emptyTeam: '20000000-0000-4000-8000-000000000010',
} as const;

export const EMPTY_DEMO_LOGIN = {
  id: DEMO_IDS.emptyUser,
  name: 'Noah Blake',
  email: 'onboarding@timeline.dev',
  role: 'owner' as const,
  teamSlug: 'blank-workspace',
  teamName: "Noah Blake's Team",
} as const;

export function getDemoTimes(): {
  note: string;
  email: string;
  meeting: string;
  meetingEnd: string;
  provider: string;
} {
  return {
    note: isoAt(DEMO_TIME_OFFSETS.note.days, DEMO_TIME_OFFSETS.note.time),
    email: isoAt(DEMO_TIME_OFFSETS.email.days, DEMO_TIME_OFFSETS.email.time),
    meeting: isoAt(DEMO_TIME_OFFSETS.meeting.days, DEMO_TIME_OFFSETS.meeting.time),
    meetingEnd: isoAt(DEMO_TIME_OFFSETS.meetingEnd.days, DEMO_TIME_OFFSETS.meetingEnd.time),
    provider: isoAt(DEMO_TIME_OFFSETS.provider.days, DEMO_TIME_OFFSETS.provider.time),
  };
}

export let DEMO_TIMES = getDemoTimes();

export const DEMO_LOGINS = [
  {
    id: DEMO_IDS.owner,
    name: 'Avery Timeline',
    email: 'owner@timeline.dev',
    role: 'owner',
  },
  {
    id: DEMO_IDS.member,
    name: 'Mika Product',
    email: 'member@timeline.dev',
    role: 'member',
  },
] as const;

export const DEMO_DOCUMENT_OBJECT_KEY = `${DEMO_IDS.team}/documents/demo-seed/northstar-handoff/v1.txt`;
export const DEMO_DOCUMENT_CONTENT_TYPE = 'text/plain';

function buildDemoDocumentText(): string {
  return `Northstar pilot handoff: Avery transfers export validation to Mika. Customer launch review is ${teamDate(DEMO_DATES.incidentReview, 'md')}. CSV fallback is approved; field-mapping confirmation is still required.`;
}

function buildDemoFacts() {
  return {
    commitment: `Northstar Works committed to send the final sample export by ${teamDate(DEMO_DATES.exportDue, 'md')}.`,
    handoff: 'Avery handed Northstar export validation to Mika.',
    decision: 'The team decided to use the CSV fallback for the Northstar pilot.',
    blocker: 'Northstar export validation is blocked pending field-mapping confirmation.',
    status: 'The Northstar pilot export task is currently blocked and owned by Mika.',
  } as const;
}

export let DEMO_DOCUMENT_TEXT = buildDemoDocumentText();
export let DEMO_DOCUMENT_BYTE_SIZE = Buffer.byteLength(DEMO_DOCUMENT_TEXT);
export let DEMO_DOCUMENT_CHECKSUM_SHA256 = createHash('sha256')
  .update(DEMO_DOCUMENT_TEXT)
  .digest('hex');

export const DEMO_SOURCE_REFS = {
  note: 'inline://timeline/demo-seed/slack/northstar-kickoff-note',
  email: 'inline://timeline/demo-seed/email/northstar-export-commitment',
  meeting: 'inline://timeline/demo-seed/meeting/northstar-handoff-review',
  provider: 'inline://timeline/demo-seed/linear/NORTH-42',
} as const;

export let DEMO_FACTS = buildDemoFacts();

export interface DemoSeedEvent {
  id: string;
  source: string;
  contentText: string;
  occurredAt: string;
  sourcePayloadRef: string;
}

function buildDemoEvents(): DemoSeedEvent[] {
  const times = getDemoTimes();
  return [
    {
      id: DEMO_IDS.eventNote,
      source: 'slack',
      contentText: `Explicit note from Avery: Northstar pilot review is ${teamDate(DEMO_DATES.incidentReview, 'md')}. Keep the export path narrow and evidence-backed.`,
      occurredAt: times.note,
      sourcePayloadRef: DEMO_SOURCE_REFS.note,
    },
    {
      id: DEMO_IDS.eventEmail,
      source: 'email',
      contentText: `Email from Elena Park at Northstar Works: We will send the final sample export by ${teamDate(DEMO_DATES.exportDue, 'md')} for the pilot review. Attached: Northstar pilot handoff brief.`,
      occurredAt: times.email,
      sourcePayloadRef: DEMO_SOURCE_REFS.email,
    },
    {
      id: DEMO_IDS.eventMeeting,
      source: 'meeting',
      contentText:
        'Northstar pilot review transcript: Avery handed export validation to Mika. The team decided to use the CSV fallback. Field-mapping confirmation remains unresolved.',
      occurredAt: times.meeting,
      sourcePayloadRef: DEMO_SOURCE_REFS.meeting,
    },
    {
      id: DEMO_IDS.eventProvider,
      source: 'integration',
      contentText:
        'Linear issue NORTH-42 moved to Blocked: Validate Northstar pilot export. Owner: Mika. Blocker: waiting for field-mapping confirmation.',
      occurredAt: times.provider,
      sourcePayloadRef: DEMO_SOURCE_REFS.provider,
    },
  ];
}

export let DEMO_EVENTS = buildDemoEvents();

export function refreshDemoFixture(): void {
  DEMO_TIMES = getDemoTimes();
  DEMO_DOCUMENT_TEXT = buildDemoDocumentText();
  DEMO_DOCUMENT_BYTE_SIZE = Buffer.byteLength(DEMO_DOCUMENT_TEXT);
  DEMO_DOCUMENT_CHECKSUM_SHA256 = createHash('sha256').update(DEMO_DOCUMENT_TEXT).digest('hex');
  DEMO_FACTS = buildDemoFacts();
  DEMO_SUPPORT = buildDemoSupport();
  DEMO_EVENTS = buildDemoEvents();
}

function readStampedDemoSeedNow(events: ReadonlyArray<{ sourceMetadata?: unknown }>): Date | null {
  return events
    .map((row) =>
      readDemoSeedNowFromMetadata(
        row.sourceMetadata && typeof row.sourceMetadata === 'object'
          ? (row.sourceMetadata as Record<string, unknown>)
          : null,
      ),
    )
    .find((value): value is Date => value !== null);
}

/**
 * First `dev:seed` uses `now`. A later rerun reuses persisted `demo_seed_now`
 * so onConflictDoNothing Northstar events stay aligned with meetings, facts,
 * and document bytes that would otherwise refresh against a new clock.
 */
export function adoptDemoSeedClock(
  events: ReadonlyArray<{ sourceMetadata?: unknown }>,
  now = new Date(),
): Date {
  const clock = readStampedDemoSeedNow(events) ?? now;
  setDemoSeedNow(clock);
  refreshDemoFixture();
  return clock;
}

export function hydrateDemoSeedClock(
  events: ReadonlyArray<{ sourceMetadata: Record<string, unknown> }>,
): Date {
  const stamped = readStampedDemoSeedNow(events);
  if (!stamped) {
    throw new Error('Demo fixture is missing persisted demo_seed_now on seeded events');
  }
  return adoptDemoSeedClock(events, stamped);
}

export function demoBillingPeriod(seedRunAt: Date): {
  periodStartedAt: Date;
  periodEndsAt: Date;
} {
  const year = seedRunAt.getUTCFullYear();
  const month = seedRunAt.getUTCMonth();
  return {
    periodStartedAt: new Date(Date.UTC(year, month, 1)),
    periodEndsAt: new Date(Date.UTC(year, month + 1, 1)),
  };
}

export const DEMO_ENTITIES = [
  {
    id: DEMO_IDS.objectPilot,
    type: 'project',
    canonicalName: 'Northstar pilot',
    status: 'active',
    stage: 'pilot_review',
    ownerUserId: DEMO_IDS.owner,
    assigneeUserId: null,
  },
  {
    id: DEMO_IDS.objectDelivery,
    type: 'task',
    canonicalName: 'Validate Northstar pilot export',
    status: 'blocked',
    stage: 'blocked',
    ownerUserId: DEMO_IDS.member,
    assigneeUserId: DEMO_IDS.member,
  },
  {
    id: DEMO_IDS.objectDecision,
    type: 'decision',
    canonicalName: 'Use CSV fallback for Northstar pilot',
    status: 'accepted',
    stage: 'decided',
    ownerUserId: DEMO_IDS.owner,
    assigneeUserId: null,
  },
] as const;

function buildDemoSupport() {
  return [
    {
      label: 'customer commitment',
      factId: DEMO_IDS.factCommitment,
      statement: DEMO_FACTS.commitment,
      eventId: DEMO_IDS.eventEmail,
      entityId: DEMO_IDS.objectPilot,
      evidenceId: DEMO_IDS.evidenceEmail,
      associationId: DEMO_IDS.associationCommitment,
      clusterId: DEMO_IDS.clusterPilot,
      associationRole: 'update',
    },
    {
      label: 'handoff',
      factId: DEMO_IDS.factHandoff,
      statement: DEMO_FACTS.handoff,
      eventId: DEMO_IDS.eventMeeting,
      entityId: DEMO_IDS.objectDelivery,
      evidenceId: DEMO_IDS.evidenceMeeting,
      associationId: DEMO_IDS.associationHandoff,
      clusterId: DEMO_IDS.clusterDelivery,
      associationRole: 'update',
    },
    {
      label: 'decision',
      factId: DEMO_IDS.factDecision,
      statement: DEMO_FACTS.decision,
      eventId: DEMO_IDS.eventMeeting,
      entityId: DEMO_IDS.objectDecision,
      evidenceId: DEMO_IDS.evidenceMeeting,
      associationId: DEMO_IDS.associationDecision,
      clusterId: DEMO_IDS.clusterDecision,
      associationRole: 'decision',
    },
    {
      label: 'unresolved blocker',
      factId: DEMO_IDS.factBlocker,
      statement: DEMO_FACTS.blocker,
      eventId: DEMO_IDS.eventProvider,
      entityId: DEMO_IDS.objectDelivery,
      evidenceId: DEMO_IDS.evidenceProvider,
      associationId: DEMO_IDS.associationBlocker,
      clusterId: DEMO_IDS.clusterDelivery,
      associationRole: 'blocker',
    },
    {
      label: 'current status',
      factId: DEMO_IDS.factStatus,
      statement: DEMO_FACTS.status,
      eventId: DEMO_IDS.eventProvider,
      entityId: DEMO_IDS.objectDelivery,
      evidenceId: DEMO_IDS.evidenceProvider,
      associationId: DEMO_IDS.associationStatus,
      clusterId: DEMO_IDS.clusterDelivery,
      associationRole: 'lifecycle_update',
    },
  ] as const;
}

let DEMO_SUPPORT = buildDemoSupport();

export interface DemoEventSnapshot {
  id: string;
  teamId: string;
  source: string;
  contentText: string | null;
  occurredAt: string;
  visibility: string;
  visibilityOwnerUserId: string | null;
  visibilityUserIds: string[] | null;
  sourceMetadata: Record<string, unknown>;
}

export interface DemoFactSnapshot {
  id: string;
  teamId: string;
  rawEventId: string;
  statement: string;
  modelVersion: string;
}

export interface DemoEvidenceSnapshot {
  id: string;
  teamId: string;
  rawEventId: string;
  source: string;
  sourcePayloadRef: string | null;
  occurredAt: string;
  visibility: string;
}

export interface DemoAssociationSnapshot {
  id: string;
  teamId: string;
  clusterId: string;
  evidenceId: string;
  rawEventId: string | null;
  role: string;
  visibility: string;
  visibilityFloor: string;
  sourceRefs: unknown;
}

/** Calendar day of a legal version (strips optional same-day `.N` revision). */
function legalVersionCalendarDate(version: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})(?:\.\d+)?$/.exec(version);
  if (!match?.[1]) {
    throw new Error(`Unsupported legal version for demo seed acceptance timestamp: ${version}`);
  }
  return match[1];
}

const DEMO_CURRENT_LEGAL_DATE = (() => {
  const termsDate = legalVersionCalendarDate(TERMS_VERSION);
  const privacyDate = legalVersionCalendarDate(PRIVACY_VERSION);
  return termsDate >= privacyDate ? termsDate : privacyDate;
})();
export const DEMO_LEGAL_ACCEPTED_AT = `${DEMO_CURRENT_LEGAL_DATE}T00:00:00.000Z`;

export interface DemoLoginSnapshot {
  id: string;
  name: string | null;
  email: string;
  teamId: string | null;
  role: string | null;
  membershipActive: boolean;
  passwordUsable: boolean;
}

export interface DemoFixtureSnapshot {
  workspace: { id: string; slug: string; name: string } | null;
  logins: DemoLoginSnapshot[];
  integration: {
    id: string;
    teamId: string;
    provider: string;
    enabled: boolean;
    selectionId: string | null;
    selectionIntegrationId: string | null;
    selectionExternalId: string | null;
  } | null;
  events: DemoEventSnapshot[];
  entities: Array<{
    id: string;
    teamId: string;
    type: string;
    canonicalName: string;
    status: string;
    stage: string | null;
    ownerUserId: string | null;
    assigneeUserId: string | null;
  }>;
  clusters: Array<{
    id: string;
    teamId: string;
    canonicalEntityId: string | null;
  }>;
  facts: DemoFactSnapshot[];
  factLinks: Array<{ factId: string; entityId: string; role: string }>;
  evidence: DemoEvidenceSnapshot[];
  associations: DemoAssociationSnapshot[];
  document: {
    id: string;
    teamId: string;
    name: string;
    visibility: string;
    sourceRawEventId: string | null;
    currentVersionId: string | null;
    versionId: string | null;
    versionDocumentId: string | null;
    versionSourceEventId: string | null;
    versionObjectKey: string | null;
    versionByteSize: number | null;
    versionContentType: string | null;
    versionChecksumSha256: string | null;
    versionProcessingStatus: string | null;
    versionEmbeddingModelVersion: string | null;
    backingObjectExists: boolean;
    backingObjectByteSize: number | null;
    backingObjectContentType: string | null;
    backingObjectChecksumSha256: string | null;
    chunkId: string | null;
    chunkDocumentId: string | null;
    chunkVersionId: string | null;
    chunkText: string | null;
  } | null;
  meeting: {
    id: string;
    teamId: string;
    status: string;
    defaultVisibility: string;
    startedAt: string | null;
    endedAt: string | null;
    chunkId: string | null;
    chunkMeetingId: string | null;
    chunkRawEventId: string | null;
    chunkText: string | null;
  } | null;
  vectors: {
    embeddingModel: string;
    expectedPointIds: string[];
    discoverablePointIds: string[];
    sourceCounts: {
      rawEvents: number;
      facts: number;
      documentChunks: number;
      meetingChunks: number;
    };
  };
}

export interface EmptyDemoWorkspaceSnapshot {
  workspace: { id: string; slug: string; name: string } | null;
  login: DemoLoginSnapshot | null;
  eventCount: number;
  documentCount: number;
  meetingCount: number;
  objectCount: number;
  integrationCount: number;
  ownedConnectionCount: number;
  pendingProposalCount: number;
  calendarEventCount: number;
  onboardingDismissed: boolean;
  completedOnboardingSteps: string[];
  billingPlanId: string | null;
  billingState: string | null;
  firstRunPhase: string | null;
}

export function assertDemoFixture(snapshot: DemoFixtureSnapshot): void {
  try {
    hydrateDemoSeedClock(snapshot.events);
  } catch (error) {
    throw new Error(
      `Demo fixture verification failed:\n- ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const errors: string[] = [];
  const fail = (message: string): void => {
    errors.push(message);
  };
  const expectValue = (label: string, actual: unknown, expected: unknown): void => {
    if (!sameValue(actual, expected))
      fail(`${label}: expected ${show(expected)}, got ${show(actual)}`);
  };
  const expectRelativeOffset = (
    label: string,
    actualIso: string | null | undefined,
    referenceIso: string | null | undefined,
    actualOffset: DemoTimeOffset,
    referenceOffset: DemoTimeOffset,
  ): void => {
    if (!actualIso || !referenceIso) {
      fail(`${label}: missing timestamp`);
      return;
    }
    const expectedIso = resolveDemoOffsetFromReference(
      referenceIso,
      referenceOffset,
      actualOffset,
    ).toISOString();
    if (actualIso !== expectedIso) {
      fail(`${label}: expected ${expectedIso} from local offset, got ${actualIso}`);
    }
  };

  expectValue('workspace id', snapshot.workspace?.id, DEMO_IDS.team);
  expectValue('workspace slug', snapshot.workspace?.slug, DEMO_TEAM_SLUG);
  expectValue('workspace name', snapshot.workspace?.name, 'Acme Labs');

  expectIds(
    errors,
    'demo login identities',
    snapshot.logins.map((row) => row.id),
    DEMO_LOGINS.map((row) => row.id),
  );
  for (const expected of DEMO_LOGINS) {
    const login = snapshot.logins.find((row) => row.id === expected.id);
    expectValue(`${expected.email} name`, login?.name, expected.name);
    expectValue(`${expected.email} email`, login?.email, expected.email);
    expectValue(`${expected.email} team`, login?.teamId, DEMO_IDS.team);
    expectValue(`${expected.email} role`, login?.role, expected.role);
    expectValue(`${expected.email} active membership`, login?.membershipActive, true);
    expectValue(`${expected.email} password usability`, login?.passwordUsable, true);
  }

  expectValue('Linear integration id', snapshot.integration?.id, DEMO_IDS.linearIntegration);
  expectValue('Linear integration team', snapshot.integration?.teamId, DEMO_IDS.team);
  expectValue('Linear integration provider', snapshot.integration?.provider, 'linear');
  expectValue('Linear integration enabled state', snapshot.integration?.enabled, false);
  expectValue('Linear selection id', snapshot.integration?.selectionId, DEMO_IDS.linearSelection);
  expectValue(
    'Linear selection integration id',
    snapshot.integration?.selectionIntegrationId,
    DEMO_IDS.linearIntegration,
  );
  expectValue('Linear selection external id', snapshot.integration?.selectionExternalId, 'LIN-TL');

  expectIds(
    errors,
    'demo raw events',
    snapshot.events.map((row) => row.id),
    DEMO_EVENTS.map((row) => row.id),
  );
  for (const expected of DEMO_EVENTS) {
    const row = snapshot.events.find((candidate) => candidate.id === expected.id);
    if (!row) continue;
    expectValue(`${expected.id} team`, row.teamId, DEMO_IDS.team);
    expectValue(`${expected.id} source`, row.source, expected.source);
    expectValue(`${expected.id} content`, row.contentText, expected.contentText);
    const noteOccurredAt = snapshot.events.find(
      (candidate) => candidate.id === DEMO_IDS.eventNote,
    )?.occurredAt;
    const eventOffset =
      expected.id === DEMO_IDS.eventNote
        ? DEMO_TIME_OFFSETS.note
        : expected.id === DEMO_IDS.eventEmail
          ? DEMO_TIME_OFFSETS.email
          : expected.id === DEMO_IDS.eventMeeting
            ? DEMO_TIME_OFFSETS.meeting
            : DEMO_TIME_OFFSETS.provider;
    expectRelativeOffset(
      `${expected.id} occurred_at`,
      row.occurredAt,
      noteOccurredAt,
      eventOffset,
      DEMO_TIME_OFFSETS.note,
    );
    expectTeamVisibility(errors, `raw event ${expected.id}`, row);
    expectValue(
      `${expected.id} fixture version`,
      row.sourceMetadata.fixture_version,
      DEMO_FIXTURE_VERSION,
    );
    expectValue(
      `${expected.id} persisted seed clock`,
      row.sourceMetadata[DEMO_SEED_NOW_METADATA_KEY],
      demoSeedNowIso(),
    );
    expectValue(
      `${expected.id} source payload ref`,
      row.sourceMetadata.source_payload_ref,
      expected.sourcePayloadRef,
    );
  }
  const noteMetadata = snapshot.events.find((row) => row.id === DEMO_IDS.eventNote)?.sourceMetadata;
  expectValue('explicit note capture kind', noteMetadata?.capture_kind, 'explicit_chat_note');
  expectValue('explicit note command', noteMetadata?.command, '/timeline note');
  const emailMetadata = snapshot.events.find(
    (row) => row.id === DEMO_IDS.eventEmail,
  )?.sourceMetadata;
  expectValue(
    'email message id',
    emailMetadata?.message_id,
    'demo-seed-northstar-export-commitment-001',
  );
  const meetingMetadata = snapshot.events.find(
    (row) => row.id === DEMO_IDS.eventMeeting,
  )?.sourceMetadata;
  expectValue('meeting raw-event link', meetingMetadata?.meeting_id, DEMO_IDS.meeting);
  const providerMetadata = snapshot.events.find(
    (row) => row.id === DEMO_IDS.eventProvider,
  )?.sourceMetadata;
  expectValue('provider name', providerMetadata?.provider, 'linear');
  expectValue(
    'provider integration link',
    providerMetadata?.integration_id,
    DEMO_IDS.linearIntegration,
  );
  expectValue('provider selection link', providerMetadata?.selection_external_id, 'LIN-TL');
  expectValue('provider object id', providerMetadata?.external_object_id, 'NORTH-42');
  for (let index = 1; index < DEMO_EVENTS.length; index += 1) {
    const previous = snapshot.events.find((row) => row.id === DEMO_EVENTS[index - 1]?.id);
    const current = snapshot.events.find((row) => row.id === DEMO_EVENTS[index]?.id);
    if (previous && current && previous.occurredAt >= current.occurredAt) {
      fail(`source chronology is not strictly increasing at ${current.id}`);
    }
  }

  expectIds(
    errors,
    'demo entities',
    snapshot.entities.map((row) => row.id),
    DEMO_ENTITIES.map((row) => row.id),
  );
  const noteEvidence = snapshot.evidence.find((row) => row.id === DEMO_IDS.evidenceNote);
  expectValue('explicit note evidence raw event', noteEvidence?.rawEventId, DEMO_IDS.eventNote);
  expectValue('explicit note evidence source', noteEvidence?.source, 'slack');
  expectValue(
    'explicit note evidence source payload ref',
    noteEvidence?.sourcePayloadRef,
    DEMO_SOURCE_REFS.note,
  );
  expectValue('explicit note evidence visibility', noteEvidence?.visibility, 'team');
  const noteAssociation = snapshot.associations.find((row) => row.id === DEMO_IDS.associationNote);
  expectValue(
    'explicit note association cluster',
    noteAssociation?.clusterId,
    DEMO_IDS.clusterPilot,
  );
  expectValue(
    'explicit note association evidence',
    noteAssociation?.evidenceId,
    DEMO_IDS.evidenceNote,
  );
  expectValue(
    'explicit note association raw event',
    noteAssociation?.rawEventId,
    DEMO_IDS.eventNote,
  );
  expectValue('explicit note association role', noteAssociation?.role, 'discussion');
  expectValue('explicit note association visibility', noteAssociation?.visibility, 'team');
  expectValue(
    'explicit note association visibility floor',
    noteAssociation?.visibilityFloor,
    'team',
  );
  if (!hasSourceRef(noteAssociation?.sourceRefs, DEMO_IDS.eventNote, DEMO_IDS.evidenceNote)) {
    fail('explicit note association source_refs do not cite its raw event and evidence');
  }
  for (const expected of DEMO_ENTITIES) {
    const row = snapshot.entities.find((candidate) => candidate.id === expected.id);
    if (!row) continue;
    expectValue(`${expected.id} team`, row.teamId, DEMO_IDS.team);
    expectValue(`${expected.id} type`, row.type, expected.type);
    expectValue(`${expected.id} name`, row.canonicalName, expected.canonicalName);
    expectValue(`${expected.id} status`, row.status, expected.status);
    expectValue(`${expected.id} stage`, row.stage, expected.stage);
    expectValue(`${expected.id} owner`, row.ownerUserId, expected.ownerUserId);
    expectValue(`${expected.id} assignee`, row.assigneeUserId, expected.assigneeUserId);
  }
  const expectedClusters = [
    { id: DEMO_IDS.clusterPilot, entityId: DEMO_IDS.objectPilot },
    { id: DEMO_IDS.clusterDelivery, entityId: DEMO_IDS.objectDelivery },
    { id: DEMO_IDS.clusterDecision, entityId: DEMO_IDS.objectDecision },
  ];
  expectIds(
    errors,
    'demo artifact clusters',
    snapshot.clusters.map((row) => row.id),
    expectedClusters.map((row) => row.id),
  );
  for (const expected of expectedClusters) {
    const cluster = snapshot.clusters.find((row) => row.id === expected.id);
    expectValue(`${expected.id} team`, cluster?.teamId, DEMO_IDS.team);
    expectValue(`${expected.id} canonical entity`, cluster?.canonicalEntityId, expected.entityId);
  }

  expectIds(
    errors,
    'demo facts',
    snapshot.facts.map((row) => row.id),
    DEMO_SUPPORT.map((support) => support.factId),
  );
  expectIds(
    errors,
    'demo evidence',
    snapshot.evidence.map((row) => row.id),
    [
      DEMO_IDS.evidenceNote,
      DEMO_IDS.evidenceEmail,
      DEMO_IDS.evidenceMeeting,
      DEMO_IDS.evidenceProvider,
    ],
  );
  expectIds(
    errors,
    'demo evidence associations',
    snapshot.associations.map((row) => row.id),
    [DEMO_IDS.associationNote, ...DEMO_SUPPORT.map((support) => support.associationId)],
  );

  for (const support of DEMO_SUPPORT) {
    const fact = snapshot.facts.find((row) => row.id === support.factId);
    expectValue(`${support.label} fact team`, fact?.teamId, DEMO_IDS.team);
    expectValue(`${support.label} fact event`, fact?.rawEventId, support.eventId);
    expectValue(`${support.label} fact statement`, fact?.statement, support.statement);
    expectValue(`${support.label} fact model`, fact?.modelVersion, DEMO_FIXTURE_VERSION);

    const factLink = snapshot.factLinks.find(
      (row) => row.factId === support.factId && row.entityId === support.entityId,
    );
    expectValue(`${support.label} fact entity role`, factLink?.role, 'subject');

    const evidence = snapshot.evidence.find((row) => row.id === support.evidenceId);
    const event = DEMO_EVENTS.find((row) => row.id === support.eventId);
    const eventRow = snapshot.events.find((row) => row.id === support.eventId);
    expectValue(`${support.label} evidence team`, evidence?.teamId, DEMO_IDS.team);
    expectValue(`${support.label} evidence raw event`, evidence?.rawEventId, support.eventId);
    expectValue(`${support.label} evidence source`, evidence?.source, event?.source);
    expectValue(
      `${support.label} evidence source payload ref`,
      evidence?.sourcePayloadRef,
      event?.sourcePayloadRef,
    );
    expectValue(
      `${support.label} evidence occurred_at`,
      evidence?.occurredAt,
      eventRow?.occurredAt,
    );
    expectValue(`${support.label} evidence visibility`, evidence?.visibility, 'team');

    const association = snapshot.associations.find((row) => row.id === support.associationId);
    expectValue(`${support.label} association team`, association?.teamId, DEMO_IDS.team);
    expectValue(`${support.label} association cluster`, association?.clusterId, support.clusterId);
    expectValue(
      `${support.label} association evidence`,
      association?.evidenceId,
      support.evidenceId,
    );
    expectValue(`${support.label} association raw event`, association?.rawEventId, support.eventId);
    expectValue(`${support.label} association role`, association?.role, support.associationRole);
    expectValue(`${support.label} association visibility`, association?.visibility, 'team');
    expectValue(
      `${support.label} association visibility floor`,
      association?.visibilityFloor,
      'team',
    );
    if (!hasSourceRef(association?.sourceRefs, support.eventId, support.evidenceId)) {
      fail(`${support.label} association source_refs do not cite its raw event and evidence`);
    }
  }

  expectValue('document id', snapshot.document?.id, DEMO_IDS.document);
  expectValue('document team', snapshot.document?.teamId, DEMO_IDS.team);
  expectValue('document name', snapshot.document?.name, 'Northstar pilot handoff brief.txt');
  expectValue('document visibility', snapshot.document?.visibility, 'team');
  expectValue(
    'document raw-event source',
    snapshot.document?.sourceRawEventId,
    DEMO_IDS.eventEmail,
  );
  expectValue(
    'document current version',
    snapshot.document?.currentVersionId,
    DEMO_IDS.documentVersion,
  );
  expectValue('document version id', snapshot.document?.versionId, DEMO_IDS.documentVersion);
  expectValue(
    'document version document link',
    snapshot.document?.versionDocumentId,
    DEMO_IDS.document,
  );
  expectValue('document version source event', snapshot.document?.versionSourceEventId, null);
  expectValue(
    'document version object key',
    snapshot.document?.versionObjectKey,
    DEMO_DOCUMENT_OBJECT_KEY,
  );
  expectValue(
    'document version byte size',
    snapshot.document?.versionByteSize,
    DEMO_DOCUMENT_BYTE_SIZE,
  );
  expectValue(
    'document version content type',
    snapshot.document?.versionContentType,
    DEMO_DOCUMENT_CONTENT_TYPE,
  );
  expectValue(
    'document version checksum',
    snapshot.document?.versionChecksumSha256,
    DEMO_DOCUMENT_CHECKSUM_SHA256,
  );
  expectValue(
    'document version processing status',
    snapshot.document?.versionProcessingStatus,
    'embedded',
  );
  expectValue('document backing object exists', snapshot.document?.backingObjectExists, true);
  expectValue(
    'document backing object byte size',
    snapshot.document?.backingObjectByteSize,
    DEMO_DOCUMENT_BYTE_SIZE,
  );
  expectValue(
    'document backing object content type',
    snapshot.document?.backingObjectContentType,
    DEMO_DOCUMENT_CONTENT_TYPE,
  );
  expectValue(
    'document backing object checksum',
    snapshot.document?.backingObjectChecksumSha256,
    DEMO_DOCUMENT_CHECKSUM_SHA256,
  );
  expectValue('document chunk id', snapshot.document?.chunkId, DEMO_IDS.documentChunk);
  expectValue(
    'document chunk document link',
    snapshot.document?.chunkDocumentId,
    DEMO_IDS.document,
  );
  expectValue(
    'document chunk version link',
    snapshot.document?.chunkVersionId,
    DEMO_IDS.documentVersion,
  );
  expectValue('document chunk text', snapshot.document?.chunkText, DEMO_DOCUMENT_TEXT);

  expectValue('meeting id', snapshot.meeting?.id, DEMO_IDS.meeting);
  expectValue('meeting team', snapshot.meeting?.teamId, DEMO_IDS.team);
  expectValue('meeting status', snapshot.meeting?.status, 'completed');
  expectValue('meeting visibility', snapshot.meeting?.defaultVisibility, 'team');
  const meetingEvent = snapshot.events.find((row) => row.id === DEMO_IDS.eventMeeting);
  expectValue('meeting started_at', snapshot.meeting?.startedAt, meetingEvent?.occurredAt);
  const meetingEndedAt =
    meetingEvent === undefined
      ? null
      : resolveDemoOffsetFromReference(
          meetingEvent.occurredAt,
          DEMO_TIME_OFFSETS.meeting,
          DEMO_TIME_OFFSETS.meetingEnd,
        ).toISOString();
  expectValue('meeting ended_at', snapshot.meeting?.endedAt, meetingEndedAt);
  expectValue('meeting chunk id', snapshot.meeting?.chunkId, DEMO_IDS.meetingChunk);
  expectValue('meeting chunk meeting link', snapshot.meeting?.chunkMeetingId, DEMO_IDS.meeting);
  expectValue('meeting chunk raw event', snapshot.meeting?.chunkRawEventId, DEMO_IDS.eventMeeting);
  expectValue(
    'meeting chunk text',
    snapshot.meeting?.chunkText,
    'Avery: I am handing export validation to Mika. Mika: I own it. We will use the CSV fallback, but field-mapping confirmation is still blocking completion.',
  );

  if (!snapshot.vectors.embeddingModel.trim()) {
    fail('demo vector embedding model must be present');
  }
  for (const event of snapshot.events) {
    expectValue(
      `raw event ${event.id} embedding model`,
      event.sourceMetadata.embedding_model,
      snapshot.vectors.embeddingModel,
    );
    if (typeof event.sourceMetadata.embedded_at !== 'string' || !event.sourceMetadata.embedded_at) {
      fail(`raw event ${event.id} must have embedded_at only after vector indexing`);
    }
  }
  expectValue(
    'document vector model',
    snapshot.document?.versionEmbeddingModelVersion,
    snapshot.vectors.embeddingModel,
  );
  expectValue('demo vector expected point count', snapshot.vectors.expectedPointIds.length, 11);
  expectIds(
    errors,
    'discoverable demo vectors',
    snapshot.vectors.discoverablePointIds,
    snapshot.vectors.expectedPointIds,
  );
  expectValue('discoverable raw-event vector count', snapshot.vectors.sourceCounts.rawEvents, 4);
  expectValue('discoverable fact vector count', snapshot.vectors.sourceCounts.facts, 5);
  expectValue(
    'discoverable document-chunk vector count',
    snapshot.vectors.sourceCounts.documentChunks,
    1,
  );
  expectValue(
    'discoverable meeting-chunk vector count',
    snapshot.vectors.sourceCounts.meetingChunks,
    1,
  );

  if (errors.length > 0) {
    throw new Error(`Demo fixture verification failed:\n- ${errors.join('\n- ')}`);
  }
}

export function assertEmptyDemoWorkspace(snapshot: EmptyDemoWorkspaceSnapshot): void {
  const errors: string[] = [];
  const expectValue = (label: string, actual: unknown, expected: unknown): void => {
    if (!sameValue(actual, expected))
      errors.push(`${label}: expected ${show(expected)}, got ${show(actual)}`);
  };

  expectValue('empty workspace id', snapshot.workspace?.id, DEMO_IDS.emptyTeam);
  expectValue('empty workspace slug', snapshot.workspace?.slug, EMPTY_DEMO_LOGIN.teamSlug);
  expectValue('empty workspace name', snapshot.workspace?.name, EMPTY_DEMO_LOGIN.teamName);
  expectValue('empty login id', snapshot.login?.id, EMPTY_DEMO_LOGIN.id);
  expectValue('empty login name', snapshot.login?.name, EMPTY_DEMO_LOGIN.name);
  expectValue('empty login email', snapshot.login?.email, EMPTY_DEMO_LOGIN.email);
  expectValue('empty login team', snapshot.login?.teamId, DEMO_IDS.emptyTeam);
  expectValue('empty login role', snapshot.login?.role, EMPTY_DEMO_LOGIN.role);
  expectValue('empty login active membership', snapshot.login?.membershipActive, true);
  expectValue('empty login password usability', snapshot.login?.passwordUsable, true);
  expectValue('empty workspace events', snapshot.eventCount, 0);
  expectValue('empty workspace documents', snapshot.documentCount, 0);
  expectValue('empty workspace meetings', snapshot.meetingCount, 0);
  expectValue('empty workspace objects', snapshot.objectCount, 0);
  expectValue('empty workspace integrations', snapshot.integrationCount, 0);
  expectValue('empty workspace provider connections', snapshot.ownedConnectionCount, 0);
  expectValue('empty workspace pending proposals', snapshot.pendingProposalCount, 0);
  expectValue('empty workspace calendar events', snapshot.calendarEventCount, 0);
  expectValue('empty workspace onboarding dismissed', snapshot.onboardingDismissed, false);
  expectValue('empty workspace completed onboarding', snapshot.completedOnboardingSteps, []);
  expectValue('empty workspace billing plan', snapshot.billingPlanId, 'free');
  expectValue('empty workspace billing state', snapshot.billingState, 'free');
  expectValue('empty workspace first-run phase', snapshot.firstRunPhase, 'welcome');

  if (errors.length > 0) {
    throw new Error(`Empty onboarding workspace verification failed:\n- ${errors.join('\n- ')}`);
  }
}

function expectIds(
  errors: string[],
  label: string,
  actual: string[],
  expected: readonly string[],
): void {
  const actualSorted = [...actual].sort();
  const expectedSorted = [...expected].sort();
  if (!sameValue(actualSorted, expectedSorted)) {
    errors.push(`${label}: expected ids ${show(expectedSorted)}, got ${show(actualSorted)}`);
  }
}

function expectTeamVisibility(
  errors: string[],
  label: string,
  row: Pick<DemoEventSnapshot, 'visibility' | 'visibilityOwnerUserId' | 'visibilityUserIds'>,
): void {
  if (
    row.visibility !== 'team' ||
    row.visibilityOwnerUserId !== null ||
    row.visibilityUserIds !== null
  ) {
    errors.push(`${label} must be team-visible without private/specific-user ownership`);
  }
}

function hasSourceRef(value: unknown, rawEventId: string, evidenceId: string): boolean {
  return (
    Array.isArray(value) &&
    value.some((item) => {
      if (!item || typeof item !== 'object') return false;
      const ref = item as Record<string, unknown>;
      return ref.rawEventId === rawEventId && ref.evidenceId === evidenceId;
    })
  );
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function show(value: unknown): string {
  return JSON.stringify(value);
}

type DemoEnvironment = Partial<
  Pick<
    NodeJS.ProcessEnv,
    | 'ALLOW_DEV_SEED'
    | 'ALLOW_DEV_SEED_STORAGE'
    | 'AUTH_SECRET'
    | 'DATABASE_URL'
    | 'NODE_ENV'
    | 'OPENROUTER_API_KEY'
    | 'QDRANT_URL'
    | 'S3_BUCKET_DOCUMENTS'
    | 'S3_ENDPOINT'
    | 'SECRETS_ENCRYPTION_KEY'
  >
>;

export function assertDemoSeedEnvironment(env: DemoEnvironment = process.env): void {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  if (!env.AUTH_SECRET) throw new Error('AUTH_SECRET is required');
  if (!env.SECRETS_ENCRYPTION_KEY) {
    throw new Error('SECRETS_ENCRYPTION_KEY is required to seed fake integration credentials');
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing to run demo seed or verification with NODE_ENV=production');
  }

  const databaseHost = parseHost(databaseUrl, 'DATABASE_URL');
  if (!isLoopbackHost(databaseHost) && env.ALLOW_DEV_SEED !== LOCAL_DEV_SEED_OVERRIDE) {
    throw new Error(
      `Refusing to use non-local database host "${databaseHost}". Set ALLOW_DEV_SEED=${LOCAL_DEV_SEED_OVERRIDE} only if this is an isolated development database.`,
    );
  }

  const s3Endpoint = env.S3_ENDPOINT;
  if (!s3Endpoint) throw new Error('S3_ENDPOINT is required before writing the demo document');
  const documentsBucket = env.S3_BUCKET_DOCUMENTS;
  if (!documentsBucket) {
    throw new Error('S3_BUCKET_DOCUMENTS is required before writing the demo document');
  }
  const s3Host = parseHost(s3Endpoint, 'S3_ENDPOINT');
  const storageIsLocal = isLoopbackHost(s3Host) && documentsBucket === LOCAL_DEMO_DOCUMENTS_BUCKET;
  if (!storageIsLocal && env.ALLOW_DEV_SEED_STORAGE !== LOCAL_DEV_SEED_STORAGE_OVERRIDE) {
    if (!isLoopbackHost(s3Host)) {
      throw new Error(
        `Refusing to use non-local S3 endpoint host "${s3Host}". Set ALLOW_DEV_SEED_STORAGE=${LOCAL_DEV_SEED_STORAGE_OVERRIDE} only for isolated development storage.`,
      );
    }
    throw new Error(
      `Refusing to use non-isolated documents bucket "${documentsBucket}". The local demo bucket is "${LOCAL_DEMO_DOCUMENTS_BUCKET}"; set ALLOW_DEV_SEED_STORAGE=${LOCAL_DEV_SEED_STORAGE_OVERRIDE} only for another isolated development bucket.`,
    );
  }
}

export function assertDemoVectorEnvironment(env: DemoEnvironment = process.env): void {
  assertDemoSeedEnvironment(env);
  if (!env.OPENROUTER_API_KEY) {
    throw new Error(
      'OPENROUTER_API_KEY is required to create and verify genuine demo embeddings; configure a development key and rerun bun run demo:seed',
    );
  }
  if (!env.QDRANT_URL) {
    throw new Error(
      'QDRANT_URL is required to create and verify demo vectors; start the local Qdrant service or configure an acknowledged isolated development stack',
    );
  }
  const qdrantHost = parseHost(env.QDRANT_URL, 'QDRANT_URL');
  if (!isLoopbackHost(qdrantHost) && env.ALLOW_DEV_SEED !== LOCAL_DEV_SEED_OVERRIDE) {
    throw new Error(
      `Refusing to use non-local Qdrant host "${qdrantHost}". Set ALLOW_DEV_SEED=${LOCAL_DEV_SEED_OVERRIDE} only if the database and vector store are an isolated development stack.`,
    );
  }
}

function parseHost(value: string, label: string): string {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    throw new Error(`${label} must be a valid URL`);
  }
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}
