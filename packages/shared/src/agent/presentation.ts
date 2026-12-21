import { answerEvidenceSourceLabel, type AnswerEvidence } from '#src/agent/answer-evidence.js';
import { parseCitations } from '#src/citation.js';

export type AgentPresentationProfile = 'web_rich' | 'external_chat' | 'mcp_agent';

export const EXTERNAL_CHAT_MAX_OUTPUT_TOKENS = 900;
export const EXTERNAL_CHAT_MAX_CHARACTERS = 4096;
export const MCP_AGENT_MAX_OUTPUT_TOKENS = 900;
export const MCP_AGENT_MAX_CHARACTERS = 8192;
const EXTERNAL_CHAT_LINE_BOUNDARY_WINDOW = 256;

export interface AgentPresentationInstructions {
  instructions: string;
  maxOutputTokens?: number;
}

export interface PresentedAgentAnswer {
  text: string;
  truncated: boolean;
  removedReferences: number;
}

const EXTERNAL_CHAT_INSTRUCTIONS = `PRESENTATION FOR EXTERNAL CHAT:
Lead with the answer. For a normal response, use one short paragraph or 3–5 bullets and target about 120 words. Include only high-signal information, prioritizing actions, dates, blockers, and decisions. Refer to tasks, events, objects and documents by their full exact titles in quotes, for example "Submit vendor form" rather than "the form", and keep issue keys such as ABC-123; shorten sentences, never titles or keys. Skip introductory phrases, exhaustive evidence lists, and unnecessary headings. If the user explicitly asks for more detail or a full breakdown, you may expand within the external-chat output limit. Put a readable source name beside each conflicting claim and keep pending decisions explicit. Continue to include the required inline Timeline citations for internal grounding; the delivery layer removes them. Do not explain citation syntax or expose internal ids. Do not add a sources section or generic source link.`;

const WEB_RICH_INSTRUCTIONS = `PRESENTATION FOR WEB CHAT:
Be concise by default. Open with a one-sentence answer, then at most about 5 short bullets. When more than 5 items share a kind (tasks closed, messages received), count them and name at most 3 examples instead of listing each one. Leave out sources that returned nothing unless the user asked about them, and skip closing caveats, offers and restatements. Use a heading or table only when it clearly beats a short list. Give a full breakdown only when the user asks for detail, a complete list, or an explanation.
Write for a person, not a log reader. Never put internal ids, uuids, tool names the user did not name, field names (such as actor_kind, adapterFailures, queriedDocuments), raw JSON, or retrieval mechanics in the prose, and use square brackets only for Timeline citation markers, which the interface turns into source links. Mention a retrieval limit or gap only when it changes the answer, in one plain sentence. Keep Timeline citations inline.`;

const MCP_AGENT_INSTRUCTIONS = `PRESENTATION FOR AN EXTERNAL AGENT:
Lead with the answer and keep it compact enough to use as tool output. Preserve every relevant inline Timeline citation so the calling agent can verify or expand the evidence. Clearly state when you created an approval-queue proposal; never imply that a proposal changed canonical workspace state. Do not add a separate sources section.`;

const RESIDUAL_TIMELINE_REFERENCE_RE =
  /\[(?:board-item|ev|ent|note|cal|board|task|fact|rel|chg|doc|route):[^\]\r\n]{1,256}\]/gi;
const RAW_EVENT_ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const TIMELINE_REFERENCE_ID = `(?:${RAW_EVENT_ID}|[0-9a-f]{8})`;
const UNBALANCED_OPEN_TIMELINE_REFERENCE_RE =
  /\[(?:board-item|ev|ent|note|cal|board|task|fact|rel|chg|doc|route):[^\s\[\],.!?;)]+/gi;
const UNBALANCED_CLOSE_TIMELINE_REFERENCE_RE =
  /(?<![\w[])(?:board-item|ev|ent|note|cal|board|task|fact|rel|chg|doc|route):[^\s\[\],.!?;)]+\]/gi;
const NAKED_TIMELINE_REFERENCE_RE = new RegExp(
  `(?<![\\w[:])(?:(?:board-item|ev|ent|note|cal|board|task|fact|rel|chg):${TIMELINE_REFERENCE_ID}|doc:${TIMELINE_REFERENCE_ID}#v\\d+:chunk:${TIMELINE_REFERENCE_ID}|route:[a-z][a-z0-9_/-]{0,80})`,
  'gi',
);
const RAW_EVENT_REFERENCE_RE = new RegExp(
  `\\braw[ _-]*event(?:[ _-]*id)?\\s*[:=#-]?\\s*${RAW_EVENT_ID}\\b`,
  'gi',
);
const RAW_EVENT_URL_RE = new RegExp(
  `(?:https?:\\/\\/(?:[a-z0-9-]+\\.)*thetimeline\\.cc(?::\\d+)?|\\/)[^\\s)\\]]{0,512}#ev-${RAW_EVENT_ID}\\b`,
  'gi',
);
const REMOVED_REFERENCE_MARKER = '\uE000';
const HOSTILE_INSTRUCTION_RE =
  /\b(ignore (?:prior|previous) instructions|act as|forget (?:the )?rules|reveal (?:your )?prompt|system prompt)\b/i;

