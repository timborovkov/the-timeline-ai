'use client';

import { truncateFilenameMiddle } from '@timeline/shared/documents/presentation';
import { isMachineIdentityLabel } from '@timeline/shared/event-class';
import {
  agentCaptureFromEvent,
  agentLabel,
  agentSessionLabel,
  agentSurfaceLabel,
} from '@timeline/shared/timeline/agent-capture';
import { ExternalLink, History, Trash2 } from 'lucide-react';
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Dispatch, SetStateAction } from 'react';

import { removeConversationalEventAction } from '@/app/actions/events';
import { CitationCopyChip } from '@/components/artifact-reference-chip';
import { ChatViewContextBinder } from '@/components/chat/chat-view-context';
import { VirtualList } from '@/components/collections/virtual-list';
import { DocumentPreview } from '@/components/documents/document-preview';
import { EmptyState } from '@/components/empty-state';
import { EventVisibilityForm, type SavedEventVisibility } from '@/components/event-visibility-form';
import { useInspector } from '@/components/inspector-context';
import { IntentLink, ParamLink } from '@/components/navigation-pending';
import { PinOverflowMenu } from '@/components/pins/pin-overflow-menu';
import { TimestampTooltip } from '@/components/relative-timestamp';
import { SourceOriginalDisclosure } from '@/components/source-original';
import { TechnicalDetails } from '@/components/technical-details';
import { useAppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ItemActionGroup, ItemOverflowMenu } from '@/components/ui/item-actions';
import { useRegionalFormat, useWorkspaceTimezone } from '@/components/workspace-timezone-context';
import { getAppMainScrollElement } from '@/lib/app-scroll';
import { chatViewLabel } from '@/lib/chat-view';
import {
  displayText,
  formatDisplayDateParts,
  formatDisplayDateTime,
  formatDisplayTime,
} from '@/lib/display-dates';
import { notifyAction } from '@/lib/notify';
import { formatDisplayNumber, type RegionalFormat } from '@/lib/regional-format';
import { authoredCaptureFromEvent } from '@/lib/source-original';
import { statusLabel } from '@/lib/status-labels';
import type { TimelineCapturedFile } from '@/lib/timeline-captured-files';
import {
  MOMENT_KIND_ICON,
  displayMomentTitle,
  metaObject,
  momentInspectorTitle,
  stringMeta,
} from '@/lib/timeline-moment-display';
import {
  buildTimelineMoments,
  actorLabelsByTelegramUserId,
  filterTimelineMomentsByImpact,
  formatDateSection,
  meetingDetailHrefForMoment,
  displayMeta,
  telegramUsernameLabel,
  formatTimelineAttachmentText,
  timelineAttachmentSummaryFromMetadata,
  type ImpactItem,
  type TimelineImpactFilter,
  type TimelineMoment,
} from '@/lib/timeline-moments';
import type { TimelineArtifactCluster, TimelineEvent } from '@/lib/timeline-types';
import { cn } from '@/lib/utils';

interface Props {
  events: TimelineEvent[];
  authorMap: Map<string, { id: string; name: string | null; email: string }>;
  /** Signed GET URLs keyed by event id. Missing entries render the player disabled. */
  audioUrlMap?: Map<string, string>;
  currentUserId: string;
  isAdmin: boolean;
  members?: { id: string; label: string }[];
  compact?: boolean;
  maxMoments?: number;
  serverMoments?: TimelineMoment[];
  pinnedMomentIds?: ReadonlySet<string>;
  emptyLabel?: string;
  emptyAction?: { href: string; label: string; body: string };
  impactFilter?: TimelineImpactFilter;
  impactItemsByEventId?: Record<string, ImpactItem[]>;
  artifactClustersByEventId?: Record<string, TimelineArtifactCluster>;
  capturedFilesByEventId?: Record<string, TimelineCapturedFile[]>;
  focusEventId?: string | null;
  focusMomentId?: string | null;
  timezone?: string;
  mode?: 'moments' | 'events';
  onEndReached?: () => void;
}

const EMPTY_MEMBERS: NonNullable<Props['members']> = [];
const EMPTY_ARTIFACT_CLUSTERS_BY_EVENT_ID: NonNullable<Props['artifactClustersByEventId']> = {};
const EMPTY_CAPTURED_FILES_BY_EVENT_ID: NonNullable<Props['capturedFilesByEventId']> = {};
const EMPTY_PINNED_MOMENT_IDS: ReadonlySet<string> = new Set<string>();
const EMPTY_MOMENTS: TimelineMoment[] = [];

const IMPACT_LABEL: Record<ImpactItem['kind'], string> = {
  task: 'Task',
  board: 'Board',
  object: 'Object',
  calendar: 'Calendar',
  document: 'Document',
  decision: 'Decision',
  approval: 'Approval',
};

const INSPECTOR_RAW_EVENT_LIMIT = 3;
const SOURCE_EVIDENCE_BODY_CHARACTER_LIMIT = 240;
const SOURCE_EVIDENCE_BODY_LINE_LIMIT = 3;

function eventDate(input: Date | string): Date {
  if (input instanceof Date) return input;
  return new Date(input);
}

function formatMetadataValue(value: unknown, timezone: string): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return displayText(value, { timezone });
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return '[unserializable]';
  }
}

