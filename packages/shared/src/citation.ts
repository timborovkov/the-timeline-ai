/**
 * Citation parser for agent answers. Pure, framework-free so it can live
 * in `@timeline/shared` and be unit-tested without React/Next.js. The
 * `CitationText` component in `apps/web/src/components/chat/citation.tsx`
 * consumes `parseCitations` and renders each part.
 *
 * Supported citation forms (system prompt agent-v5-2026-05):
 *   - [ev:<uuid>]                                — raw timeline event
 *   - [ent:<uuid>]                               — workspace entity
 *   - [doc:<uuid>#v<n>:chunk:<uuid>]             — document chunk at a
 *                                                  specific immutable version
 *   - [note:<uuid>]                              — object note
 *   - [cal:<uuid>]                               — calendar event
 *   - [board:<uuid>]                             — board
 *   - [board-item:<uuid>]                        — board item
 *   - [task:<uuid>]                              — task/follow-up object
 *   - [fact:<uuid>]                              — extracted fact
 *   - [rel:<uuid>]                               — object relationship
 *   - [chg:<uuid>]                               — object change
 *   - [route:<route-id>]                         — static app/help route
 *
 * UUID shape is validated client-side as defense-in-depth: the system
 * prompt tells the agent never to fabricate ids, but we never trust LLM
 * output to be well-formed.
 */

const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ROUTE_ID_SOURCE = '[a-z][a-z0-9_/-]{0,80}';
/** A whole `[route:...]` id. */
export const ARTIFACT_ROUTE_ID_RE = new RegExp(`^${ROUTE_ID_SOURCE}$`);
const UUID_CITATION_KINDS_SOURCE = 'ev|ent|note|cal|board|board-item|task|fact|rel|chg';

const UUID_REF_RE = new RegExp(`\\[(${UUID_CITATION_KINDS_SOURCE}):(${UUID_SOURCE})\\]`, 'gi');
const DOC_RE = new RegExp(`\\[doc:(${UUID_SOURCE})#v(\\d+):chunk:(${UUID_SOURCE})\\]`, 'gi');
const ROUTE_RE = new RegExp(`\\[route:(${ROUTE_ID_SOURCE})\\]`, 'gi');
const CITATION_RE = new RegExp(
  `(?:\\[(?:${UUID_CITATION_KINDS_SOURCE}):${UUID_SOURCE}\\])|(?:\\[doc:${UUID_SOURCE}#v\\d+:chunk:${UUID_SOURCE}\\])|(?:\\[route:${ROUTE_ID_SOURCE}\\])`,
  'gi',
);

export type ArtifactKind =
  | 'timeline_event'
  | 'object'
  | 'object_note'
  | 'document_chunk'
  | 'calendar_event'
  | 'board'
  | 'board_item'
  | 'task'
  | 'fact'
  | 'relationship'
  | 'object_change'
  | 'route';

export type ArtifactRef =
  | { kind: 'timeline_event'; id: string }
  | { kind: 'object'; id: string }
  | { kind: 'object_note'; id: string }
  | { kind: 'document_chunk'; id: string; documentId: string; version: number; chunkId: string }
  | { kind: 'calendar_event'; id: string }
  | { kind: 'board'; id: string }
  | { kind: 'board_item'; id: string }
  | { kind: 'task'; id: string }
  | { kind: 'fact'; id: string }
  | { kind: 'relationship'; id: string }
  | { kind: 'object_change'; id: string }
  | { kind: 'route'; id: string };

export interface ArtifactPreviewSection {
  title: string;
  body?: string | null;
  items?: { label: string; value: string }[];
}

export interface ArtifactPreviewAction {
  href: string;
  label: string;
  primary?: boolean;
  external?: boolean;
}

export interface ArtifactPreviewOriginal {
  label: string;
  text?: string | null;
  html?: string | null;
  json?: unknown;
}

export interface ArtifactCitationCard {
  sourceKey: string;
  sourceLabel: string;
  logoSrc: string | null;
  author: string | null;
  dateLabel: string | null;
  quote: string | null;
}

export interface ArtifactPreview {
  ref: ArtifactRef;
  title: string;
  subtitle?: string | null;
  body?: string | null;
  badges?: string[];
  sections?: ArtifactPreviewSection[];
  href?: string | null;
  actions?: ArtifactPreviewAction[];
  original?: ArtifactPreviewOriginal | null;
  media?: { kind: 'audio'; url: string; label?: string | null } | null;
  card?: ArtifactCitationCard | null;
}

