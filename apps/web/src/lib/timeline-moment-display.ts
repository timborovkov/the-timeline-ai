import {
  Activity,
  Bot,
  CalendarDays,
  FileText,
  GitPullRequest,
  Mail,
  MessageSquareText,
  Mic,
  NotebookText,
  Radio,
  Webhook,
  type LucideIcon,
} from 'lucide-react';

import { authoredCaptureFromEvent } from '@/lib/source-original';
import type { TimelineMoment } from '@/lib/timeline-moments';

export const MOMENT_KIND_ICON: Record<TimelineMoment['kind'], LucideIcon> = {
  conversation: MessageSquareText,
  meeting: Mic,
  email_thread: Mail,
  calendar: CalendarDays,
  document: FileText,
  code_review: GitPullRequest,
  ci_deploy: Activity,
  incident: Radio,
  integration_activity: Activity,
  agent_note: Bot,
  webhook: Webhook,
  system: Activity,
  note: NotebookText,
};

export function metaObject(meta: unknown): Record<string, unknown> {
  return typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>) : {};
}

export function stringMeta(meta: Record<string, unknown>, key: string): string | null {
  const value = meta[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export function displayMomentTitle(moment: TimelineMoment): string {
  const audioNote = moment.rawEvents
    .map((event) => stringMeta(metaObject(event.sourceMetadata), 'audio_note_text'))
    .find(Boolean);
  return audioNote ?? moment.title;
}

export function momentInspectorTitle(moment: TimelineMoment): string {
  const event = moment.rawEvents.length === 1 ? moment.rawEvents[0] : undefined;
  return (event ? authoredCaptureFromEvent(event)?.title : null) ?? displayMomentTitle(moment);
}
