import { taskCategoryLabel, taskCategorySchema } from '@timeline/shared/task-categories/types';
import { dateOnlyDueDateKey } from '@timeline/shared/time';

import {
  displayText,
  formatDisplayDate,
  formatDisplayDateTime,
  parseDisplayDate,
} from '@/lib/display-dates';
import { formatDisplayNumber, type RegionalFormat } from '@/lib/regional-format';

export function formatTaskCategoryChangeValue(field: string, value: unknown): string | null {
  if (field !== 'taskCategory') return null;
  const category =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>).category
      : value;
  if (category === null || category === undefined || category === '') return 'Uncategorized';
  const parsed = taskCategorySchema.safeParse(category);
  return parsed.success ? taskCategoryLabel(parsed.data) : null;
}

export function changeFieldLabel(field: string): string {
  const labels: Record<string, string> = {
    __create__: 'Created',
    __archive__: 'Archived',
    __merge__: 'Merge',
    __merged_from__: 'Merged from',
    canonicalName: 'Name',
    aliases: 'Aliases',
    dueAt: 'Due date',
    plannedDate: 'Planned date',
    taskCategory: 'Category',
    ownerUserId: 'Owner',
    assigneeUserId: 'Assignee',
  };
  return labels[field] ?? field.replace(/([a-z])([A-Z])/g, '$1 $2');
}

export function formatChangeValue(value: unknown, field: string, region: RegionalFormat): string {
  const category = formatTaskCategoryChangeValue(field, value);
  if (category !== null) return category;
  if (value === null || value === undefined) return '∅';
  if (field === 'dueAt' && (typeof value === 'string' || value instanceof Date)) {
    const source = typeof value === 'string' ? value : parseDisplayDate(value)?.toISOString();
    const day = source && dateOnlyDueDateKey(source);
    return day ? formatDisplayDate(day, region) : formatDisplayDateTime(value, region);
  }
  if (typeof value === 'string') {
    return field === 'plannedDate' ? formatDisplayDate(value, region) : displayText(value, region);
  }
  if (Array.isArray(value))
    return value.map((item) => formatChangeValue(item, field, region)).join(', ');
  if (value instanceof Date) return formatDisplayDateTime(value, region);
  if (typeof value === 'object') return summarizeObjectValue(value as Record<string, unknown>);
  if (typeof value === 'number')
    return formatDisplayNumber(value, region.locale, { maximumSignificantDigits: 21 });
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return 'updated';
}

function summarizeObjectValue(value: Record<string, unknown>): string {
  const name = typeof value.canonicalName === 'string' ? value.canonicalName : null;
  const type = typeof value.type === 'string' ? value.type : null;
  if (name && type) return `${displayText(name)} (${displayText(type)})`;
  if (name) return displayText(name);
  const aliases = normalizeAliases(value.aliases);
  const mergedIds = Array.isArray(value.merged_entity_ids) ? value.merged_entity_ids.length : 0;
  const parts = [
    aliases.length > 0 ? `aliases: ${aliases.map((alias) => displayText(alias)).join(', ')}` : '',
    mergedIds > 0 ? `${mergedIds} merged object${mergedIds === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  return parts.join(' · ') || 'updated details';
}

export function normalizeAliases(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => (typeof item === 'string' && item.trim() ? [item.trim()] : []));
  }
  if (typeof value === 'string') return parseAliases(value, '');
  return [];
}

export function parseAliases(value: string, canonicalName: string): string[] {
  const seen = new Set<string>();
  const canonical = canonicalName.trim().toLocaleLowerCase();
  return value
    .split(/[,\n]/)
    .map((alias) => alias.trim())
    .filter((alias) => {
      if (!alias || alias.toLocaleLowerCase() === canonical) return false;
      const key = alias.toLocaleLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
