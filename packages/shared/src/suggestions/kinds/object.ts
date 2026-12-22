import { z } from 'zod';

import { blankStringAsNull, blankStringAsUndefined, uuid } from '#src/suggestions/kinds/fields.js';
import type { ProposalKindSpec } from '#src/suggestions/kinds/index.js';
import { taskCategorySchema } from '#src/task-categories/types.js';

const objectPayloadFields = {
  aliases: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  status: z.string().trim().min(1).max(40).optional(),
  stage: z.string().trim().max(40).nullable().optional(),
  priority: z.number().int().min(1).max(4).nullable().optional(),
  ownerUserId: blankStringAsNull(uuid.nullable()).optional(),
  assigneeUserId: blankStringAsNull(uuid.nullable()).optional(),
  // Inference may encode an unknown optional name as null. Unlike IDs, name
  // hints do not represent a clear operation; treat absence consistently.
  ownerName: z.preprocess(
    (value) => (value === null ? undefined : value),
    z.string().trim().min(1).max(200).optional(),
  ),
  assigneeName: z.preprocess(
    (value) => (value === null ? undefined : value),
    z.string().trim().min(1).max(200).optional(),
  ),
  dueAt: blankStringAsNull(z.iso.datetime({ offset: true }).nullable()).optional(),
  plannedDate: z.iso.date().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
};

export const objectCreatePayload = z.object({
  ...objectPayloadFields,
  type: z.string().optional(),
  canonicalName: z.string().trim().max(200).optional(),
  parentObjectId: blankStringAsNull(uuid.nullable()).optional(),
  projectName: z.string().trim().min(1).max(200).optional(),
  createProjectName: z.string().trim().min(1).max(200).optional(),
  taskCategory: taskCategorySchema.optional(),
  taskCategoryConfidence: z.number().min(0).max(1).optional(),
  taskCategoryModel: z.string().trim().min(1).max(200).optional(),
  taskCategoryMode: z.enum(['automatic', 'manual']).optional(),
  taskCategoryInputHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  taskCategoryTaxonomyVersion: z.string().trim().min(1).max(100).optional(),
});

export const objectUpdatePayload = z.object({
  ...objectPayloadFields,
  parentObjectId: uuid.nullable().optional(),
  ownerUserId: blankStringAsUndefined(uuid.nullable()),
  assigneeUserId: blankStringAsUndefined(uuid.nullable()),
  dueAt: blankStringAsUndefined(z.iso.datetime({ offset: true }).nullable()),
  canonicalName: z.string().trim().min(1).max(200).optional(),
  // A superseded decision names the decision that replaced it: an existing
  // decision id, or the localRef of a decision created in the same bundle.
  supersededById: uuid.optional(),
  supersededByRef: z.string().trim().min(1).max(120).optional(),
});

export const objectMergePayload = z.object({
  objectIds: z.array(uuid).min(2).max(10),
  survivorId: uuid,
  reason: z.string().trim().max(1000).optional(),
});

// These hints have no explicit-clear semantics. Preserve null on IDs, dates
// and priorities, where it is an intentional clear operation.
const NULLABLE_HINT_KEYS = [
  'status',
  'type',
  'projectName',
  'createProjectName',
  'ownerName',
  'assigneeName',
];

function dropNullHints(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(payload).filter(
      ([key, value]) => !(value === null && NULLABLE_HINT_KEYS.includes(key)),
    ),
  );
}

const objectSpec = {
  draftable: true,
  surface: 'object',
  payloads: {
    create: objectCreatePayload,
    update: objectUpdatePayload,
    archive_or_cancel: null,
  },
  unsupportedOperation: 'Workspace objects only support create/update/archive',
  missingTarget: 'The target workspace object is missing.',
  revisionLockedKeys: [],
  normalizeDraft: dropNullHints,
} as const;

export const taskKind = {
  ...objectSpec,
  label: 'task',
  surface: 'task',
} satisfies ProposalKindSpec;

export const objectKind = { ...objectSpec, label: 'record' } satisfies ProposalKindSpec;

export const objectMergeKind = {
  label: 'duplicate records',
  draftable: false,
  surface: 'object',
  payloads: { merge: objectMergePayload },
  unsupportedOperation: 'Merge proposals only support merge',
  missingTarget: null,
  revisionLockedKeys: [],
} satisfies ProposalKindSpec;