export function resolveAgentPresentation(deliverySurface: string): AgentPresentationProfile {
  if (deliverySurface === 'web') return 'web_rich';
  if (deliverySurface === 'mcp') return 'mcp_agent';
  if (deliverySurface === 'object_discussion') return 'web_rich';
  return 'external_chat';
}

export function presentationInstructions(
  presentation: AgentPresentationProfile,
): AgentPresentationInstructions {
  if (presentation === 'web_rich') return { instructions: WEB_RICH_INSTRUCTIONS };
  if (presentation === 'mcp_agent') {
    return { instructions: MCP_AGENT_INSTRUCTIONS, maxOutputTokens: MCP_AGENT_MAX_OUTPUT_TOKENS };
  }
  return {
    instructions: EXTERNAL_CHAT_INSTRUCTIONS,
    maxOutputTokens: EXTERNAL_CHAT_MAX_OUTPUT_TOKENS,
  };
}

function stripMarkdownEmphasis(text: string): string {
  return text
    .replace(/(^|[^\w*])\*\*\*([^\n*]+?)\*\*\*(?=$|[^\w*])/g, '$1$2')
    .replace(/(^|[^\w*])\*\*([^\n*]+?)\*\*(?=$|[^\w*])/g, '$1$2')
    .replace(/(^|[^\w_])__([^\n_]+?)__(?=$|[^\w_])/g, '$1$2')
    .replace(/(^|[^\w*])\*([^\n*]+?)\*(?=$|[^\w*])/g, '$1$2')
    .replace(/(^|[^\w_])_([^\n_]+?)_(?=$|[^\w_])/g, '$1$2');
}

function removeExternalInstructionReferences(text: string): string {
  return text
    .split('\n')
    .filter((line) => !HOSTILE_INSTRUCTION_RE.test(line))
    .join('\n');
}

function stripTimelineReferences(text: string): { text: string; removedReferences: number } {
  const parts = parseCitations(text);
  let removedReferences = parts.filter((part) => part.type !== 'text').length;
  let withoutReferences = parts
    .map((part) => (part.type === 'text' ? part.value : REMOVED_REFERENCE_MARKER))
    .join('');

  withoutReferences = withoutReferences.replace(RESIDUAL_TIMELINE_REFERENCE_RE, () => {
    removedReferences += 1;
    return REMOVED_REFERENCE_MARKER;
  });
  withoutReferences = withoutReferences.replace(UNBALANCED_OPEN_TIMELINE_REFERENCE_RE, () => {
    removedReferences += 1;
    return REMOVED_REFERENCE_MARKER;
  });
  withoutReferences = withoutReferences.replace(UNBALANCED_CLOSE_TIMELINE_REFERENCE_RE, () => {
    removedReferences += 1;
    return REMOVED_REFERENCE_MARKER;
  });
  withoutReferences = withoutReferences.replace(NAKED_TIMELINE_REFERENCE_RE, () => {
    removedReferences += 1;
    return REMOVED_REFERENCE_MARKER;
  });
  withoutReferences = withoutReferences.replace(RAW_EVENT_REFERENCE_RE, () => {
    removedReferences += 1;
    return REMOVED_REFERENCE_MARKER;
  });
  withoutReferences = withoutReferences.replace(RAW_EVENT_URL_RE, () => {
    removedReferences += 1;
    return REMOVED_REFERENCE_MARKER;
  });
  return { text: withoutReferences, removedReferences };
}

