import {
  type Db,
  agentSuggestionEvidence,
  documentChunks,
  documentVersions,
  documents,
  rawEvents,
  teamFirstRun,
  teams,
  websiteRuns,
} from '@timeline/db';
import type { TeamRole } from '@timeline/db/contracts/workspace-access';
import { and, asc, desc, eq, gte, inArray, isNull, sql, type SQL } from 'drizzle-orm';

import { documentVisibleToUser } from '#src/documents/visibility.js';
import {
  type WebsiteSubject,
  type FirstRunPath,
  type FirstRunPhase,
  type FirstRunScanFailureReason,
  type FirstRunSource,
  type FirstRunState,
  type FirstRunSuggestion,
  type TeamWorkStyle,
  type NamedProcessingStep,
  TEAM_WORK_STYLES,
  FIRST_RUN_PHASES,
  canReplaceFirstRunStarter,
  documentProcessingSteps,
  listedWebsiteSourceEvents,
  suggestionTypeRank,
  websiteProcessingSteps,
} from '#src/onboarding/first-run.js';
import type { SuggestionBundle } from '#src/suggestions/index.js';
import { rawEventIsActive, rawEventVisibleToUser } from '#src/visibility.js';

interface FirstRunScopeDeps {
  db: Db;
  teamId: string;
  userId: string;
  ensureMember: (minRole?: TeamRole) => Promise<TeamRole>;
  getSuggestion: (id: string) => Promise<SuggestionBundle | null>;
}

const LANDING_CAPTURE_PHASES: FirstRunPhase[] = ['processing', 'failed'];

function isWorkStyle(value: string | null | undefined): value is TeamWorkStyle {
  return Boolean(value && (TEAM_WORK_STYLES as readonly string[]).includes(value));
}

function isPhase(value: string | null | undefined): value is FirstRunPhase {
  return Boolean(value && (FIRST_RUN_PHASES as readonly string[]).includes(value));
}