export type CitationPart =
  | { type: 'text'; value: string }
  | { type: 'ev'; value: string }
  | { type: 'ent'; value: string }
  | { type: 'note'; value: string }
  | { type: 'doc'; documentId: string; version: string; chunkId: string }
  | { type: 'cal'; value: string }
  | { type: 'board'; value: string }
  | { type: 'board-item'; value: string }
  | { type: 'task'; value: string }
  | { type: 'fact'; value: string }
  | { type: 'rel'; value: string }
  | { type: 'chg'; value: string }
  | { type: 'route'; value: string };

export function citationPartToArtifactRef(
  part: Exclude<CitationPart, { type: 'text' }>,
): ArtifactRef {
  switch (part.type) {
    case 'ev':
      return { kind: 'timeline_event', id: part.value };
    case 'ent':
      return { kind: 'object', id: part.value };
    case 'note':
      return { kind: 'object_note', id: part.value };
    case 'doc':
      return {
        kind: 'document_chunk',
        id: part.chunkId,
        documentId: part.documentId,
        version: Number(part.version),
        chunkId: part.chunkId,
      };
    case 'cal':
      return { kind: 'calendar_event', id: part.value };
    case 'board':
      return { kind: 'board', id: part.value };
    case 'board-item':
      return { kind: 'board_item', id: part.value };
    case 'task':
      return { kind: 'task', id: part.value };
    case 'fact':
      return { kind: 'fact', id: part.value };
    case 'rel':
      return { kind: 'relationship', id: part.value };
    case 'chg':
      return { kind: 'object_change', id: part.value };
    case 'route':
      return { kind: 'route', id: part.value };
  }
}

export function artifactRefLabel(ref: ArtifactRef): string {
  switch (ref.kind) {
    case 'timeline_event':
      return `[ev:${ref.id.slice(0, 8)}]`;
    case 'object':
      return `[ent:${ref.id.slice(0, 8)}]`;
    case 'object_note':
      return `[note:${ref.id.slice(0, 8)}]`;
    case 'document_chunk':
      return `[doc:${ref.documentId.slice(0, 8)}#v${String(ref.version)}]`;
    case 'calendar_event':
      return `[cal:${ref.id.slice(0, 8)}]`;
    case 'board':
      return `[board:${ref.id.slice(0, 8)}]`;
    case 'board_item':
      return `[board-item:${ref.id.slice(0, 8)}]`;
    case 'task':
      return `[task:${ref.id.slice(0, 8)}]`;
    case 'fact':
      return `[fact:${ref.id.slice(0, 8)}]`;
    case 'relationship':
      return `[rel:${ref.id.slice(0, 8)}]`;
    case 'object_change':
      return `[chg:${ref.id.slice(0, 8)}]`;
    case 'route':
      return `[route:${ref.id}]`;
  }
}

export function timelineEventFocusHref(eventId: string): string {
  return `/app/timeline?event=${eventId}#ev-${eventId}`;
}

export function meetingDetailHref(meetingId: string): string {
  return `/app/meetings/${meetingId}`;
}

export function artifactPreviewActionLabel(kind: ArtifactKind): string {
  switch (kind) {
    case 'timeline_event':
    case 'fact':
      return 'Open on Timeline';
    case 'document_chunk':
      return 'Open in Documents';
    case 'calendar_event':
      return 'Open calendar';
    case 'object':
    case 'object_note':
    case 'relationship':
    case 'object_change':
      return 'Open object';
    case 'task':
      return 'Open task';
    case 'board':
      return 'Open board';
    case 'board_item':
      return 'Open board item';
    case 'route':
      return 'Open page';
  }
}

export function attachArtifactPreviewActions(
  preview: Omit<ArtifactPreview, 'href' | 'actions'>,
  actions: ArtifactPreviewAction[],
): ArtifactPreview {
  const list = actions.filter((action) => action.href.length > 0);
  const hasExplicitPrimary = list.some((action) => action.primary === true);
  const normalized = list.map((action, index) => ({
    ...action,
    primary: hasExplicitPrimary ? action.primary === true : index === 0,
  }));
  return {
    ...preview,
    href: normalized.find((action) => action.primary)?.href ?? normalized[0]?.href ?? null,
    actions: normalized,
  };
}

