import { z } from 'zod';

import { ARTIFACT_ROUTE_ID_RE, type ArtifactRef } from '#src/citation.js';
import { UUID_RE } from '#src/identifiers.js';

const uuid = z.string().regex(UUID_RE);

/** Request-boundary validation for an ArtifactRef (preview and handoff APIs). */
export const artifactRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('timeline_event'), id: uuid }),
  z.object({ kind: z.literal('object'), id: uuid }),
  z.object({ kind: z.literal('object_note'), id: uuid }),
  z.object({
    kind: z.literal('document_chunk'),
    id: uuid,
    documentId: uuid,
    version: z.number().int().min(0).max(100_000),
    chunkId: uuid,
  }),
  z.object({ kind: z.literal('calendar_event'), id: uuid }),
  z.object({ kind: z.literal('board'), id: uuid }),
  z.object({ kind: z.literal('board_item'), id: uuid }),
  z.object({ kind: z.literal('task'), id: uuid }),
  z.object({ kind: z.literal('fact'), id: uuid }),
  z.object({ kind: z.literal('relationship'), id: uuid }),
  z.object({ kind: z.literal('object_change'), id: uuid }),
  z.object({ kind: z.literal('route'), id: z.string().regex(ARTIFACT_ROUTE_ID_RE) }),
]) satisfies z.ZodType<ArtifactRef>;
