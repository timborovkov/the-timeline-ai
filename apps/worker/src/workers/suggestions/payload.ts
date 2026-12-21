import { objects, suggestions } from '@timeline/shared';
import * as taskCategories from '@timeline/shared/task-categories';
import type { z } from 'zod';

import type {
  CleanupObjectRow,
  EntityType,
  SuggestionWorkerIO,
} from '#src/workers/suggestions/common.js';
import type {
  SuggestionBundleOutput,
  SuggestionItemOutput,
  suggestionItemSchema,
} from '#src/workers/suggestions/schemas.js';

export function localRefSlug(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[^a-z0-9]+$/, '')
    .slice(0, 80)
    .replace(/[^a-z0-9]+$/, '');
  return normalized.length > 0 ? normalized : null;
}

export function normalizeSuggestionItemPayload(
  item: z.infer<typeof suggestionItemSchema>,
  objectType?: EntityType | null,
): Record<string, unknown> {
  const payload = suggestions.normalizeProposalPayload({
    operation: item.operation,
    targetKind: item.targetKind,
    title: item.title,
    proposedPayload: item.proposedPayload,
  });
  if (item.targetKind === 'object_note') return payload;
  const lifecycleType = lifecycleStatusTypeForPayload(item, payload, objectType);
  if (lifecycleType && typeof payload.status === 'string') {
    payload.status = normalizeLifecycleStatus(payload.status, lifecycleType);
  }
  if (
    item.operation === 'create' &&
    (item.targetKind === 'object' || item.targetKind === 'task') &&
    typeof payload.localRef === 'string'
  ) {
    const localRef = localRefSlug(payload.localRef);
    if (localRef) payload.localRef = localRef;
    else delete payload.localRef;
  }
  if (item.targetKind === 'object_relationship') {
    if (typeof payload.fromRef === 'string') {
      const ref = localRefSlug(payload.fromRef);
      if (ref) payload.fromRef = ref;
      else delete payload.fromRef;
    }
    if (typeof payload.toRef === 'string') {
      const ref = localRefSlug(payload.toRef);
      if (ref) payload.toRef = ref;
      else delete payload.toRef;
    }
  }
  if (item.targetKind === 'identity_facet' && typeof payload.entityRef === 'string') {
    const ref = localRefSlug(payload.entityRef);
    if (ref) payload.entityRef = ref;
    else delete payload.entityRef;
  }
  if (
    item.operation === 'create' &&
    (item.targetKind === 'task' || item.targetKind === 'object') &&
    (typeof payload.canonicalName !== 'string' || payload.canonicalName.trim() === '')
  ) {
    return { ...payload, canonicalName: item.title };
  }
  return payload;
}

interface ProjectContextRow {
  id: string;
  name: string;
  aliases: unknown;
}

function normalizeTaskProjectProposal(
  payload: Record<string, unknown>,
  projects: ProjectContextRow[],
): Record<string, unknown> {
  const normalized = { ...payload };
  const projectById = new Map(projects.map((project) => [project.id, project] as const));
  const requestedProjectId =
    typeof normalized.parentObjectId === 'string' ? normalized.parentObjectId : null;
  let hasValidProjectId = false;
  if (requestedProjectId) {
    const project = projectById.get(requestedProjectId);
    if (project) {
      normalized.projectName = project.name;
      delete normalized.createProjectName;
      hasValidProjectId = true;
    } else {
      delete normalized.parentObjectId;
      delete normalized.projectName;
    }
  }

  const createProjectName =
    typeof normalized.createProjectName === 'string'
      ? normalized.createProjectName.replace(/\s+/g, ' ').trim().slice(0, 200)
      : '';
  if (!hasValidProjectId && createProjectName) {
    const key = createProjectName.toLowerCase();
    const matches = projects.filter(
      (project) =>
        project.name.toLowerCase() === key ||
        aliasesForRow({ aliases: project.aliases }).some((alias) => alias.toLowerCase() === key),
    );
    if (matches.length === 1 && matches[0]) {
      normalized.parentObjectId = matches[0].id;
      normalized.projectName = matches[0].name;
      delete normalized.createProjectName;
    } else {
      normalized.createProjectName = createProjectName;
      normalized.projectName = createProjectName;
    }
  }
  return normalized;
}

