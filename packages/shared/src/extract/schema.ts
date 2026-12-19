import { z } from 'zod';

import {
  MAX_EXTRACTED_FACTS,
  MAX_FACT_MENTIONS,
  normalizeExtractionModelOutput,
} from '#src/extract/model-output.js';
import { OBJECT_TYPES } from '#src/objects/types.js';

// Mentions can link to any workspace object type, including tasks and deals.
export const entityTypeSchema = z.enum(OBJECT_TYPES);
export type ExtractedEntityType = z.infer<typeof entityTypeSchema>;

export const factRoleSchema = z.enum(['subject', 'object', 'topic']);
export type ExtractedFactRole = z.infer<typeof factRoleSchema>;

export const entityMentionSchema = z.object({
  name: z.string().min(1).max(200),
  type: entityTypeSchema,
  role: factRoleSchema,
  aliases: z.array(z.string().min(1).max(200)).max(10).optional(),
});

export const extractedFactSchema = z.object({
  statement: z.string().min(1).max(500),
  confidence: z.number().min(0).max(1),
  mentions: z.array(entityMentionSchema).max(MAX_FACT_MENTIONS),
});

const legacyExtractedFactSchema = z
  .object({
    text: z.string().min(1).max(500),
    confidence: z.number().min(0).max(1),
    entities: z.array(entityMentionSchema).max(MAX_FACT_MENTIONS),
  })
  .transform((fact) => ({
    statement: fact.text,
    confidence: fact.confidence,
    mentions: fact.entities,
  }));

export const extractionResultSchema = z.object({
  facts: z.array(extractedFactSchema).max(MAX_EXTRACTED_FACTS),
});

const legacyExtractionResultSchema = z.object({
  facts: z.array(legacyExtractedFactSchema),
});

export type EntityMention = z.infer<typeof entityMentionSchema>;
export type ExtractedFact = z.infer<typeof extractedFactSchema>;
export type ExtractionResult = z.infer<typeof extractionResultSchema>;

export function normalizeExtractionResult(input: unknown): ExtractionResult {
  const capped = normalizeExtractionModelOutput(input);
  const canonical = extractionResultSchema.safeParse(capped);
  if (canonical.success) return canonical.data;
  return legacyExtractionResultSchema.parse(capped);
}