export function resolveArtifactPreviewActions(
  preview: Pick<ArtifactPreview, 'ref' | 'href' | 'actions'>,
): ArtifactPreviewAction[] {
  if (preview.actions && preview.actions.length > 0) return preview.actions;
  if (!preview.href) return [];
  return [
    {
      href: preview.href,
      label: artifactPreviewActionLabel(preview.ref.kind),
      primary: true,
    },
  ];
}

export function artifactRefCitation(ref: ArtifactRef): string {
  switch (ref.kind) {
    case 'timeline_event':
      return `[ev:${ref.id}]`;
    case 'object':
      return `[ent:${ref.id}]`;
    case 'object_note':
      return `[note:${ref.id}]`;
    case 'document_chunk':
      return `[doc:${ref.documentId}#v${String(ref.version)}:chunk:${ref.chunkId}]`;
    case 'calendar_event':
      return `[cal:${ref.id}]`;
    case 'board':
      return `[board:${ref.id}]`;
    case 'board_item':
      return `[board-item:${ref.id}]`;
    case 'task':
      return `[task:${ref.id}]`;
    case 'fact':
      return `[fact:${ref.id}]`;
    case 'relationship':
      return `[rel:${ref.id}]`;
    case 'object_change':
      return `[chg:${ref.id}]`;
    case 'route':
      return `[route:${ref.id}]`;
  }
}

const SUPERSCRIPT_DIGITS = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'] as const;

export function citationQuote(text: string | null | undefined, max = 140): string | null {
  const line = text?.replace(/\s+/g, ' ').trim();
  if (!line) return null;
  if (line.length <= max) return line;
  const clipped = line.slice(0, max - 1);
  const lastSpace = clipped.lastIndexOf(' ');
  const base = (lastSpace > max / 2 ? clipped.slice(0, lastSpace) : clipped).trimEnd();
  return `${base}…`;
}

export function citationSuperscript(n: number): string {
  if (!Number.isInteger(n) || n < 1) return '';
  return String(n)
    .split('')
    .map((digit) => SUPERSCRIPT_DIGITS[Number(digit)] ?? digit)
    .join('');
}

export function numberArtifactRefs(refs: Iterable<ArtifactRef>): Map<string, number> {
  const numbers = new Map<string, number>();
  let next = 1;
  for (const ref of refs) {
    const key = artifactRefCitation(ref);
    if (!numbers.has(key)) {
      numbers.set(key, next);
      next += 1;
    }
  }
  return numbers;
}

export function numberCitations(text: string): Map<string, number> {
  return numberArtifactRefs(
    parseCitations(text).flatMap((part) =>
      part.type === 'text' ? [] : [citationPartToArtifactRef(part)],
    ),
  );
}

export function parseCitations(text: string): CitationPart[] {
  const parts: CitationPart[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(CITATION_RE)) {
    const start = match.index;
    if (start > lastIndex) {
      parts.push({ type: 'text', value: text.slice(lastIndex, start) });
    }
    const raw = match[0];
    // Try doc first (longest, most specific). Reset lastIndex on each
    // exec since the inner regexes carry /g state.
    DOC_RE.lastIndex = 0;
    const docMatch = DOC_RE.exec(raw);
    DOC_RE.lastIndex = 0;
    if (docMatch?.[1] && docMatch[3]) {
      parts.push({
        type: 'doc',
        documentId: docMatch[1],
        version: docMatch[2] ?? '1',
        chunkId: docMatch[3],
      });
    } else {
      UUID_REF_RE.lastIndex = 0;
      const refMatch = UUID_REF_RE.exec(raw);
      UUID_REF_RE.lastIndex = 0;
      if (refMatch?.[1] && refMatch[2]) {
        const kind = refMatch[1].toLowerCase() as Exclude<
          CitationPart['type'],
          'text' | 'doc' | 'route'
        >;
        parts.push({ type: kind, value: refMatch[2] });
      } else {
        ROUTE_RE.lastIndex = 0;
        const routeMatch = ROUTE_RE.exec(raw);
        ROUTE_RE.lastIndex = 0;
        if (routeMatch?.[1]) {
          parts.push({ type: 'route', value: routeMatch[1] });
        }
      }
    }
    lastIndex = start + raw.length;
  }
  if (lastIndex < text.length) {
    parts.push({ type: 'text', value: text.slice(lastIndex) });
  }
  return parts;
}