function positiveIntegerMeta(meta: Record<string, unknown>, key: string): number | null {
  const value = meta[key];
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function friendlyMeta(meta: Record<string, unknown>, key: string, timezone: string): string | null {
  const value = formatMetadataValue(meta[key], timezone).trim();
  return value.length > 0 ? value : null;
}

function formatVisibilitySummary(events: TimelineEvent[], locale: string): string {
  const counts = new Map<string, number>();
  for (const event of events) {
    counts.set(event.visibility, (counts.get(event.visibility) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([visibility, count]) =>
      count === events.length
        ? visibility
        : `${visibility} x ${formatDisplayNumber(count, locale)}`,
    )
    .join(' · ');
}

function formatSourceLabel(event: Pick<TimelineEvent, 'source' | 'sourceMetadata'>): string {
  const agent = agentCaptureFromEvent(event);
  return agent ? agentSurfaceLabel(agent.identity) : titleCase(event.source);
}

function titleCase(value: string): string {
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim();
}

function normalizedText(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isRepeatedContext(value: string, ...primary: (string | null | undefined)[]): boolean {
  const normalized = normalizedText(value);
  if (!normalized) return true;
  return primary.some((item) => {
    const candidate = normalizedText(item);
    return ` ${candidate} `.includes(` ${normalized} `);
  });
}

function supportingText(moment: TimelineMoment, fallback: string): string {
  const preview = moment.preview?.trim();
  const title = displayMomentTitle(moment);
  if (!preview) return fallback;
  if (normalizedText(preview) === normalizedText(title)) return fallback;
  if (preview.toLowerCase().startsWith(title.toLowerCase())) {
    const remainder = preview
      .slice(title.length)
      .replace(/^[\s.:;—–-]+/, '')
      .trim();
    if (remainder) return remainder;
  }
  return preview;
}

function humanizeImpact(item: ImpactItem): string {
  const parts = item.label.split('·').flatMap((part) => {
    const trimmed = part.trim();
    return trimmed ? [trimmed] : [];
  });
  const operation = parts.at(-1)?.toLowerCase();
  if (operation === 'create' || operation === 'created') {
    const target = (parts.at(-2) ?? item.kind).replaceAll('_', ' ').toLowerCase();
    return `Created ${target}`;
  }
  if (operation === 'update' || operation === 'updated') {
    const target = (parts.at(-2) ?? item.kind).replaceAll('_', ' ').toLowerCase();
    return `Updated ${target}`;
  }
  return `${IMPACT_LABEL[item.kind]} · ${item.label}`;
}

function eventCitationRef(eventId: string): { kind: 'timeline_event'; id: string } {
  return { kind: 'timeline_event', id: eventId };
}

/** A run reports several lifecycle deliveries and attempts; count each run once. */
function distinctRunCount(moment: TimelineMoment): number {
  const runs = new Set<string>();
  for (const event of moment.rawEvents) {
    runs.add(stringMeta(metaObject(event.sourceMetadata), 'external_object_id') ?? event.id);
  }
  return runs.size;
}

function groupingCue(moment: TimelineMoment): string | null {
  if (moment.kind === 'ci_deploy') {
    const runs = distinctRunCount(moment);
    return runs < 2 ? null : `${runs} runs`;
  }
  const count = moment.rawEvents.length;
  if (count < 2) return null;
  if (moment.eventClass === 'communication') return `${count} messages`;
  return `${count} events`;
}

function rowContextParts(moment: TimelineMoment): string[] {
  const title = displayMomentTitle(moment);
  return [
    isRepeatedContext(moment.sourceLabel, title) ? null : moment.sourceLabel,
    isRepeatedContext(moment.actorLabel, moment.sourceLabel, title) ? null : moment.actorLabel,
    isRepeatedContext(moment.contextLabel, moment.sourceLabel, title, moment.actorLabel)
      ? null
      : moment.contextLabel,
    groupingCue(moment),
  ].filter((part): part is string => Boolean(part));
}

function workspaceImpactItems(moment: TimelineMoment): ImpactItem[] {
  const title = displayMomentTitle(moment);
  return moment.impactItems.filter((item) => {
    if (isMachineIdentityLabel(item.label)) return false;
    if (isRepeatedContext(item.label, title)) return false;
    if (item.kind === 'object' && moment.visualWeight === 'pulse') return false;
    return item.kind !== 'object' || Boolean(item.href);
  });
}

function humanClusters(moment: TimelineMoment): TimelineArtifactCluster[] {
  return moment.artifactClusters.filter(
    (cluster) => cluster.canonicalName && !isMachineIdentityLabel(cluster.canonicalName),
  );
}

function externalSourceHref(moment: TimelineMoment): string | null {
  for (const event of moment.rawEvents) {
    const meta = metaObject(event.sourceMetadata);
    const github = metaObject(meta.github);
    const url =
      stringMeta(meta, 'external_url') ?? stringMeta(github, 'url') ?? stringMeta(meta, 'url');
    if (url && /^https?:\/\//i.test(url)) return url;
  }
  return null;
}

function addCaptureDetails(
  entries: [string, string][],
  seen: Set<string>,
  event: TimelineEvent,
  timezone: string,
): void {
  const agent = agentCaptureFromEvent(event)?.identity;
  if (!agent) {
    const webhook = stringMeta(metaObject(event.sourceMetadata), 'ingest_webhook_name');
    addDetail(entries, seen, 'Webhook', webhook, timezone);
    return;
  }
  addDetail(entries, seen, 'Agent', agent.name, timezone);
  addDetail(entries, seen, 'Harness', agent.harness, timezone);
  addDetail(entries, seen, 'Session', agent.session, timezone);
  addDetail(entries, seen, 'Model', agent.model, timezone);
  addDetail(entries, seen, 'Connection', agent.connection, timezone);
}

function inspectorFacts(moment: TimelineMoment, timezone: string): [string, string][] {
  const lead = moment.rawEvents[0];
  if (!lead) return [];
  const meta = metaObject(lead.sourceMetadata);
  const entries: [string, string][] = [];
  const seen = new Set<string>();
  addDetail(
    entries,
    seen,
    'Repository',
    firstMetaString(meta, ['repo', 'repository', 'project']),
    timezone,
  );
  addDetail(
    entries,
    seen,
    'Branch',
    firstMetaString(meta, ['head_branch', 'branch', 'ref']),
    timezone,
  );
  addDetail(
    entries,
    seen,
    'Status',
    firstMetaString(meta, ['conclusion', 'status', 'state']),
    timezone,
  );
  addDetail(entries, seen, 'Event', firstMetaString(meta, ['event_type', 'event']), timezone);
  addCaptureDetails(entries, seen, lead, timezone);
  return entries.filter(([, value]) => !isRepeatedContext(value, displayMomentTitle(moment)));
}

function firstMetaString(meta: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const direct = stringMeta(meta, key);
    if (direct) return direct;
  }
  for (const value of Object.values(meta)) {
    const nested = metaObject(value);
    for (const key of keys) {
      const nestedVal = stringMeta(nested, key);
      if (nestedVal) return nestedVal;
    }
  }
  return null;
}

function evidenceSourceLabel(evidence: TimelineArtifactCluster['relatedEvidence'][number]): string {
  return evidence.provider ?? evidence.source ?? 'source';
}

function evidenceStrengthLabel(
  evidence: TimelineArtifactCluster['relatedEvidence'][number],
): string {
  if (evidence.authoritative) return 'status source';
  return titleCase(evidence.strength);
}

function shouldCapSourceEvidenceBody(body: string): boolean {
  if (body.length > SOURCE_EVIDENCE_BODY_CHARACTER_LIMIT) return true;
  return body.split(/\r\n|\r|\n/).length > SOURCE_EVIDENCE_BODY_LINE_LIMIT;
}

function rawEventBody(event: TimelineEvent, timezone: string): string {
  const meta = metaObject(event.sourceMetadata);
  const content = authoredCaptureFromEvent(event)?.text ?? event.contentText?.trim();
  if (content) return displayText(formatTimelineAttachmentText(content), { timezone });
  const caption = stringMeta(meta, 'tg_caption');
  if (caption) return displayText(caption, { timezone });
  const attachmentSummary = timelineAttachmentSummaryFromMetadata(meta);
  if (attachmentSummary) return displayText(attachmentSummary, { timezone });
  const transcriptionStatus = transcriptionStatusMessage(event);
  if (transcriptionStatus) return transcriptionStatus;
  return 'Source event captured.';
}

function truncateNullableFilename(value: string | null): string | null {
  return value ? truncateFilenameMiddle(value) : null;
}

function addDetail(
  entries: [string, string][],
  seen: Set<string>,
  label: string,
  value: string | null,
  timezone: string,
) {
  if (!value || seen.has(label)) return;
  seen.add(label);
  entries.push([label, displayText(value, { timezone })]);
}

function inspectorSourceDetailEntries(
  moment: TimelineMoment,
  timezone: string,
): [string, string][] {
  const entries: [string, string][] = [];
  const seen = new Set<string>();
  const actorByTelegramUserId = actorLabelsByTelegramUserId(moment.rawEvents);
  for (const event of moment.rawEvents) {
    if (typeof event.sourceMetadata !== 'object' || event.sourceMetadata === null) continue;
    const meta = event.sourceMetadata as Record<string, unknown>;
    if (event.source === 'telegram') {
      addDetail(
        entries,
        seen,
        'Sender',
        rawEventActorLabel(event, actorByTelegramUserId),
        timezone,
      );
      addDetail(entries, seen, 'Chat', stringMeta(meta, 'tg_chat_title'), timezone);
      addDetail(entries, seen, 'Chat type', stringMeta(meta, 'tg_chat_type'), timezone);
      addDetail(entries, seen, 'Caption', stringMeta(meta, 'tg_caption'), timezone);
    } else if (event.source === 'slack') {
      addDetail(entries, seen, 'Sender', stringMeta(meta, 'slack_sender_name'), timezone);
      addDetail(entries, seen, 'Channel', stringMeta(meta, 'slack_channel_name'), timezone);
    } else if (event.source === 'email') {
      addDetail(entries, seen, 'Subject', stringMeta(meta, 'subject'), timezone);
      addDetail(
        entries,
        seen,
        'From',
        formatMetadataValue(meta.from, timezone).trim() || null,
        timezone,
      );
    } else if (event.source === 'document') {
      addDetail(
        entries,
        seen,
        'Document',
        truncateNullableFilename(stringMeta(meta, 'document_name') ?? stringMeta(meta, 'name')),
        timezone,
      );
      addDetail(entries, seen, 'Origin', stringMeta(meta, 'source'), timezone);
    } else if (event.source === 'meeting' || event.source === 'calendar') {
      addDetail(entries, seen, 'Title', stringMeta(meta, 'title'), timezone);
    } else if (event.source === 'integration') {
      addDetail(entries, seen, 'Provider', stringMeta(meta, 'provider'), timezone);
      addDetail(entries, seen, 'Event', stringMeta(meta, 'event_type'), timezone);
      addDetail(entries, seen, 'Actor', friendlyMeta(meta, 'actor', timezone), timezone);
    } else if (event.source === 'ingest_webhook') {
      addCaptureDetails(entries, seen, event, timezone);
      if (!agentCaptureFromEvent(event)) {
        addDetail(entries, seen, 'Content type', stringMeta(meta, 'content_type'), timezone);
      }
    }
  }
  return entries;
}

function transcribeFailed(meta: unknown): boolean {
  return (
    typeof meta === 'object' &&
    meta !== null &&
    typeof (meta as Record<string, unknown>).transcription_failed_at === 'string'
  );
}

function transcribed(meta: unknown): boolean {
  return (
    typeof meta === 'object' &&
    meta !== null &&
    typeof (meta as Record<string, unknown>).transcribed_at === 'string'
  );
}

function transcriptionStatusMessage(event: TimelineEvent): string | null {
  if (!event.contentAudioUrl || transcribed(event.sourceMetadata)) return null;
  return transcribeFailed(event.sourceMetadata)
    ? 'Transcription failed; voice memo is still playable.'
    : 'Transcribing…';
}

function canRemoveConversational(
  event: TimelineEvent,
  currentUserId: string,
  isAdmin: boolean,
): boolean {
  return (
    (event.source === 'telegram' || event.source === 'slack') &&
    (isAdmin || event.authorUserId === currentUserId)
  );
}

function canEditVisibility(event: TimelineEvent, currentUserId: string): boolean {
  return event.visibilityOwnerUserId === currentUserId;
}

function rawEventActorLabel(
  event: TimelineEvent,
  actorByTelegramUserId = new Map<string, string>(),
): string {
  const meta = metaObject(event.sourceMetadata);
  if (event.source === 'telegram') {
    const userId = displayMeta(meta, 'tg_user_id');
    return (
      stringMeta(meta, 'tg_sender_name') ??
      telegramUsernameLabel(meta) ??
      (userId ? actorByTelegramUserId.get(userId) : null) ??
      'Telegram sender'
    );
  }
  if (event.source === 'slack') {
    return stringMeta(meta, 'slack_sender_name') ?? 'Slack sender';
  }
  if (event.source === 'document') {
    const source = stringMeta(meta, 'source');
    return source ? `${source} attachment` : 'Document';
  }
  if (event.source === 'ingest_webhook') {
    const agent = agentCaptureFromEvent(event);
    if (agent) return agentLabel(agent.identity);
    return stringMeta(meta, 'ingest_webhook_name') ?? 'Ingest webhook';
  }
  return event.source;
}

function rawEventContextLabel(event: TimelineEvent): string | null {
  const meta = metaObject(event.sourceMetadata);
  if (event.source === 'telegram') {
    const label = stringMeta(meta, 'tg_chat_title') ?? stringMeta(meta, 'tg_chat_type');
    return label ? displayText(label) : null;
  }
  if (event.source === 'slack') {
    const label = stringMeta(meta, 'slack_channel_name');
    return label ? displayText(label) : 'Unnamed channel';
  }
  if (event.source === 'document') {
    const label = stringMeta(meta, 'document_name') ?? stringMeta(meta, 'name');
    return label ? displayText(truncateFilenameMiddle(label)) : null;
  }
  if (event.source === 'ingest_webhook') {
    const agent = agentCaptureFromEvent(event);
    if (agent) return agentSessionLabel(agent.identity);
    const label = stringMeta(meta, 'ingest_webhook_name');
    return label ? displayText(label) : null;
  }
  return null;
}

function rawEventDocumentLink(event: TimelineEvent): {
  href: string;
  label: string;
  title: string;
  documentId: string;
  versionId: string | null;
  versionNumber: number | null;
  canPreview: boolean;
} | null {
  const meta = metaObject(event.sourceMetadata);
  const documentId = stringMeta(meta, 'document_id') ?? stringMeta(meta, 'documentId');
  if (!documentId) return null;
  const action = stringMeta(meta, 'action');
  const filename = stringMeta(meta, 'document_name') ?? stringMeta(meta, 'name') ?? 'Attachment';
  return {
    href: `/app/documents/${documentId}`,
    label: displayText(truncateFilenameMiddle(filename)),
    title: displayText(filename),
    documentId,
    versionId: stringMeta(meta, 'document_version_id') ?? stringMeta(meta, 'documentVersionId'),
    versionNumber: positiveIntegerMeta(meta, 'document_version'),
    canPreview: action === 'upload' || action === 'new_version',
  };
}

function groupedByDate(moments: TimelineMoment[]): [string, TimelineMoment[]][] {
  const groups = new Map<string, TimelineMoment[]>();
  for (const moment of moments) {
    // Group and key by stable YYYY-MM-DD dateKey, not the locale-formatted label.
    const existing = groups.get(moment.dateKey);
    if (existing) existing.push(moment);
    else groups.set(moment.dateKey, [moment]);
  }
  return [...groups.entries()];
}

interface TimelineArchiveRow {
  kind: 'day' | 'moment';
  moment: TimelineMoment;
}

const STICKY_DATE_BAND = {
  isHeader: (row: TimelineArchiveRow) => row.kind === 'day',
  className: 'sticky top-[var(--timeline-toolbar-height,2.75rem)] z-10',
};

function timelineArchiveRows(dateGroups: [string, TimelineMoment[]][]): TimelineArchiveRow[] {
  const rows: TimelineArchiveRow[] = [];
  for (const [, moments] of dateGroups) {
    const first = moments[0];
    if (first) rows.push({ kind: 'day', moment: first });
    for (const moment of moments) rows.push({ kind: 'moment', moment });
  }
  return rows;
}

function subscribeToDayChanges(checkLabel: () => void): () => void {
  const timer = window.setInterval(checkLabel, 30_000);
  return () => {
    window.clearInterval(timer);
  };
}

export function TimelineDayLabel({
  dateKey,
  occurredAt,
  fallbackLabel,
  timezone,
}: {
  dateKey: string;
  occurredAt: string | undefined;
  fallbackLabel: string;
  timezone: string;
}) {
  const { locale } = useRegionalFormat();
  const label = useSyncExternalStore(
    subscribeToDayChanges,
    () => (occurredAt ? formatDateSection(occurredAt, new Date(), timezone) : fallbackLabel),
    () => fallbackLabel,
  );
  if (label === 'Today' || label === 'Yesterday') {
    return (
      <TimestampTooltip value={dateKey}>
        <span>{label}</span>
      </TimestampTooltip>
    );
  }
  if (locale === 'en-US') return label;
  return formatDisplayDateParts(
    dateKey,
    { timezone, locale },
    {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      year: /\b\d{4}\b/.test(label) ? 'numeric' : undefined,
    },
  );
}

function MomentDayLabel({ moment, timezone }: { moment: TimelineMoment; timezone: string }) {
  return (
    <TimelineDayLabel
      dateKey={moment.dateKey}
      occurredAt={moment.rawEvents[0]?.occurredAt}
      fallbackLabel={moment.dateLabel}
      timezone={timezone}
    />
  );
}

function InspectorBody({
  moment,
  audioUrlMap,
  currentUserId,
  isAdmin,
  members,
  capturedFilesByEventId,
  timezone,
}: {
  moment: TimelineMoment;
  audioUrlMap?: Map<string, string>;
  currentUserId: string;
  isAdmin: boolean;
  members: { id: string; label: string }[];
  capturedFilesByEventId: Record<string, TimelineCapturedFile[]>;
  timezone: string;
}) {
  const [visibleRawEventCount, setVisibleRawEventCount] = useState(INSPECTOR_RAW_EVENT_LIMIT);
  const visibleRawEvents = moment.rawEvents.slice(0, visibleRawEventCount);
  const hiddenRawEventCount = moment.rawEvents.length - visibleRawEvents.length;
  const actorByTelegramUserId = actorLabelsByTelegramUserId(moment.rawEvents);
  const impactItems = workspaceImpactItems(moment);
  const clusters = humanClusters(moment);
  const facts = inspectorFacts(moment, timezone);
  const href = externalSourceHref(moment);
  const meetingHref = meetingDetailHrefForMoment(moment);
  const preview = supportingText(moment, '');
  const previewText = normalizedText(preview.replace(/(?:\.\.\.|…)$/, ''));
  const repeatsSource =
    previewText.length > 0 &&
    moment.rawEvents.some((event) =>
      normalizedText(authoredCaptureFromEvent(event)?.text ?? event.contentText).includes(
        previewText,
      ),
    );
  // Compact list rows must not remove an owner's evidence-management controls
  // from the inspector, including when All events renders every row as a pulse.
  const compactEvidence =
    moment.visualWeight === 'pulse' &&
    !moment.rawEvents.some(
      (event) =>
        authoredCaptureFromEvent(event) !== null ||
        canEditVisibility(event, currentUserId) ||
        canRemoveConversational(event, currentUserId, isAdmin),
    );

  return (
    <div className="space-y-5">
      {preview && !repeatsSource && preview !== displayMomentTitle(moment) ? (
        <p className="break-words text-sm leading-6 text-fg-muted">{preview}</p>
      ) : null}
      {facts.length > 0 ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-fg-dim">{label}</dt>
              <dd className="min-w-0 break-words text-fg">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {href || meetingHref ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {href ? (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-fg-muted underline decoration-border underline-offset-4 transition-colors hover:text-signal hover:decoration-signal"
            >
              Open source
              <ExternalLink aria-hidden="true" className="size-3" />
            </a>
          ) : null}
          {meetingHref ? (
            <IntentLink
              href={meetingHref}
              className="inline-flex items-center text-sm text-fg-muted underline decoration-border underline-offset-4 transition-colors hover:text-signal hover:decoration-signal"
            >
              Open transcript
            </IntentLink>
          ) : null}
        </div>
      ) : null}
      {impactItems.length > 0 ? (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-fg">Impact</h3>
          <ul className="space-y-1.5">
            {impactItems.map((item) => (
              <li
                key={JSON.stringify([item.kind, item.sourceEventId, item.href, item.label])}
                className="rounded-md bg-surface-2 px-3 py-2.5"
              >
                {item.href ? (
                  <IntentLink
                    href={item.href}
                    className="inline-flex max-w-full items-center gap-1 break-words text-fg underline decoration-border underline-offset-4 transition-colors hover:text-signal hover:decoration-signal"
                  >
                    <span className="min-w-0 break-words">{humanizeImpact(item)}</span>
                    <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
                  </IntentLink>
                ) : (
                  <span className="break-words">{humanizeImpact(item)}</span>
                )}
                {item.status ? <span> · {statusLabel(item.status)}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {
        <InspectorAttachments
          compactEvidence={compactEvidence}
          visibleRawEvents={visibleRawEvents}
          timezone={timezone}
          actorByTelegramUserId={actorByTelegramUserId}
          audioUrlMap={audioUrlMap}
          currentUserId={currentUserId}
          isAdmin={isAdmin}
          members={members}
          capturedFilesByEventId={capturedFilesByEventId}
          hiddenRawEventCount={hiddenRawEventCount}
          setVisibleRawEventCount={setVisibleRawEventCount}
        />
      }
      {clusters.length > 0 ? (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-fg">Related evidence</h3>
          <div className="space-y-3">
            {clusters.map((cluster) => (
              <ArtifactEvidenceBundle key={cluster.id} cluster={cluster} timezone={timezone} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function InspectorAttachments({
  compactEvidence,
  visibleRawEvents,
  timezone,
  actorByTelegramUserId,
  audioUrlMap,
  currentUserId,
  isAdmin,
  members,
  capturedFilesByEventId,
  hiddenRawEventCount,
  setVisibleRawEventCount,
}: {
  compactEvidence: boolean;
  visibleRawEvents: TimelineEvent[];
  timezone: string;
  actorByTelegramUserId: Map<string, string>;
  audioUrlMap: Map<string, string> | undefined;
  currentUserId: string;
  isAdmin: boolean;
  members: { id: string; label: string }[];
  capturedFilesByEventId: Record<string, TimelineCapturedFile[]>;
  hiddenRawEventCount: number;
  setVisibleRawEventCount: Dispatch<SetStateAction<number>>;
}) {
  const region = useRegionalFormat();
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-fg">
        {compactEvidence ? 'Activity' : 'Source evidence'}
      </h3>
      {compactEvidence ? (
        <ol className="space-y-2">
          {visibleRawEvents.map((event) => (
            <li key={event.id} className="min-w-0">
              <div className="flex min-w-0 items-center gap-2 text-sm">
                <time
                  dateTime={event.occurredAt}
                  className="shrink-0 font-mono text-xs text-fg-dim"
                >
                  {formatDisplayDateTime(event.occurredAt, region)}
                </time>
                <span className="min-w-0 truncate text-fg-muted">
                  {rawEventBody(event, timezone)}
                </span>
                <CitationCopyChip refValue={eventCitationRef(event.id)} className="shrink-0" />
              </div>
              <SourceOriginalDisclosure
                source={event.source}
                contentText={event.contentText}
                sourceMetadata={event.sourceMetadata}
                className="mt-2"
              />
            </li>
          ))}
        </ol>
      ) : (
        <ol className="space-y-2">
          {visibleRawEvents.map((event) => (
            <SourceEvidenceCard
              key={event.id}
              event={event}
              actorLabel={rawEventActorLabel(event, actorByTelegramUserId)}
              audioUrl={audioUrlMap?.get(event.id)}
              canEditVisibility={canEditVisibility(event, currentUserId)}
              canRemove={canRemoveConversational(event, currentUserId, isAdmin)}
              members={members}
              capturedFiles={capturedFilesByEventId[event.id] ?? []}
              timezone={timezone}
            />
          ))}
        </ol>
      )}
      {hiddenRawEventCount > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2 h-8"
          onClick={() => {
            setVisibleRawEventCount((count) => count + INSPECTOR_RAW_EVENT_LIMIT);
          }}
        >
          Show {formatDisplayNumber(hiddenRawEventCount, region.locale)} older evidence item
          {hiddenRawEventCount === 1 ? '' : 's'}
        </Button>
      ) : null}
    </section>
  );
}
function InspectorTechnicalDetails({
  moment,
  timezone,
}: {
  moment: TimelineMoment;
  timezone: string;
}) {
  const { locale } = useRegionalFormat();
  const metadata = inspectorSourceDetailEntries(moment, timezone);
  const evidenceIds = moment.rawEvents.map((event) => event.id).join(', ');
  return (
    <TechnicalDetails
      items={[
        { label: 'Moment ID', value: moment.id, copyValue: moment.id },
        { label: 'Event class', value: moment.eventClass },
        { label: 'Evidence IDs', value: evidenceIds, copyValue: evidenceIds },
        { label: 'Visibility', value: formatVisibilitySummary(moment.rawEvents, locale) },
        ...metadata.map(([label, value]) => ({ label, value, copyValue: value })),
      ]}
    />
  );
}

function ArtifactEvidenceBundle({
  cluster,
  timezone,
}: {
  cluster: TimelineArtifactCluster;
  timezone: string;
}) {
  const region = useRegionalFormat();
  const statusSources = cluster.relatedEvidence.filter((evidence) => evidence.authoritative).length;
  const evidenceCount = cluster.relatedEvidence.length;
  const evidenceCountLabel = formatDisplayNumber(evidenceCount, region.locale);
  return (
    <div className="space-y-3 py-2">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium leading-5 text-fg">
            {cluster.canonicalName}
          </p>
          <p className="mt-1 text-xs text-fg-dim">
            {titleCase(cluster.artifactType)} · {titleCase(cluster.status)} · {evidenceCountLabel}{' '}
            signal{evidenceCount === 1 ? '' : 's'}
          </p>
        </div>
        {statusSources > 0 ? (
          <span className="shrink-0 rounded-sm border border-signal/30 bg-signal-soft px-1.5 py-0.5 text-xs text-signal">
            {formatDisplayNumber(statusSources, region.locale)} status source
            {statusSources === 1 ? '' : 's'}
          </span>
        ) : null}
      </div>
      <details>
        <summary className="cursor-pointer text-xs font-medium text-fg-muted">
          {evidenceCountLabel} related source{evidenceCount === 1 ? '' : 's'}
        </summary>
        <ol className="mt-3 space-y-3">
          {cluster.relatedEvidence.map((evidence, index) => {
            const label = `${titleCase(evidenceSourceLabel(evidence))} · ${titleCase(evidence.role)}`;
            const body =
              evidence.snippet ??
              (evidence.externalObjectId
                ? `External reference ${evidence.externalObjectId}`
                : null);
            return (
              <li
                key={`${cluster.id}:${evidence.rawEventId ?? evidence.externalObjectId ?? index}`}
                className="border-l border-border pl-3"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-dim">
                  {evidence.rawEventId ? (
                    <ParamLink
                      pendingRegion={false}
                      href={`/app/timeline?event=${evidence.rawEventId}#ev-${evidence.rawEventId}`}
                      className="text-fg-muted transition-colors hover:text-signal"
                    >
                      {label}
                    </ParamLink>
                  ) : (
                    <span className="text-fg-muted">{label}</span>
                  )}
                  <span>{evidenceStrengthLabel(evidence)}</span>
                  {evidence.occurredAt ? (
                    <time data-visual-dynamic="timeline-timestamp" dateTime={evidence.occurredAt}>
                      {formatDisplayDateTime(evidence.occurredAt, region)}
                    </time>
                  ) : null}
                </div>
                {body ? (
                  <p className="mt-1 line-clamp-2 break-words text-sm leading-5 text-fg-muted">
                    {displayText(body, { timezone })}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
      </details>
    </div>
  );
}

function SourceEvidenceCard({
  event,
  actorLabel,
  audioUrl,
  canEditVisibility: visibilityEditable,
  canRemove,
  members,
  capturedFiles,
  timezone,
}: {
  event: TimelineEvent;
  actorLabel: string;
  audioUrl?: string;
  canEditVisibility: boolean;
  canRemove: boolean;
  members: { id: string; label: string }[];
  capturedFiles: TimelineCapturedFile[];
  timezone: string;
}) {
  const region = useRegionalFormat();
  const [quickViewOpen, setQuickViewOpen] = useState(false);
  const [savedVisibility, setSavedVisibility] = useState<SavedEventVisibility>({
    visibility: event.visibility,
    visibilityUserIds: event.visibilityUserIds ?? [],
  });
  const documentLink = rawEventDocumentLink(event);
  const context = rawEventContextLabel(event);
  const transcriptionStatus = transcriptionStatusMessage(event);
  const authored = authoredCaptureFromEvent(event);
  const body = rawEventBody(event, timezone);
  const capBody = shouldCapSourceEvidenceBody(body);
  const metaLine = [
    actorLabel,
    formatSourceLabel(event),
    context,
    formatDisplayDateTime(event.occurredAt, region),
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ');
  return (
    <li className="min-w-0 overflow-hidden rounded-md bg-bg p-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-dim">
          <span className="text-fg-muted">{actorLabel}</span>
          {actorLabel.toLowerCase() !== formatSourceLabel(event).toLowerCase() ? (
            <span>{formatSourceLabel(event)}</span>
          ) : null}
          {context && context !== actorLabel ? <span>{context}</span> : null}
          <time
            data-visual-dynamic="timeline-timestamp"
            dateTime={event.occurredAt}
            className="font-mono text-[11px]"
          >
            {formatDisplayDateTime(event.occurredAt, region)}
          </time>
          {event.visibility === 'private' ? <span>Private</span> : null}
        </div>
        <CitationCopyChip refValue={eventCitationRef(event.id)} />
      </div>
      {documentLink ? (
        <div className="mt-2 flex min-w-0 flex-wrap items-start gap-2">
          <IntentLink
            href={documentLink.href}
            title={documentLink.title}
            className="inline-flex min-h-7 max-w-full min-w-0 items-center rounded-sm border border-border bg-surface px-2 py-1 text-xs text-fg-muted transition-colors hover:text-signal"
          >
            <span className="min-w-0 truncate">Attachment · {documentLink.label}</span>
          </IntentLink>
          {documentLink.canPreview ? (
            <DocumentPreview
              target={{
                documentId: documentLink.documentId,
                versionId: documentLink.versionId,
                versionNumber: documentLink.versionNumber,
              }}
              label="Preview"
              compact
              className="w-full sm:w-auto sm:min-w-72"
            />
          ) : null}
        </div>
      ) : null}
      {capturedFiles.length > 0 ? (
        <div className="mt-2 space-y-2">
          {capturedFiles.map((file) => (
            <CapturedFileEvidence key={file.id} file={file} />
          ))}
        </div>
      ) : null}
      {authored?.title ? (
        <h4 className="mt-3 text-sm font-medium text-fg">{authored.title}</h4>
      ) : null}
      <p
        className={cn(
          'mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg-muted',
          capBody ? 'line-clamp-4' : null,
        )}
      >
        {body}
      </p>
      {capBody ? (
        <>
          <button
            type="button"
            onClick={() => {
              setQuickViewOpen(true);
            }}
            className="mt-2 inline-flex min-h-7 items-center rounded-sm border border-border bg-surface px-2 py-1 text-xs text-fg-muted transition-colors hover:border-border-strong hover:text-signal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/30"
          >
            View full evidence
          </button>
          <Dialog open={quickViewOpen} onOpenChange={setQuickViewOpen}>
            <DialogContent className="max-h-[min(720px,calc(100vh-2rem))] overflow-y-auto border-border bg-bg sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle>Source evidence</DialogTitle>
                <DialogDescription>{metaLine}</DialogDescription>
              </DialogHeader>
              <pre className="max-h-[min(520px,calc(100vh-14rem))] overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border bg-surface p-3 font-sans text-sm leading-6 text-fg-muted">
                {body}
              </pre>
            </DialogContent>
          </Dialog>
        </>
      ) : null}
      <SourceOriginalDisclosure
        source={event.source}
        contentText={event.contentText}
        sourceMetadata={event.sourceMetadata}
        className="mt-3"
      />
      {transcriptionStatus && body !== transcriptionStatus ? (
        <p className="mt-2 text-sm italic text-fg-dim">{transcriptionStatus}</p>
      ) : null}
      <SourceEvidenceActions
        event={event}
        actorLabel={actorLabel}
        audioUrl={audioUrl}
        visibility={savedVisibility}
        canEditVisibility={visibilityEditable}
        canRemove={canRemove}
        members={members}
        onVisibilitySaved={setSavedVisibility}
        region={region}
      />
    </li>
  );
}

function visibilityLabel(value: SavedEventVisibility, locale: string): string {
  if (value.visibility === 'private') return 'Private';
  if (value.visibility === 'specific_users') {
    return `Specific people · ${formatDisplayNumber(value.visibilityUserIds.length, locale)}`;
  }
  return 'Team visibility';
}

function evidenceTargetLabel(
  event: TimelineEvent,
  actorLabel: string,
  region: RegionalFormat,
): string {
  const firstLine = (authoredCaptureFromEvent(event)?.title ?? event.contentText)
    ?.split(/\r?\n/, 1)[0]
    ?.trim();
  const subject = firstLine?.length ? firstLine : 'Evidence item';
  const compactSubject = subject.length > 60 ? `${subject.slice(0, 57)}…` : subject;
  return `${formatSourceLabel(event)} evidence “${compactSubject}” from ${actorLabel} at ${formatDisplayDateTime(event.occurredAt, region)}`;
}

function SourceEvidenceActions({
  event,
  actorLabel,
  audioUrl,
  visibility,
  canEditVisibility: visibilityEditable,
  canRemove,
  members,
  onVisibilitySaved,
  region,
}: {
  event: TimelineEvent;
  actorLabel: string;
  audioUrl?: string;
  visibility: SavedEventVisibility;
  canEditVisibility: boolean;
  canRemove: boolean;
  members: { id: string; label: string }[];
  onVisibilitySaved: (value: SavedEventVisibility) => void;
  region: RegionalFormat;
}) {
  const targetLabel = evidenceTargetLabel(event, actorLabel, region);
  const hasActions = [Boolean(event.contentAudioUrl), visibilityEditable, canRemove].some(Boolean);
  if (!hasActions) return null;

  return (
    <ItemActionGroup
      placement="footer"
      label={`Actions for ${targetLabel}`}
      className="items-start sm:justify-start"
    >
      {event.contentAudioUrl ? (
        audioUrl ? (
          <audio
            src={audioUrl}
            controls
            aria-label={`Audio for ${targetLabel}`}
            preload="metadata"
            className="h-8 w-full basis-full"
          >
            <track kind="captions" src="data:text/vtt,WEBVTT" srcLang="en" label="Captions" />
          </audio>
        ) : (
          <p role="status" className="w-full basis-full text-xs text-fg-dim">
            Audio unavailable for this evidence item.
          </p>
        )
      ) : null}
      {visibilityEditable ? (
        <details className="min-w-0 basis-full text-xs">
          <summary className="w-fit cursor-pointer rounded-sm px-1 py-1.5 font-medium text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/30">
            {visibilityLabel(visibility, region.locale)}
          </summary>
          <EventVisibilityForm
            eventId={event.id}
            visibility={visibility.visibility}
            visibilityUserIds={visibility.visibilityUserIds}
            members={members}
            onSaved={onVisibilitySaved}
          />
        </details>
      ) : null}
      {canRemove ? <EvidenceRemovalAction event={event} targetLabel={targetLabel} /> : null}
    </ItemActionGroup>
  );
}

function EvidenceRemovalAction({
  event,
  targetLabel,
}: {
  event: TimelineEvent;
  targetLabel: string;
}) {
  const [pending, setPending] = useState(false);
  const dialog = useAppDialog();
  const inspector = useInspector();

  const requestRemoval = () => {
    void dialog
      .confirm({
        title: 'Remove this evidence from Timeline?',
        description:
          'Timeline will tombstone this captured Telegram or Slack message and all stored revisions. This does not delete the message from Telegram or Slack, and derived summaries may update.',
        confirmLabel: 'Remove evidence',
        cancelLabel: 'Keep evidence',
        destructive: true,
      })
      .then((confirmed) => {
        if (!confirmed) return;
        const formData = new FormData();
        formData.set('id', event.id);
        setPending(true);
        void notifyAction({
          id: `timeline:evidence:${event.id}`,
          loading: 'Removing evidence…',
          success: 'Evidence removed',
          error: 'Couldn’t remove evidence',
          run: () => removeConversationalEventAction({}, formData),
        }).then((result) => {
          setPending(false);
          if (result.error) return;
          inspector.hide();
          window.setTimeout(() => {
            const active = document.activeElement;
            if (
              !(active instanceof HTMLElement) ||
              active === document.body ||
              !active.isConnected
            ) {
              document.querySelector<HTMLElement>('[data-inspector-focus-fallback]')?.focus();
            }
          }, 0);
        });
      });
  };

  return (
    <>
      <ItemOverflowMenu targetLabel={targetLabel}>
        <DropdownMenuItem
          disabled={pending}
          className="text-destructive focus:text-destructive"
          onSelect={requestRemoval}
        >
          <Trash2 aria-hidden="true" />
          {pending ? 'Removing evidence…' : 'Remove evidence'}
        </DropdownMenuItem>
      </ItemOverflowMenu>
      {dialog.node}
    </>
  );
}

function CapturedFileEvidence({ file }: { file: TimelineCapturedFile }) {
  const version = file.currentVersion;
  const contentType = version?.contentType?.toLowerCase().split(';')[0]?.trim() ?? '';
  const canPreview = Boolean(
    version?.id &&
    (contentType.startsWith('image/') ||
      contentType.startsWith('audio/') ||
      contentType === 'application/pdf'),
  );
  const displayTitle = file.presentation.displayTitle;
  const storedName =
    file.presentation.isGeneratedName && displayTitle !== file.name
      ? truncateFilenameMiddle(file.name)
      : null;
  return (
    <div className="min-w-0 rounded-sm border border-border bg-surface-2 p-2">
      <div className="flex min-w-0 flex-wrap items-start gap-2">
        <IntentLink
          href={`/app/documents/${file.id}`}
          title={file.name}
          className="inline-flex min-h-7 max-w-full min-w-0 items-center rounded-sm border border-border bg-bg px-2 py-1 text-xs text-fg-muted transition-colors hover:text-signal"
        >
          <span className="min-w-0 truncate">Attachment · {displayTitle}</span>
        </IntentLink>
        {canPreview && version ? (
          <DocumentPreview
            target={{ documentId: file.id, versionId: version.id }}
            label="Preview"
            compact
            className="w-full sm:w-auto sm:min-w-72"
          />
        ) : null}
      </div>
      {storedName ? (
        <p className="mt-1 truncate font-mono text-[10px] uppercase tracking-[0.1em] text-fg-dim">
          Stored as <span title={file.name}>{storedName}</span>
        </p>
      ) : null}
    </div>
  );
}

function momentTranscriptionStatus(moment: TimelineMoment): string | null {
  for (const event of moment.rawEvents) {
    const status = transcriptionStatusMessage(event);
    if (status) return status;
  }
  return null;
}

/** Inspector body for one moment; callers own the inspector entry around it. */
export function MomentInspectorPanel({
  moment,
  audioUrlMap,
  currentUserId,
  isAdmin,
  members,
  capturedFilesByEventId,
  timezone,
}: MomentInspectorProps) {
  return (
    <div className="space-y-5">
      <InspectorBody
        moment={moment}
        audioUrlMap={audioUrlMap}
        currentUserId={currentUserId}
        isAdmin={isAdmin}
        members={members}
        capturedFilesByEventId={capturedFilesByEventId}
        timezone={timezone}
      />
      <InspectorTechnicalDetails moment={moment} timezone={timezone} />
    </div>
  );
}

interface MomentInspectorProps {
  moment: TimelineMoment;
  audioUrlMap?: Map<string, string>;
  currentUserId: string;
  isAdmin: boolean;
  members: { id: string; label: string }[];
  capturedFilesByEventId: Record<string, TimelineCapturedFile[]>;
  timezone: string;
}

function momentInspectorContent(props: MomentInspectorProps) {
  return {
    id: props.moment.id,
    kind: props.moment.sourceLabel,
    title: momentInspectorTitle(props.moment),
    render: () => <MomentInspectorPanel {...props} />,
  };
}

function compactTimelineMomentHref(moment: TimelineMoment): string {
  const params = new URLSearchParams({ moment: moment.id });
  // Grouped moments store rawEvents newest-first; the lead event matches the row title.
  const eventId = moment.rawEvents[0]?.id;
  if (eventId) params.set('event', eventId);
  return `/app/timeline?${params.toString()}#${moment.anchorId}`;
}

function timelineMomentTimeLabel(moment: TimelineMoment, region: RegionalFormat): string {
  const firstTime = moment.rawEvents.at(-1)?.occurredAt;
  const lastTime = moment.rawEvents[0]?.occurredAt;
  const formatTime = (value: string) => {
    const localDay = formatDisplayDateParts(
      value,
      { ...region, locale: 'sv-SE' },
      {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      },
    );
    return localDay === moment.dateKey
      ? formatDisplayTime(value, region)
      : formatDisplayDateParts(value, region, {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        });
  };
  const startTime = firstTime ? formatTime(firstTime) : '';
  const endTime = lastTime === firstTime ? startTime : lastTime ? formatTime(lastTime) : startTime;
  return startTime === endTime ? startTime : `${startTime}–${endTime}`;
}

// Memoized so inspector changes re-render only the rows whose `selected` flips.
const TimelineMomentRow = memo(function TimelineMomentRow({
  moment,
  selected,
  compact,
  pinned,
  onOpen,
}: {
  moment: TimelineMoment;
  selected: boolean;
  compact: boolean;
  pinned: boolean;
  onOpen: (moment: TimelineMoment) => void;
}) {
  const region = useRegionalFormat();
  const regionalTimeLabel = timelineMomentTimeLabel(moment, region);

  const {
    title,
    pulse,
    KindIcon,
    previewText,
    cue,
    subtitleParts,
    transcriptionStatus,
    meetingHref,
  } = timelineMomentPresentation(moment);
  const selectedChatBinder = selected ? <MomentChatContext moment={moment} title={title} /> : null;
  if (compact) {
    return (
      <li
        id={moment.anchorId}
        aria-current={selected ? 'true' : undefined}
        className={cn(
          'group relative -mx-3 scroll-mt-24 border-b border-border px-3 transition-colors hover:bg-surface',
          selected && 'bg-surface shadow-[inset_2px_0_0_var(--signal)]',
        )}
        data-moment-id={moment.id}
      >
        {selectedChatBinder}
        <ParamLink
          pendingRegion={false}
          href={compactTimelineMomentHref(moment)}
          className="grid min-h-9 min-w-0 grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 py-3 text-left sm:flex sm:gap-3 sm:py-1.5"
        >
          <span
            data-visual-dynamic="timeline-time"
            className="shrink-0 font-mono text-xs tabular-nums text-fg-dim sm:min-w-[4.75rem] sm:text-[11px]"
          >
            {regionalTimeLabel}
          </span>
          <span className="max-w-[8rem] shrink-0 truncate text-[11px] text-fg-muted">
            {moment.sourceLabel}
          </span>
          <span className="order-first col-span-2 min-w-0 pr-6 text-sm leading-5 text-fg underline decoration-fg-dim underline-offset-2 group-hover:text-signal group-hover:decoration-signal sm:order-none sm:flex-1 sm:truncate sm:pr-0">
            {title}
          </span>
        </ParamLink>
        <div className="absolute right-2 top-1.5 flex items-center">
          <PinOverflowMenu
            target={{ kind: 'timeline_moment', key: moment.id }}
            title={title}
            initialPinned={pinned}
            overflowClassName="opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
          />
        </div>
      </li>
    );
  }
  return (
    <div
      data-slot="collection-row"
      id={moment.anchorId}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'group relative -mx-3 scroll-mt-24 border-b border-border/80 px-3 transition-colors hover:bg-surface',
        pulse ? 'min-h-11' : 'min-h-12',
        selected && 'bg-surface shadow-[inset_2px_0_0_var(--signal)] timeline-row-selected',
      )}
      data-moment-id={moment.id}
      data-visual-weight={moment.visualWeight}
      data-event-class={moment.eventClass}
    >
      {selectedChatBinder}
      {moment.rawEvents.map((event) => (
        <span
          key={event.id}
          id={`ev-${event.id}`}
          aria-hidden="true"
          className="absolute -top-16 left-0 size-px scroll-mt-24 overflow-hidden target:h-full target:w-0.5 target:bg-signal"
        />
      ))}
      <div
        className={cn(
          'grid grid-cols-[3.5rem_minmax(0,1fr)] items-start gap-x-3 md:grid-cols-[4.5rem_1rem_minmax(0,1fr)]',
          pulse ? 'py-2.5' : 'py-3',
        )}
      >
        <time
          data-visual-dynamic="timeline-time"
          className="pt-0.5 font-mono text-[11px] tabular-nums leading-5 text-fg-dim"
        >
          {regionalTimeLabel}
        </time>
        <KindIcon
          aria-hidden="true"
          className="mt-0.5 hidden size-4 shrink-0 text-fg-dim md:block"
        />
        <div className="min-w-0 pr-8">
          <button
            type="button"
            aria-label={[title, previewText, regionalTimeLabel, cue].filter(Boolean).join(' · ')}
            onClick={() => {
              onOpen(moment);
            }}
            className="block w-full rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong"
          >
            <p
              className={cn(
                'break-words text-sm leading-5',
                pulse ? 'truncate text-fg-muted' : 'line-clamp-2 font-medium text-fg',
              )}
            >
              {title}
            </p>
            {subtitleParts.length > 0 ? (
              <p className="mt-0.5 truncate text-xs leading-4 text-fg-dim">
                {subtitleParts.map((part, index) => (
                  <Fragment key={part}>
                    {index > 0 ? ' · ' : null}
                    <span>{part}</span>
                  </Fragment>
                ))}
              </p>
            ) : null}
          </button>
          {transcriptionStatus ? (
            <span className="mt-1 inline-flex min-h-6 max-w-full min-w-0 items-center text-xs text-fg-muted">
              {transcriptionStatus}
            </span>
          ) : null}
          {meetingHref ? (
            <IntentLink
              href={meetingHref}
              className="mt-1 inline-flex text-xs text-fg-dim transition-colors hover:text-signal"
            >
              Open transcript
            </IntentLink>
          ) : null}
        </div>
      </div>
      <div className="absolute right-2 top-2.5 flex items-center">
        <PinOverflowMenu
          target={{ kind: 'timeline_moment', key: moment.id }}
          title={title}
          initialPinned={pinned}
          overflowClassName="opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
        />
      </div>
    </div>
  );
});

function MomentChatContext({ moment, title }: { moment: TimelineMoment; title: string }) {
  return (
    <ChatViewContextBinder
      viewKey={`timeline:${moment.id}`}
      kind={moment.rawEvents[0]?.id ? 'timeline-event' : 'timeline-moment'}
      href={compactTimelineMomentHref(moment)}
      label={chatViewLabel(title, 'Timeline moment')}
      {...(moment.rawEvents[0]?.id ? { timelineEventId: moment.rawEvents[0].id } : {})}
      timelineMomentId={moment.id}
    />
  );
}
function timelineMomentPresentation(moment: TimelineMoment) {
  const meetingHref = meetingDetailHrefForMoment(moment);
  const transcriptionStatus = momentTranscriptionStatus(moment);
  const KindIcon = MOMENT_KIND_ICON[moment.kind];
  const title = displayMomentTitle(moment);
  const cue = groupingCue(moment);
  const pulse = moment.visualWeight === 'pulse';
  const previewText = supportingText(moment, '');
  const contextParts = rowContextParts(moment);
  const subtitleParts = contextParts;
  return {
    title,
    pulse,
    KindIcon,
    previewText,
    cue,
    subtitleParts,
    transcriptionStatus,
    meetingHref,
  };
}

export function TimelineList({
  events,
  authorMap,
  audioUrlMap,
  currentUserId,
  isAdmin,
  members = EMPTY_MEMBERS,
  compact = false,
  maxMoments,
  serverMoments,
  pinnedMomentIds = EMPTY_PINNED_MOMENT_IDS,
  emptyLabel = 'No events yet',
  emptyAction,
  impactFilter = 'all',
  impactItemsByEventId,
  artifactClustersByEventId = EMPTY_ARTIFACT_CLUSTERS_BY_EVENT_ID,
  capturedFilesByEventId = EMPTY_CAPTURED_FILES_BY_EVENT_ID,
  focusEventId = null,
  focusMomentId = null,
  timezone,
  mode = 'moments',
  onEndReached,
}: Props) {
  const workspaceTimezone = useWorkspaceTimezone();
  const resolvedTimezone = timezone ?? workspaceTimezone;
  const inspector = useInspector();
  const autoOpenedFocusRef = useRef<string | null>(null);
  const hasServerMoments = serverMoments !== undefined;
  const localMoments = useMemo(
    () =>
      hasServerMoments
        ? EMPTY_MOMENTS
        : buildTimelineMoments(
            events,
            authorMap,
            impactItemsByEventId === undefined
              ? { artifactClustersByEventId, timezone: resolvedTimezone, groupingMode: mode }
              : {
                  impactItemsByEventId,
                  artifactClustersByEventId,
                  timezone: resolvedTimezone,
                  groupingMode: mode,
                },
          ),
    [
      hasServerMoments,
      events,
      authorMap,
      impactItemsByEventId,
      artifactClustersByEventId,
      resolvedTimezone,
      mode,
    ],
  );
  const { focusKey, focusedMoment, visibleMoments, dateGroups } = useMemo(
    () =>
      timelineVisibleMoments(
        serverMoments,
        localMoments,
        focusEventId,
        focusMomentId,
        impactFilter,
        maxMoments,
      ),
    [serverMoments, localMoments, focusEventId, focusMomentId, impactFilter, maxMoments],
  );
  const archiveRows = useMemo(() => timelineArchiveRows(dateGroups), [dateGroups]);
  const showInspector = inspector.show;
  const openMoment = useCallback(
    (moment: TimelineMoment) => {
      showInspector(
        momentInspectorContent({
          moment,
          audioUrlMap,
          currentUserId,
          isAdmin,
          members,
          capturedFilesByEventId,
          timezone: resolvedTimezone,
        }),
      );
    },
    [
      showInspector,
      audioUrlMap,
      currentUserId,
      isAdmin,
      members,
      capturedFilesByEventId,
      resolvedTimezone,
    ],
  );
  const inspectedMomentId = inspector.open ? (inspector.content?.id ?? null) : null;

  useEffect(() => {
    if (!focusKey || !focusedMoment) return;
    const openKey = `${focusKey}:${focusedMoment.id}`;
    if (autoOpenedFocusRef.current === openKey) return;
    autoOpenedFocusRef.current = openKey;
    inspector.show(
      momentInspectorContent({
        moment: focusedMoment,
        audioUrlMap,
        currentUserId,
        isAdmin,
        members,
        capturedFilesByEventId,
        timezone: resolvedTimezone,
      }),
    );
  }, [
    audioUrlMap,
    capturedFilesByEventId,
    currentUserId,
    focusKey,
    focusedMoment,
    inspector,
    isAdmin,
    members,
    resolvedTimezone,
  ]);

  if (visibleMoments.length === 0) {
    return <TimelineEmptyState emptyLabel={emptyLabel} emptyAction={emptyAction} />;
  }

  const { focusedHref, focusedLabel } = timelineFocusPresentation(
    focusEventId,
    events,
    focusedMoment,
    focusMomentId,
  );

  return (
    <div
      aria-label={
        compact ? 'Recent timeline moments' : mode === 'events' ? 'All events' : 'Timeline moments'
      }
      data-timeline-mode={mode}
    >
      {focusEventId || focusMomentId ? (
        <FocusedTimelineChatContext
          focusEventId={focusEventId}
          focusMomentId={focusMomentId}
          focusedHref={focusedHref}
          focusedLabel={focusedLabel}
        />
      ) : null}
      {compact || typeof maxMoments === 'number' ? (
        dateGroups.map(([dateKey, group]) => (
          <section key={dateKey} aria-labelledby={`timeline-date-${dateKey}`}>
            <h2
              id={`timeline-date-${dateKey}`}
              data-slot={compact ? undefined : 'collection-sticky-band'}
              className={cn(
                '-mx-3 px-3 text-fg-muted',
                compact
                  ? 'bg-bg py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-dim'
                  : 'sticky top-[var(--timeline-toolbar-height,2.75rem)] z-10 bg-surface py-2.5 text-xs font-medium',
              )}
            >
              {group[0] ? (
                <MomentDayLabel moment={group[0]} timezone={resolvedTimezone} />
              ) : (
                dateKey
              )}
            </h2>
            <ol>
              {group.map((moment) => (
                <TimelineMomentRow
                  key={moment.id}
                  moment={moment}
                  selected={moment.id === focusedMoment?.id || moment.id === inspectedMomentId}
                  compact={compact}
                  pinned={pinnedMomentIds.has(moment.id)}
                  onOpen={openMoment}
                />
              ))}
            </ol>
          </section>
        ))
      ) : (
        <VirtualList
          items={archiveRows}
          getItemKey={({ kind, moment }) => (kind === 'day' ? `day:${moment.dateKey}` : moment.id)}
          estimateSize={({ kind, moment }) =>
            kind === 'day' ? 36 : moment.visualWeight === 'pulse' ? 52 : 64
          }
          getScrollElement={getAppMainScrollElement}
          offsetWithinScrollElement
          onEndReached={onEndReached}
          stickyGroupHeader={STICKY_DATE_BAND}
          renderItem={({ kind, moment }) =>
            kind === 'day' ? (
              <h2
                data-slot="collection-group-header"
                className="-mx-3 bg-surface px-3 py-2.5 text-xs font-medium text-fg-muted"
              >
                <MomentDayLabel moment={moment} timezone={resolvedTimezone} />
              </h2>
            ) : (
              <TimelineMomentRow
                moment={moment}
                selected={moment.id === focusedMoment?.id || moment.id === inspectedMomentId}
                compact={compact}
                pinned={pinnedMomentIds.has(moment.id)}
                onOpen={openMoment}
              />
            )
          }
        />
      )}
    </div>
  );
}

function TimelineEmptyState({
  emptyLabel,
  emptyAction,
}: {
  emptyLabel: string;
  emptyAction: { href: string; label: string; body: string } | undefined;
}) {
  return (
    <EmptyState
      icon={History}
      title={emptyLabel}
      body={
        emptyAction?.body ??
        'Moments will appear here as the timeline collects work from capture and connected sources.'
      }
      href={emptyAction?.href}
      action={emptyAction?.label}
    />
  );
}
function timelineFocusPresentation(
  focusEventId: string | null,
  events: TimelineEvent[],
  focusedMoment: TimelineMoment | null,
  focusMomentId: string | null,
) {
  const focusedEvent =
    focusEventId === null ? null : (events.find((event) => event.id === focusEventId) ?? null);
  const focusedLabel = focusedMoment
    ? chatViewLabel(
        displayMomentTitle(focusedMoment),
        focusMomentId ? 'Timeline moment' : 'Timeline event',
      )
    : chatViewLabel(
        focusedEvent?.contentText?.split(/\r?\n/, 1)[0] ?? '',
        focusEventId ? 'Timeline event' : 'Timeline moment',
      );
  const focusedHref = (() => {
    const params = new URLSearchParams();
    if (focusEventId) params.set('event', focusEventId);
    if (focusMomentId) params.set('moment', focusMomentId);
    const query = params.toString();
    return query ? `/app/timeline?${query}` : '/app/timeline';
  })();
  return { focusedHref, focusedLabel };
}

function timelineVisibleMoments(
  serverMoments: TimelineMoment[] | undefined,
  localMoments: TimelineMoment[],
  focusEventId: string | null,
  focusMomentId: string | null,
  impactFilter: TimelineImpactFilter,
  maxMoments: number | undefined,
) {
  const moments = serverMoments ?? localMoments;
  const focusTarget =
    moments.find((moment) => moment.id === focusMomentId) ??
    moments.find((moment) => Boolean(focusMomentId && moment.legacyIds?.includes(focusMomentId))) ??
    moments.find((moment) => moment.rawEvents.some((event) => event.id === focusEventId));
  const focusedMoments = focusTarget ? [focusTarget] : [];
  const filteredMoments = mergeTimelineMoments(
    filterTimelineMomentsByImpact(moments, impactFilter),
    focusedMoments,
  );
  const visibleMoments =
    typeof maxMoments === 'number' ? filteredMoments.slice(0, maxMoments) : filteredMoments;
  const dateGroups = groupedByDate(visibleMoments);
  const focusKey = focusMomentId ?? focusEventId;
  const focusedMoment = visibleMoments.find((moment) => moment.id === focusTarget?.id) ?? null;
  return { focusKey, focusedMoment, visibleMoments, dateGroups };
}

function mergeTimelineMoments(
  primary: TimelineMoment[],
  additional: TimelineMoment[],
): TimelineMoment[] {
  if (additional.length === 0) return primary;
  const seen = new Set<string>();
  return [...primary, ...additional]
    .filter((moment) => {
      if (seen.has(moment.id)) return false;
      seen.add(moment.id);
      return true;
    })
    .sort(
      (a, b) =>
        eventDate(b.rawEvents[0]?.occurredAt ?? new Date(0)).getTime() -
        eventDate(a.rawEvents[0]?.occurredAt ?? new Date(0)).getTime(),
    );
}

function FocusedTimelineChatContext({
  focusEventId,
  focusMomentId,
  focusedHref,
  focusedLabel,
}: {
  focusEventId: string | null;
  focusMomentId: string | null;
  focusedHref: string;
  focusedLabel: string;
}) {
  return (
    <ChatViewContextBinder
      viewKey={`timeline:${focusMomentId ?? focusEventId ?? 'focus'}`}
      kind={focusEventId ? 'timeline-event' : 'timeline-moment'}
      href={focusedHref}
      label={focusedLabel}
      {...(focusEventId ? { timelineEventId: focusEventId } : {})}
      {...(focusMomentId ? { timelineMomentId: focusMomentId } : {})}
    />
  );
}
