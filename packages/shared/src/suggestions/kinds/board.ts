import { z } from 'zod';

import { uuid } from '#src/suggestions/kinds/fields.js';
import type { ProposalKindSpec } from '#src/suggestions/kinds/index.js';

export const boardMembershipPayload = z.object({
  boardItemId: uuid.optional(),
  expectedUpdatedAt: z.iso.datetime().optional(),
  qualification: z
    .object({
      revision: z.number().int().positive(),
      factsHash: z.string(),
      factsSnapshot: z.record(z.string(), z.unknown()).optional(),
      criteriaSnapshot: z.string().max(2000).optional(),
      inputHash: z.string(),
      evidenceKeys: z.array(z.string()),
      requestedAt: z.iso.datetime(),
    })
    .optional(),
  boardId: uuid,
  boardName: z.string().trim().min(1).max(200).optional(),
  entityId: uuid,
  entityName: z.string().trim().min(1).max(200).optional(),
  laneId: uuid.nullable().optional(),
  laneName: z.string().trim().min(1).max(200).optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

export const boardItemUpdatePayload = z.object({
  boardItemId: uuid,
  field: z.enum([
    'laneId',
    'position',
    'responsibleUserId',
    'dueAt',
    'priority',
    'nextStep',
    'notes',
    'customFields',
  ]),
  newValue: z.unknown(),
  laneName: z.string().trim().min(1).max(200).optional(),
  responsibleName: z.string().trim().min(1).max(200).optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

export const boardMembershipKind = {
  label: 'board membership',
  draftable: true,
  surface: 'board',
  payloads: { create: boardMembershipPayload, archive_or_cancel: boardMembershipPayload },
  unsupportedOperation: 'Board membership suggestions only support add/remove',
  missingTarget: null,
  revisionLockedKeys: ['boardId', 'entityId', 'boardItemId', 'expectedUpdatedAt', 'qualification'],
} satisfies ProposalKindSpec;

export const boardItemUpdateKind = {
  label: 'board item update',
  draftable: true,
  surface: 'board',
  payloads: { update: boardItemUpdatePayload },
  unsupportedOperation: 'Board item suggestions only support update',
  missingTarget: null,
  revisionLockedKeys: ['boardItemId'],
} satisfies ProposalKindSpec;