function mapRow(row: typeof teamFirstRun.$inferSelect, workStyle: string | null): FirstRunState {
  return {
    teamId: row.teamId,
    startedByUserId: row.startedByUserId,
    phase: row.phase,
    starterPath: row.starterPath,
    starterSelectedAt: row.starterSelectedAt,
    captureDocumentId: row.captureDocumentId,
    captureEventId: row.captureEventId,
    websiteUrl: row.websiteUrl,
    websiteHost: row.websiteHost,
    websiteSubject: row.websiteSubject,
    websiteScanId: row.websiteScanId,
    scanFailureReason: row.scanFailureReason,
    guideHiddenAt: row.guideHiddenAt,
    firstCaptureLandedAt: row.firstCaptureLandedAt,
    workStyle: isWorkStyle(workStyle) ? workStyle : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export interface FirstRunRecordView {
  firstRun: FirstRunState;
  teamName: string;
  inboundEmail: string | null;
  recordTitle: string;
  recordMeta: string;
  summary: string | null;
  note: string;
  sources: FirstRunSource[];
  suggestions: FirstRunSuggestion[];
  processingSteps: NamedProcessingStep[];
  emailArrived: boolean;
}

export function createFirstRunHandlers({
  db,
  teamId,
  userId,
  ensureMember,
  getSuggestion,
}: FirstRunScopeDeps) {
  async function loadState(): Promise<FirstRunState | null> {
    const [row] = await db
      .select({
        firstRun: teamFirstRun,
        workStyle: teams.workStyle,
      })
      .from(teamFirstRun)
      .innerJoin(teams, eq(teams.id, teamFirstRun.teamId))
      .where(eq(teamFirstRun.teamId, teamId))
      .limit(1);
    if (!row) return null;
    return mapRow(row.firstRun, row.workStyle);
  }

  async function touch(
    patch: Partial<typeof teamFirstRun.$inferInsert>,
    condition?: SQL,
  ): Promise<FirstRunState | null> {
    await db
      .update(teamFirstRun)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(teamFirstRun.teamId, teamId), condition));
    return loadState();
  }

  async function countSuggestionsForEvents(eventIds: string[]): Promise<number> {
    if (eventIds.length === 0) return 0;
    const rows = await db
      .select({ suggestionId: agentSuggestionEvidence.suggestionId })
      .from(agentSuggestionEvidence)
      .where(
        and(
          eq(agentSuggestionEvidence.teamId, teamId),
          inArray(agentSuggestionEvidence.rawEventId, eventIds),
        ),
      );
    const suggestions = await Promise.all(
      [...new Set(rows.map((row) => row.suggestionId))].map(getSuggestion),
    );
    return suggestions.filter((suggestion) => suggestion !== null).length;
  }

  async function loadSuggestions(
    eventIds: string[],
    workStyle: TeamWorkStyle | null,
  ): Promise<FirstRunSuggestion[]> {
    if (eventIds.length === 0) return [];
    const evidenceRows = await db
      .select({
        suggestionId: agentSuggestionEvidence.suggestionId,
        rawEventId: agentSuggestionEvidence.rawEventId,
      })
      .from(agentSuggestionEvidence)
      .where(
        and(
          eq(agentSuggestionEvidence.teamId, teamId),
          inArray(agentSuggestionEvidence.rawEventId, eventIds),
        ),
      );
    const suggestionIds = [...new Set(evidenceRows.map((row) => row.suggestionId))];
    if (suggestionIds.length === 0) return [];
    const eventIndex = new Map(eventIds.map((id, index) => [id, index + 1] as const));
    // Reuse the canonical reader: proposal audience alone does not authorize its
    // content when required supporting evidence becomes unavailable or private.
    const suggestionRows = (await Promise.all(suggestionIds.map(getSuggestion))).filter(
      (suggestion): suggestion is SuggestionBundle => suggestion !== null,
    );
    const itemRows = suggestionRows.flatMap((suggestion) =>
      suggestion.items.map((item) => ({ ...item, suggestionId: suggestion.id })),
    );
    const bySuggestion = new Map(suggestionRows.map((row) => [row.id, row] as const));
    const out: FirstRunSuggestion[] = [];
    for (const item of itemRows) {
      const suggestion = bySuggestion.get(item.suggestionId);
      if (!suggestion) continue;
      const payload = item.proposedPayload;
      const type =
        item.targetKind === 'task'
          ? 'Task'
          : typeof payload.type === 'string'
            ? payload.type
            : 'Object';
      const title =
        (typeof payload.name === 'string' && payload.name) ||
        (typeof payload.title === 'string' && payload.title) ||
        item.title ||
        suggestion.title;
      const evidence = evidenceRows.find((row) => row.suggestionId === item.suggestionId);
      const status =
        item.status === 'accepted'
          ? 'accepted'
          : item.status === 'rejected'
            ? 'rejected'
            : suggestion.status === 'partially_resolved'
              ? 'updated'
              : 'pending';
      out.push({
        id: item.id,
        type: type.charAt(0).toUpperCase() + type.slice(1),
        title,
        detail:
          item.description ??
          suggestion.summary ??
          suggestion.reason ??
          'Suggested from this capture',
        sourceN: evidence ? (eventIndex.get(evidence.rawEventId) ?? null) : null,
        status,
      });
    }
    return out.sort(
      (a, b) => suggestionTypeRank(workStyle, a.type) - suggestionTypeRank(workStyle, b.type),
    );
  }

  async function visibleRawEvent(eventId: string): Promise<{ id: string } | null> {
    const [event] = await db
      .select({ id: rawEvents.id })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.id, eventId),
          eq(rawEvents.teamId, teamId),
          rawEventVisibleToUser(userId),
          rawEventIsActive(),
        ),
      )
      .limit(1);
    return event ?? null;
  }

  async function selectStarterPath(
    path: FirstRunPath,
    extras: {
      websiteUrl?: string;
      websiteHost?: string;
      websiteSubject?: WebsiteSubject;
      websiteScanId?: string;
      documentId?: string;
    } = {},
  ): Promise<FirstRunState> {
    await ensureMember();
    const now = new Date();
    const phase: FirstRunPhase = path === 'skip' ? 'skipped' : 'processing';
    const current = await loadState();
    if (current && !canReplaceFirstRunStarter(current, path)) {
      return current;
    }
    if (!current) {
      await db.insert(teamFirstRun).values({
        teamId,
        startedByUserId: userId,
        phase,
        starterPath: path,
        starterSelectedAt: now,
        websiteUrl: extras.websiteUrl ?? null,
        websiteHost: extras.websiteHost ?? null,
        websiteSubject: extras.websiteSubject ?? 'own_team',
        websiteScanId: extras.websiteScanId ?? null,
        captureDocumentId: extras.documentId ?? null,
        scanFailureReason: null,
      });
    } else {
      const replacingCapture =
        current.starterPath !== path ||
        (path === 'document' &&
          extras.documentId !== undefined &&
          extras.documentId !== current.captureDocumentId) ||
        (path === 'website' &&
          extras.websiteUrl !== undefined &&
          (extras.websiteUrl !== current.websiteUrl ||
            extras.websiteScanId !== current.websiteScanId));
      await touch({
        phase,
        starterPath: path,
        starterSelectedAt: now,
        websiteUrl: extras.websiteUrl ?? null,
        websiteHost: extras.websiteHost ?? null,
        websiteSubject: extras.websiteSubject ?? 'own_team',
        websiteScanId: extras.websiteScanId ?? null,
        captureDocumentId:
          path === 'document' ? (extras.documentId ?? current.captureDocumentId) : null,
        captureEventId: replacingCapture || path === 'skip' ? null : current.captureEventId,
        firstCaptureLandedAt: replacingCapture ? null : current.firstCaptureLandedAt,
        scanFailureReason: null,
      });
    }
    const next = await loadState();
    if (!next) throw new Error('Failed to select starter path');
    return next;
  }

  async function attachCapture(input: {
    documentId?: string;
    eventId?: string;
    landed?: boolean;
    requireStarterPath?: FirstRunPath;
    expectedSelection?: FirstRunState;
    websiteScanId?: string;
  }): Promise<FirstRunState> {
    await ensureMember();
    const current = await loadState();
    if (!current) throw new Error('First-run has not started');
    if (input.requireStarterPath && current.starterPath !== input.requireStarterPath) {
      return current;
    }
    if (
      input.documentId &&
      current.starterPath !== 'document' &&
      !canReplaceFirstRunStarter(current, 'document')
    ) {
      return current;
    }
    const landedAt = input.landed
      ? (current.firstCaptureLandedAt ?? new Date())
      : current.firstCaptureLandedAt;
    const phase =
      input.landed && LANDING_CAPTURE_PHASES.includes(current.phase) ? 'record' : current.phase;
    if (input.websiteScanId) {
      await db
        .update(teamFirstRun)
        .set({
          captureEventId: input.eventId ?? null,
          firstCaptureLandedAt: landedAt,
          phase,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(teamFirstRun.teamId, teamId),
            eq(teamFirstRun.websiteScanId, input.websiteScanId),
            eq(teamFirstRun.starterPath, 'website'),
            eq(teamFirstRun.phase, 'processing'),
          ),
        );
      const next = await loadState();
      if (!next) throw new Error('First-run state disappeared during capture');
      return next;
    }
    const expected = input.expectedSelection;
    const next = await touch(
      {
        captureDocumentId: input.documentId ?? current.captureDocumentId,
        captureEventId: input.eventId ?? current.captureEventId,
        firstCaptureLandedAt: landedAt,
        phase,
      },
      expected
        ? and(
            eq(teamFirstRun.phase, expected.phase),
            expected.starterPath
              ? eq(teamFirstRun.starterPath, expected.starterPath)
              : isNull(teamFirstRun.starterPath),
            expected.starterSelectedAt
              ? sql`date_trunc('milliseconds', ${teamFirstRun.starterSelectedAt}) = ${expected.starterSelectedAt.toISOString()}::timestamptz`
              : isNull(teamFirstRun.starterSelectedAt),
          )
        : undefined,
    );
    if (!next) throw new Error('Failed to attach capture');
    return next;
  }

  async function detectSourceArrival(source: 'email' | 'slack' | 'telegram'): Promise<{
    arrived: boolean;
    eventId: string | null;
    firstRun: FirstRunState | null;
  }> {
    await ensureMember();
    const current = await loadState();
    if (current?.starterPath !== source) {
      return { arrived: false, eventId: null, firstRun: current };
    }
    if (current.captureEventId) {
      const visible = await visibleRawEvent(current.captureEventId);
      if (visible) return { arrived: true, eventId: current.captureEventId, firstRun: current };
      // Tombstoned or no-longer-visible capture: keep looking for an active event.
    }
    if (current.phase !== 'processing') {
      return { arrived: false, eventId: null, firstRun: current };
    }
    const since = current.createdAt;
    const [event] = await db
      .select({ id: rawEvents.id })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          eq(rawEvents.source, source),
          gte(rawEvents.createdAt, since),
          rawEventVisibleToUser(userId),
          rawEventIsActive(),
        ),
      )
      .orderBy(desc(rawEvents.createdAt))
      .limit(1);
    if (!event) return { arrived: false, eventId: null, firstRun: current };
    const next = await attachCapture({
      eventId: event.id,
      landed: true,
      expectedSelection: current,
    });
    const landedEventId = next.starterPath === source ? next.captureEventId : null;
    return { arrived: Boolean(landedEventId), eventId: landedEventId, firstRun: next };
  }

  async function detectEmailArrival(): Promise<{
    arrived: boolean;
    eventId: string | null;
    firstRun: FirstRunState | null;
  }> {
    return detectSourceArrival('email');
  }

  async function detectConnectorArrival(): Promise<{
    arrived: boolean;
    eventId: string | null;
    firstRun: FirstRunState | null;
  }> {
    const current = await loadState();
    if (current?.starterPath === 'slack' || current?.starterPath === 'telegram') {
      return detectSourceArrival(current.starterPath);
    }
    return { arrived: false, eventId: null, firstRun: current };
  }

  return {
    async getFirstRun(): Promise<FirstRunState | null> {
      await ensureMember();
      return loadState();
    },

    async ensureFirstRun(): Promise<FirstRunState> {
      await ensureMember();
      const existing = await loadState();
      if (existing) return existing;
      await db
        .insert(teamFirstRun)
        .values({ teamId, startedByUserId: userId })
        .onConflictDoNothing();
      const created = await loadState();
      if (!created) throw new Error('Failed to start first-run');
      return created;
    },

    async submitWorkStyle(workStyle: TeamWorkStyle | null): Promise<FirstRunState | null> {
      await ensureMember('member');
      await db.update(teams).set({ workStyle }).where(eq(teams.id, teamId));
      const current = await loadState();
      if (!current) return null;
      if (current.phase === 'welcome') {
        await touch({ phase: 'choose' });
      }
      return loadState();
    },

    selectStarterPath,
    attachCapture,

    async setFirstRunPhase(phase: FirstRunPhase): Promise<FirstRunState> {
      await ensureMember();
      if (!isPhase(phase)) throw new Error('Invalid first-run phase');
      const next = await touch({ phase });
      if (!next) throw new Error('Failed to update first-run phase');
      return next;
    },

    async hideGettingStartedGuide(): Promise<FirstRunState> {
      await ensureMember();
      const next = await touch({ guideHiddenAt: new Date() });
      if (!next) throw new Error('Failed to hide guide');
      return next;
    },

    async markScanFailed(
      reason: FirstRunScanFailureReason,
      websiteScanId?: string,
    ): Promise<FirstRunState> {
      await ensureMember();
      const current = await loadState();
      if (!current) throw new Error('First-run has not started');
      if (current.starterPath !== 'website' || current.phase !== 'processing') {
        return current;
      }
      await db
        .update(teamFirstRun)
        .set({ phase: 'failed', scanFailureReason: reason, updatedAt: new Date() })
        .where(
          and(
            eq(teamFirstRun.teamId, teamId),
            eq(teamFirstRun.starterPath, 'website'),
            eq(teamFirstRun.phase, 'processing'),
            ...(websiteScanId ? [eq(teamFirstRun.websiteScanId, websiteScanId)] : []),
          ),
        );
      const next = await loadState();
      if (!next) throw new Error('Failed to record scan failure');
      return next;
    },

    async skipToEmptyHome(): Promise<FirstRunState> {
      await ensureMember();
      return selectStarterPath('skip');
    },

    async completeFirstRun(): Promise<FirstRunState> {
      await ensureMember();
      const next = await touch({ phase: 'complete' });
      if (!next) throw new Error('Failed to complete first-run');
      return next;
    },

    detectEmailArrival,
    detectConnectorArrival,

    async getFirstRunRecord(): Promise<FirstRunRecordView | null> {
      await ensureMember();
      const firstRun = await loadState();
      if (!firstRun) return null;
      const [team] = await db
        .select({ name: teams.name, inboundEmail: teams.inboundEmail })
        .from(teams)
        .where(eq(teams.id, teamId))
        .limit(1);
      const teamName = team?.name ?? 'Your team';
      const inboundEmail = team?.inboundEmail ?? null;

      if (firstRun.starterPath === 'document' && firstRun.captureDocumentId) {
        const [document] = await db
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.id, firstRun.captureDocumentId),
              eq(documents.teamId, teamId),
              isNull(documents.deletedAt),
              documentVisibleToUser(userId),
            ),
          )
          .limit(1);
        if (!document) {
          return {
            firstRun,
            teamName,
            inboundEmail,
            recordTitle: 'Uploaded document',
            recordMeta: 'Document',
            summary: null,
            note: 'A document is a snapshot. The record starts updating itself once a channel or your email is connected.',
            sources: [],
            suggestions: [],
            processingSteps: documentProcessingSteps('pending', false),
            emailArrived: false,
          };
        }
        const [version] = await db
          .select()
          .from(documentVersions)
          .where(
            and(eq(documentVersions.documentId, document.id), eq(documentVersions.teamId, teamId)),
          )
          .orderBy(
            firstRun.starterSelectedAt
              ? asc(documentVersions.version)
              : desc(documentVersions.version),
          )
          .limit(1);
        const eventId = version?.sourceEventId ?? firstRun.captureEventId;
        const visibleEventId = eventId && (await visibleRawEvent(eventId)) ? eventId : null;
        const eventIds = visibleEventId ? [visibleEventId] : [];
        const chunks = version
          ? await db
              .select({
                chunkIndex: documentChunks.chunkIndex,
                text: documentChunks.text,
              })
              .from(documentChunks)
              .where(
                and(
                  eq(documentChunks.teamId, teamId),
                  eq(documentChunks.documentId, document.id),
                  eq(documentChunks.documentVersionId, version.id),
                ),
              )
              .orderBy(asc(documentChunks.chunkIndex))
              .limit(4)
          : [];
        const suggestions = await loadSuggestions(eventIds, firstRun.workStyle);
        const href =
          '/app/documents/' + document.id + (version ? '?version=' + String(version.version) : '');
        const sources: FirstRunSource[] = chunks.map((chunk, index) => ({
          n: index + 1,
          kind: 'Document',
          title: document.name,
          meta: `chunk ${String(chunk.chunkIndex + 1)}`,
          href,
        }));
        if (sources.length === 0 && visibleEventId) {
          sources.push({
            n: 1,
            kind: 'Document',
            title: document.name,
            meta: 'uploaded',
            href,
          });
        }
        return {
          firstRun: visibleEventId ? { ...firstRun, captureEventId: visibleEventId } : firstRun,
          teamName,
          inboundEmail,
          recordTitle: document.name,
          recordMeta: 'Document · uploaded',
          summary: chunks[0]?.text.slice(0, 600) ?? null,
          note: 'A document is a snapshot. The record starts updating itself once a channel or your email is connected.',
          sources,
          suggestions,
          processingSteps: documentProcessingSteps(
            version?.processingStatus ?? 'pending',
            suggestions.length > 0,
            Boolean(version?.sourceEventId),
          ),
          emailArrived: false,
        };
      }

      if (firstRun.starterPath === 'email') {
        const arrival = await detectEmailArrival();
        const state = arrival.firstRun ?? firstRun;
        if (state.starterPath !== 'email') return null;
        if (!arrival.eventId) {
          return {
            firstRun: state,
            teamName,
            inboundEmail,
            recordTitle: 'Waiting for your email',
            recordMeta: 'Email',
            summary: null,
            note: 'Send one real thread to your team address. This screen opens the record as soon as it arrives.',
            sources: [],
            suggestions: [],
            processingSteps: [],
            emailArrived: false,
          };
        }
        const [event] = await db
          .select()
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.id, arrival.eventId),
              eq(rawEvents.teamId, teamId),
              rawEventVisibleToUser(userId),
              rawEventIsActive(),
            ),
          )
          .limit(1);
        if (!event) {
          return {
            firstRun: state,
            teamName,
            inboundEmail,
            recordTitle: 'Waiting for your email',
            recordMeta: 'Email',
            summary: null,
            note: 'Send one real thread to your team address. This screen opens the record as soon as it arrives.',
            sources: [],
            suggestions: [],
            processingSteps: [],
            emailArrived: false,
          };
        }
        const suggestions = await loadSuggestions([arrival.eventId], state.workStyle);
        return {
          firstRun: state,
          teamName,
          inboundEmail,
          recordTitle: event.contentText?.split('\n')[0]?.slice(0, 120) ?? 'Forwarded email',
          recordMeta: 'Email · arrived',
          summary: event.contentText?.slice(0, 600) ?? null,
          note: 'One thread is a start. Auto-forwarding or a connected channel keeps it current without anyone forwarding by hand.',
          sources: [
            {
              n: 1,
              kind: 'Email',
              title: 'Forwarded thread',
              meta: event.occurredAt.toISOString().slice(0, 10),
              href: `/app/timeline?event=${arrival.eventId}`,
            },
          ],
          suggestions,
          processingSteps: [],
          emailArrived: true,
        };
      }

      if (firstRun.starterPath === 'slack' || firstRun.starterPath === 'telegram') {
        const arrival = await detectSourceArrival(firstRun.starterPath);
        const state = arrival.firstRun ?? firstRun;
        if (state.starterPath !== firstRun.starterPath) return null;
        const sourceLabel = firstRun.starterPath === 'slack' ? 'Slack' : 'Telegram';
        if (!arrival.eventId) {
          return {
            firstRun: state,
            teamName,
            inboundEmail,
            recordTitle: `Waiting for ${sourceLabel}`,
            recordMeta: sourceLabel,
            summary: null,
            note:
              firstRun.starterPath === 'slack'
                ? 'Install Slack, bind one channel, then send a message. This screen opens the record as soon as it lands.'
                : 'Link a Telegram group, then send a message. This screen opens the record as soon as it lands.',
            sources: [],
            suggestions: [],
            processingSteps: [],
            emailArrived: false,
          };
        }
        const [event] = await db
          .select()
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.id, arrival.eventId),
              eq(rawEvents.teamId, teamId),
              rawEventVisibleToUser(userId),
              rawEventIsActive(),
            ),
          )
          .limit(1);
        if (!event) {
          return {
            firstRun: state,
            teamName,
            inboundEmail,
            recordTitle: `Waiting for ${sourceLabel}`,
            recordMeta: sourceLabel,
            summary: null,
            note:
              firstRun.starterPath === 'slack'
                ? 'Install Slack, bind one channel, then send a message. This screen opens the record as soon as it lands.'
                : 'Link a Telegram group, then send a message. This screen opens the record as soon as it lands.',
            sources: [],
            suggestions: [],
            processingSteps: [],
            emailArrived: false,
          };
        }
        const suggestions = await loadSuggestions([arrival.eventId], state.workStyle);
        return {
          firstRun: state,
          teamName,
          inboundEmail,
          recordTitle: event.contentText?.split('\n')[0]?.slice(0, 120) ?? `${sourceLabel} message`,
          recordMeta: `${sourceLabel} · arrived`,
          summary: event.contentText?.slice(0, 600) ?? null,
          note: 'One message is a start. Keep the channel linked and the work record updates itself from what lands next.',
          sources: [
            {
              n: 1,
              kind: sourceLabel,
              title: `${sourceLabel} message`,
              meta: event.occurredAt.toISOString().slice(0, 10),
              href: `/app/timeline?event=${arrival.eventId}`,
            },
          ],
          suggestions,
          processingSteps: [],
          emailArrived: true,
        };
      }

      if (firstRun.starterPath === 'website') {
        if (firstRun.starterSelectedAt) {
          const [pages, runs] = await Promise.all([
            db
              .select({
                id: rawEvents.id,
                contentText: rawEvents.contentText,
                occurredAt: rawEvents.occurredAt,
              })
              .from(rawEvents)
              .where(
                and(
                  eq(rawEvents.teamId, teamId),
                  eq(rawEvents.source, 'web'),
                  ...(firstRun.websiteScanId
                    ? [
                        sql`${rawEvents.sourceMetadata}->>'websiteScanId' = ${firstRun.websiteScanId}`,
                      ]
                    : [gte(rawEvents.createdAt, firstRun.starterSelectedAt)]),
                  rawEventVisibleToUser(userId),
                  rawEventIsActive(),
                  sql`(${rawEvents.sourceMetadata} ->> 'firstRunWebsiteScan') = 'true'`,
                ),
              )
              .orderBy(asc(rawEvents.createdAt))
              .limit(5),
            firstRun.websiteScanId
              ? db
                  .select({
                    status: websiteRuns.status,
                    providerFinishedAt: websiteRuns.providerFinishedAt,
                    handoffAt: websiteRuns.handoffAt,
                  })
                  .from(websiteRuns)
                  .where(
                    and(eq(websiteRuns.id, firstRun.websiteScanId), eq(websiteRuns.teamId, teamId)),
                  )
                  .limit(1)
              : [],
          ]);
          let extra: (typeof pages)[number] | null = null;
          if (
            firstRun.captureEventId &&
            !pages.some((page) => page.id === firstRun.captureEventId)
          ) {
            const [captured] = await db
              .select({
                id: rawEvents.id,
                contentText: rawEvents.contentText,
                occurredAt: rawEvents.occurredAt,
              })
              .from(rawEvents)
              .where(
                and(
                  eq(rawEvents.id, firstRun.captureEventId),
                  eq(rawEvents.teamId, teamId),
                  eq(rawEvents.source, 'web'),
                  rawEventVisibleToUser(userId),
                  rawEventIsActive(),
                  sql`(${rawEvents.sourceMetadata} ->> 'firstRunWebsiteScan') = 'true'`,
                ),
              )
              .limit(1);
            extra = captured ?? null;
          }
          const listed = listedWebsiteSourceEvents(pages, extra);
          const eventIds = listed.map((page) => page.id);
          const suggestions = await loadSuggestions(eventIds, firstRun.workStyle);
          const sources: FirstRunSource[] = listed.map((page, index) => ({
            n: index + 1,
            kind: 'Web page',
            title: page.contentText?.split('\n')[0]?.slice(0, 80) ?? `Page ${String(index + 1)}`,
            meta: firstRun.websiteHost ?? '',
            href: `/app/timeline?event=${page.id}`,
          }));
          return {
            firstRun,
            teamName,
            inboundEmail,
            recordTitle: firstRun.websiteHost
              ? `Starter context from ${firstRun.websiteHost}`
              : 'Starter context from your website',
            recordMeta:
              listed.length > 0
                ? `Website · ${String(listed.length)} page${listed.length === 1 ? '' : 's'} read`
                : 'Website',
            summary: listed[0]?.contentText?.slice(0, 600) ?? null,
            note: 'This is your public website, not your team’s work yet. The record starts updating itself once a channel or your email is connected.',
            sources,
            suggestions,
            processingSteps: websiteProcessingSteps({
              host: firstRun.websiteHost,
              failureReason: firstRun.scanFailureReason,
              pageCount: listed.length,
              hasSuggestions: suggestions.length > 0,
              queued: runs[0]?.status === 'queued',
              saved: Boolean(runs[0]?.handoffAt ?? firstRun.firstCaptureLandedAt),
              fetched:
                Boolean(runs[0]?.providerFinishedAt) || Boolean(firstRun.firstCaptureLandedAt),
            }),
            emailArrived: false,
          };
        }
      }

      return {
        firstRun,
        teamName,
        inboundEmail,
        recordTitle: 'Your workspace',
        recordMeta: '',
        summary: null,
        note: 'Your timeline fills from what your team captures.',
        sources: [],
        suggestions: [],
        processingSteps: [],
        emailArrived: false,
      };
    },

    async refreshDocumentCapture(): Promise<FirstRunState | null> {
      await ensureMember();
      const current = await loadState();
      if (
        !current?.captureDocumentId ||
        current.starterPath !== 'document' ||
        current.phase !== 'processing'
      )
        return current;
      const [version] = await db
        .select({
          processingStatus: documentVersions.processingStatus,
          sourceEventId: documentVersions.sourceEventId,
        })
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.documentId, current.captureDocumentId),
            eq(documentVersions.teamId, teamId),
          ),
        )
        .orderBy(
          current.starterSelectedAt
            ? asc(documentVersions.version)
            : desc(documentVersions.version),
        )
        .limit(1);
      if (version?.processingStatus === 'failed') return current;
      if (!version?.sourceEventId) return current;
      const suggestionCount = await countSuggestionsForEvents([version.sourceEventId]);
      const ready =
        version.processingStatus === 'embedded' ||
        version.processingStatus === 'chunked' ||
        suggestionCount > 0;
      if (!ready && !current.captureEventId) {
        return attachCapture({ eventId: version.sourceEventId, expectedSelection: current });
      }
      if (ready) {
        return attachCapture({
          eventId: version.sourceEventId,
          landed: true,
          expectedSelection: current,
        });
      }
      return current;
    },
  };
}