export async function enrichTaskSuggestionItems(args: {
  bundles: SuggestionBundleOutput[];
  projects: ProjectContextRow[];
  io: SuggestionWorkerIO;
}): Promise<SuggestionBundleOutput[]> {
  const classifyOne = args.io.classifyTaskCategory;
  const classify =
    args.io.classifyTaskCategories ??
    (classifyOne
      ? async (items: readonly taskCategories.TaskCategoryBatchItem[]) =>
          Promise.all(
            items.map(async ({ key, packet }) => ({
              key,
              ...(await classifyOne(packet)),
            })),
          )
      : args.io.chatStructured
        ? null
        : taskCategories.classifyTaskCategories);
  const bundles = args.bundles.map((bundle) => ({
    ...bundle,
    items: bundle.items.map((item) =>
      item.operation === 'create' && itemCreateType(item) === 'task'
        ? {
            ...item,
            targetKind: 'task' as const,
            proposedPayload: normalizeTaskProjectProposal(item.proposedPayload, args.projects),
          }
        : item,
    ),
  }));
  if (!classify) return bundles;

  const proposals = bundles.flatMap((bundle, bundleIndex) =>
    bundle.items.flatMap((item, itemIndex) =>
      item.operation === 'create' && itemCreateType(item) === 'task'
        ? [
            {
              key: `${String(bundleIndex)}:${String(itemIndex)}`,
              proposedPayload: item.proposedPayload,
              fallbackTitle: item.title,
            },
          ]
        : [],
    ),
  );
  if (proposals.length === 0) return bundles;
  const enriched = await taskCategories.enrichTaskProposalCategories({
    proposals,
    classify,
  });
  return bundles.map((bundle, bundleIndex) => ({
    ...bundle,
    items: bundle.items.map((item, itemIndex) => ({
      ...item,
      proposedPayload:
        enriched.get(`${String(bundleIndex)}:${String(itemIndex)}`) ?? item.proposedPayload,
    })),
  }));
}

type LifecycleStatusType = 'task' | 'follow_up' | 'project' | 'decision';

export function lifecycleStatusTypeForPayload(
  item: Pick<z.infer<typeof suggestionItemSchema>, 'targetKind'>,
  payload: Record<string, unknown>,
  objectType?: EntityType | null,
): LifecycleStatusType | null {
  if (item.targetKind === 'task') return 'task';
  if (item.targetKind !== 'object') return null;
  const type =
    objectType ??
    (typeof payload.type === 'string' && ENTITY_TYPES.has(payload.type.trim() as EntityType)
      ? (payload.type.trim() as EntityType)
      : null);
  return type === 'task' || type === 'follow_up' || type === 'project' || type === 'decision'
    ? type
    : null;
}

export function normalizeLifecycleStatus(value: string, type: LifecycleStatusType): string {
  if (type === 'decision') return objects.normalizeDecisionStatus(value);
  const status = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (type === 'project') {
    if (status === 'in progress' || status === 'in_progress' || status === 'in-progress') {
      return 'active';
    }
    if (status === 'started' || status === 'doing') return 'active';
    if (status === 'completed' || status === 'complete' || status === 'finished') return 'shipped';
    if (status === 'done') return 'shipped';
    if (status === 'canceled') return 'cancelled';
    return status;
  }
  if (
    status === 'in progress' ||
    status === 'in_progress' ||
    status === 'in-progress' ||
    status === 'started'
  ) {
    return 'doing';
  }
  if (status === 'completed' || status === 'complete' || status === 'finished') return 'done';
  if (status === 'open') return 'todo';
  if (status === 'canceled') return 'cancelled';
  return status;
}

export const ENTITY_TYPES = new Set<EntityType>(objects.OBJECT_TYPES);

export function aliasesForRow(row: Pick<CleanupObjectRow, 'aliases'>): string[] {
  return Array.isArray(row.aliases)
    ? row.aliases.filter((value): value is string => typeof value === 'string')
    : [];
}

export function itemCreateType(item: SuggestionItemOutput): EntityType {
  if (item.targetKind === 'task') return 'task';
  const type = item.proposedPayload.type;
  return typeof type === 'string' && ENTITY_TYPES.has(type.trim() as EntityType)
    ? (type.trim() as EntityType)
    : 'other';
}

export function itemCanonicalName(item: SuggestionItemOutput): string {
  const name = item.proposedPayload.canonicalName;
  return typeof name === 'string' && name.trim() ? name.trim() : item.title.trim();
}
