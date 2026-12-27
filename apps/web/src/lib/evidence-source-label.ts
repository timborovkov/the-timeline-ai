import {
  EVENT_SOURCE_LABELS,
  NATIVE_PROVIDER_LABELS,
} from '@timeline/shared/integrations/provider-labels';
import { type AgentIdentity, agentAttribution } from '@timeline/shared/timeline/agent-capture';

export interface EvidenceSourceContext {
  source?: string | null;
  senderName?: string | null;
  senderHandle?: string | null;
  senderTimelineName?: string | null;
  conversationName?: string | null;
  agent?: AgentIdentity | null;
}

function humanizeToken(value: string): string {
  return value.replace(/[_-]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase());
}

// Lowercase where the label reads mid-sentence ("Evidence from … on web capture").
const LABELS: Record<string, string> = {
  calendar: EVENT_SOURCE_LABELS.calendar,
  email: EVENT_SOURCE_LABELS.email,
  slack: EVENT_SOURCE_LABELS.slack,
  telegram: EVENT_SOURCE_LABELS.telegram,
  github: NATIVE_PROVIDER_LABELS.github,
  hubspot: NATIVE_PROVIDER_LABELS.hubspot,
  meeting: 'meeting transcript',
  web: 'web capture',
};

export function evidenceSourceLabel(source: string | null | undefined): string {
  if (!source) return 'captured work';
  return LABELS[source.toLowerCase()] ?? humanizeToken(source);
}

export function evidenceSourceContextLabel(evidence: EvidenceSourceContext): string {
  if (evidence.agent) {
    const agent = agentAttribution(evidence.agent);
    return evidence.senderTimelineName ? `${agent} for ${evidence.senderTimelineName}` : agent;
  }
  const source = evidenceSourceLabel(evidence.source);
  const sourceSenderParts = [evidence.senderName, evidence.senderHandle].filter(
    (part, index, parts): part is string => Boolean(part) && parts.indexOf(part) === index,
  );
  const sender =
    evidence.senderTimelineName &&
    evidence.senderTimelineName !== evidence.senderName &&
    sourceSenderParts.length > 0
      ? `${evidence.senderTimelineName} (${sourceSenderParts.join(', ')})`
      : sourceSenderParts.length > 1
        ? `${sourceSenderParts[0]} (${sourceSenderParts.slice(1).join(', ')})`
        : (evidence.senderTimelineName ?? sourceSenderParts[0] ?? null);
  if (sender && evidence.conversationName) {
    return `${sender} in ${evidence.conversationName} on ${source}`;
  }
  if (sender) return `${sender} on ${source}`;
  if (evidence.conversationName) return `${evidence.conversationName} on ${source}`;
  return source;
}
