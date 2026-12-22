import { IDENTITY_FACET_KINDS, RELATIONSHIP_KINDS } from '@timeline/db/contracts/object-kinds';
import { z } from 'zod';

import { localRef, uuid } from '#src/suggestions/kinds/fields.js';
import type { ProposalKindSpec } from '#src/suggestions/kinds/index.js';
import {
  normalizeRelationshipProposalPayload,
  relationshipDraftIssues,
} from '#src/suggestions/proposal-payload.js';

export const identityFacetPayload = z.object({
  entityId: uuid.optional(),
  entityRef: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(IDENTITY_FACET_KINDS),
  value: z.string().trim().min(1).max(300),
  normalizedValue: z.string().trim().min(1).max(300).optional(),
  provider: z.string().trim().min(1).max(80).nullable().optional(),
  externalId: z.string().trim().min(1).max(200).nullable().optional(),
  linkedUserId: uuid.nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const objectNotePayload = z.object({
  entityId: uuid.optional(),
  entityName: z.string().trim().min(1).max(200).optional(),
  entityType: z.string().trim().min(1).max(40).optional(),
  noteId: uuid.optional(),
  body: z.string().trim().min(1).max(5000),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const objectRelationshipPayload = z
  .object({
    fromEntityId: uuid.optional(),
    toEntityId: uuid.optional(),
    fromRef: localRef.optional(),
    toRef: localRef.optional(),
    fromName: z.string().trim().min(1).max(200).optional(),
    toName: z.string().trim().min(1).max(200).optional(),
    kind: z.enum(RELATIONSHIP_KINDS),
  })
  .superRefine((payload, ctx) => {
    const fromEndpoints = [payload.fromEntityId, payload.fromRef, payload.fromName].filter(Boolean);
    if (fromEndpoints.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['fromEntityId'],
        message: 'Provide exactly one relationship source endpoint',
      });
    }
    const toEndpoints = [payload.toEntityId, payload.toRef, payload.toName].filter(Boolean);
    if (toEndpoints.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['toEntityId'],
        message: 'Provide exactly one relationship target endpoint',
      });
    }
  });

export const identityFacetKind = {
  label: 'contact detail',
  draftable: true,
  surface: 'object',
  payloads: { create: identityFacetPayload },
  unsupportedOperation: 'Identity facets only support create',
  missingTarget: null,
  revisionLockedKeys: ['entityId', 'entityRef'],
} satisfies ProposalKindSpec;

export const objectNoteKind = {
  label: 'note',
  draftable: true,
  surface: 'object',
  payloads: { create: objectNotePayload, update: objectNotePayload },
  unsupportedOperation: 'Object notes only support create/update',
  missingTarget: null,
  revisionLockedKeys: ['entityId', 'entityName', 'entityType', 'noteId'],
} satisfies ProposalKindSpec;

export const objectRelationshipKind = {
  label: 'relationship',
  draftable: true,
  surface: 'object',
  payloads: { create: objectRelationshipPayload },
  unsupportedOperation: 'Object relationships only support create',
  missingTarget: null,
  revisionLockedKeys: ['fromEntityId', 'fromRef', 'fromName', 'toEntityId', 'toRef', 'toName'],
  normalizeDraft: normalizeRelationshipProposalPayload,
  draftIssues: relationshipDraftIssues,
} satisfies ProposalKindSpec;
