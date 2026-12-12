import type { notificationKind } from '@timeline/db';

const NOTIFICATION_KIND_LABELS: Readonly<Record<string, string>> = {
  object_changed: 'Object updated',
  task_due: 'Task due',
  board_item_due: 'Board item due',
  task_overdue: 'Task overdue',
  follow_up_overdue: 'Follow-up overdue',
  mention: 'Mention',
  agent_suggestion: 'Suggestion ready',
  calendar_reminder: 'Calendar reminder',
  connection_attention: 'Connection needs attention',
} satisfies Record<(typeof notificationKind.enumValues)[number], string>;

export function notificationKindLabel(kind: string): string {
  return NOTIFICATION_KIND_LABELS[kind] ?? kind.replaceAll('_', ' ');
}
