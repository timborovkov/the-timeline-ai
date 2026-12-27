import type { TimelineEventClass, TimelineVisualWeight } from '#src/event-class.js';
import { AGENT_MEMORY_WEBHOOK_NAME, LEGACY_MCP_NOTE_NAME } from '#src/timeline/agent-capture.js';
import type { TimelineMomentFamily } from '#src/timeline-moments/assignment.js';
import {
  timelineDateKey,
  timelineMomentAnchorId,
  type TimelineEventSource,
  type TimelineMomentKind,
} from '#src/timeline-moments/index.js';
import type { MaterializedMomentMetadata } from '#src/timeline-moments/materialized.js';

/**
 * The list payload for one materialized moment. It carries no source text,
 * snapshots or member rows; expanding a moment loads its events separately.
 */
export interface TimelineMomentHeader {
  /** Stable public id (`moment:<key>`), used by pins and deep links. */
  id: string;
  /** Row id, used to load the moment's events. */
  momentId: string;
  anchorId: string;
  kind: TimelineMomentKind;
  family: TimelineMomentFamily;
  eventClass: TimelineEventClass;
  visualWeight: TimelineVisualWeight;
  source: TimelineEventSource;
  sourceLabel: string;
  actorLabel: string;
  contextLabel: string;
  title: string;
  subtitle: string | null;
  preview: string | null;
  summary: string | null;
  aiGenerated: boolean;
  startedAt: string;
  endedAt: string;
  /** Workspace-local day of the newest event; rows are banded by it. */
  dateKey: string;
  eventCount: number;
  metadata: MaterializedMomentMetadata;
}

export interface TimelineMomentHeaderRow {
  id: string;
  momentKey: string;
  kind: string;
  eventClass: string;
  visualWeight: string;
  source: TimelineEventSource;
  sourceLabel: string;
  actorLabel: string;
  contextLabel: string;
  deterministicTitle: string;
  deterministicSubtitle: string | null;
  deterministicPreview: string | null;
  aiTitle: string | null;
  aiSummary: string | null;
  startedAt: Date;
  endedAt: Date;
  eventCount: number;
  metadata: unknown;
}

/** Trimmed text, or null when blank; generated text may arrive empty. */
export function presentText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? null : trimmed;
}

export function timelineMomentPublicId(momentKey: string): string {
  return `moment:${momentKey}`;
}

export function toTimelineMomentHeader(
  row: TimelineMomentHeaderRow,
  timezone: string,
): TimelineMomentHeader {
  const metadata = (
    typeof row.metadata === 'object' && row.metadata !== null ? row.metadata : { family: 'other' }
  ) as MaterializedMomentMetadata;
  const id = timelineMomentPublicId(row.momentKey);
  const aiTitle = presentText(row.aiTitle);
  // Rows stored before agents identified themselves carry the capture transport's name
  // and envelope until their moment is next rebuilt.
  const viaMemoryWebhook = row.sourceLabel === AGENT_MEMORY_WEBHOOK_NAME;
  if (row.kind === 'webhook' && (viaMemoryWebhook || row.sourceLabel === LEGACY_MCP_NOTE_NAME)) {
    const label = viaMemoryWebhook ? AGENT_MEMORY_WEBHOOK_NAME : 'Agent';
    row = {
      ...row,
      kind: 'agent_note',
      sourceLabel: label,
      contextLabel: label,
      deterministicTitle: 'Agent note',
      deterministicSubtitle: null,
      deterministicPreview: null,
    };
  }
  return {
    id,
    momentId: row.id,
    anchorId: timelineMomentAnchorId(id),
    kind: row.kind as TimelineMomentKind,
    family: metadata.family,
    eventClass: row.eventClass as TimelineEventClass,
    visualWeight: row.visualWeight as TimelineVisualWeight,
    source: row.source,
    sourceLabel: row.sourceLabel,
    actorLabel: row.actorLabel,
    contextLabel: row.contextLabel,
    title: aiTitle ?? row.deterministicTitle,
    subtitle: row.deterministicSubtitle,
    preview: row.deterministicPreview,
    summary: presentText(row.aiSummary),
    aiGenerated: aiTitle !== null,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt.toISOString(),
    dateKey: timelineDateKey(row.endedAt, timezone),
    eventCount: row.eventCount,
    metadata,
  };
}

/** The row's count cue; CI counts runs, never the lifecycle deliveries of one run. */
export function timelineMomentCountCue(
  header: Pick<TimelineMomentHeader, 'eventCount' | 'eventClass' | 'kind' | 'metadata'>,
): string | null {
  const ci = header.metadata.ci;
  if (header.metadata.family === 'github_ci' && ci) {
    return ci.runs === 1 ? null : `${String(ci.runs)} runs`;
  }
  if (header.eventCount < 2) return null;
  if (header.eventClass === 'communication') return `${String(header.eventCount)} messages`;
  return `${String(header.eventCount)} updates`;
}