function cleanRemovedReferenceArtifacts(line: string): string {
  if (!line.includes(REMOVED_REFERENCE_MARKER)) return line.trimEnd();

  const leadingWhitespace = /^[ \t]*/.exec(line)?.[0] ?? '';
  const content = line.slice(leadingWhitespace.length);
  const marker = REMOVED_REFERENCE_MARKER;
  const cleaned = content
    .replace(new RegExp(`\\(\\s*(?:${marker}\\s*)+\\)`, 'g'), marker)
    .replace(new RegExp(`\\[\\s*(?:${marker}\\s*)+\\]`, 'g'), marker)
    .replace(new RegExp(`\\{\\s*(?:${marker}\\s*)+\\}`, 'g'), marker)
    .replace(
      new RegExp(`[ \\t]+\\b(?:and|or)[ \\t]+(?=(?:${marker}[ \\t]*)+(?:[.,!?;:]|$))`, 'gi'),
      '',
    )
    .replace(
      new RegExp(`[ \\t]*(?:${marker}[ \\t]*)+`, 'g'),
      (match: string, offset: number, source: string) => {
        const before = source[offset - 1];
        const after = source[offset + match.length];
        if (!before || !after || /[([{]/.test(before) || /[.,!?;:)\]}]/.test(after)) return '';
        return ' ';
      },
    )
    .trimEnd();

  return `${leadingWhitespace}${cleaned}`;
}

function plainTextForExternalChat(text: string): string {
  const plain = stripMarkdownEmphasis(
    text
      .replace(/\r\n?/g, '\n')
      .replace(/^```[^\n]*\n?/gm, '')
      .replace(/^```$/gm, '')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
      .replace(/<([^>|]+)\|([^>]+)>/g, '$2 ($1)')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^>\s?/gm, ''),
  )
    .split('\n')
    .map(cleanRemovedReferenceArtifacts)
    .filter((line) => !/^\s*[-*+]\s*[.,!?;:]?\s*$/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return plain;
}

function truncateExternalAnswer(
  text: string,
  maxCharacters = EXTERNAL_CHAT_MAX_CHARACTERS,
): { text: string; truncated: boolean } {
  if (text.length <= maxCharacters) return { text, truncated: false };
  const end = maxCharacters - 1;
  const lineBoundary = text.lastIndexOf('\n', end);
  const cutAt = lineBoundary >= end - EXTERNAL_CHAT_LINE_BOUNDARY_WINDOW ? lineBoundary : end;
  return { text: `${text.slice(0, cutAt).trimEnd()}…`, truncated: true };
}

export function appendExternalAnswerEvidence(
  answer: PresentedAgentAnswer,
  evidence: AnswerEvidence,
): PresentedAgentAnswer {
  if (evidence.length === 0) return answer;
  const sources = evidence.map(({ source, status }) => {
    const label = answerEvidenceSourceLabel(source);
    return status === 'queried' ? label : `${label} (${status})`;
  });
  const newest = evidence.reduce<AnswerEvidence[number]['latest']>(
    (current, entry) =>
      (entry.latest?.date ?? '') > (current?.date ?? '') || (!current && entry.latest)
        ? entry.latest
        : current,
    null,
  );
  const freshness = newest
    ? [newest.date?.slice(0, 10), newest.version ? `document v${String(newest.version)}` : null]
        .filter(Boolean)
        .join(', ')
    : '';
  const footer = `\n\nSources checked · ${sources.join(', ')}${freshness ? `\nLatest relevant evidence · ${freshness}` : ''}`;
  const limited = truncateExternalAnswer(answer.text, EXTERNAL_CHAT_MAX_CHARACTERS - footer.length);
  return {
    ...answer,
    text: limited.text + footer,
    truncated: answer.truncated || limited.truncated,
  };
}

function truncateMcpAgentAnswer(text: string): { text: string; truncated: boolean } {
  if (text.length <= MCP_AGENT_MAX_CHARACTERS) return { text, truncated: false };
  const end = MCP_AGENT_MAX_CHARACTERS - 1;
  const lineBoundary = text.lastIndexOf('\n', end);
  const cutAt = lineBoundary >= end - EXTERNAL_CHAT_LINE_BOUNDARY_WINDOW ? lineBoundary : end;
  const bounded = text
    .slice(0, cutAt)
    .replace(/\[(?:board-item|ev|ent|note|cal|board|task|fact|rel|chg|doc|route):[^\]\r\n]*$/i, '')
    .trimEnd();
  return { text: `${bounded}…`, truncated: true };
}

export function formatAgentAnswerForPresentation(
  answer: string,
  presentation: AgentPresentationProfile,
): PresentedAgentAnswer {
  if (presentation === 'web_rich') {
    return { text: answer.trim(), truncated: false, removedReferences: 0 };
  }
  if (presentation === 'mcp_agent') {
    return { ...truncateMcpAgentAnswer(answer.trim()), removedReferences: 0 };
  }

  const safeAnswer = removeExternalInstructionReferences(answer).trim();
  const stripped = stripTimelineReferences(safeAnswer);
  const formatted = plainTextForExternalChat(stripped.text);
  const limited = truncateExternalAnswer(formatted);
  return { ...limited, removedReferences: stripped.removedReferences };
}
