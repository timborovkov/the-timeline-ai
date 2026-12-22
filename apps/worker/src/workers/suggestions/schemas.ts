import { objects } from '@timeline/shared';
import { DRAFTABLE_PROPOSAL_KINDS, PROPOSAL_KINDS } from '@timeline/shared/suggestions/kinds';
import { z } from 'zod';

/** A drafted claim: one optional fact and the verbatim span of the cited source row that asserts it. */
export const groundingClaimSchema = z.object({
  field: z.enum([
    'assignee',
    'canonicalName',
    'dueAt',
    'plannedDate',
    'stage',
    'status',
    'customer',
    'project',
    'prospect',
    'relationship',
  ]),
  rawEventId: z.uuid(),
  quote: z
    .string()
    .min(1)
    .max(800)
    .describe('A short verbatim span copied from the cited source row that asserts this fact'),
  value: z
    .string()
    .max(200)
    .optional()
    .describe('The member, customer, project or endpoint UUID or localRef the claim names'),
  context: z.object({ rawEventId: z.uuid(), quote: z.string().min(1).max(800) }).optional(),
});
export type GroundingClaim = z.infer<typeof groundingClaimSchema>;

/** The check's closed verdict set; only `supported` keeps a change or field. */
export const VERIFICATION_VERDICTS = [
  'supported',
  'unsupported',
  'tentative',
  'wrong_actor',
] as const;
type VerificationVerdict = (typeof VERIFICATION_VERDICTS)[number];

export const suggestionItemObjectSchema = z.object({
  operation: z.enum(['create', 'update', 'archive_or_cancel']),
  targetKind: z.enum(DRAFTABLE_PROPOSAL_KINDS),
  targetId: z.uuid().nullable().optional(),
  title: z.string().min(1).max(200),
  description: z.string().max(500).nullable().optional(),
  proposedPayload: z.record(z.string(), z.unknown()),
  grounding: z.array(groundingClaimSchema).max(12).optional(),
  auditId: z.string().min(1).max(80).optional(),
});

function refineSuggestionItemTarget(
  item: Pick<z.infer<typeof suggestionItemObjectSchema>, 'operation' | 'targetKind' | 'targetId'>,
  ctx: z.RefinementCtx,
): void {
  if (
    item.operation !== 'create' &&
    PROPOSAL_KINDS[item.targetKind].missingTarget !== null &&
    !item.targetId
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['targetId'],
      message: 'targetId is required for updates and cancellations',
    });
  }
}

const suggestionItemBaseSchema = suggestionItemObjectSchema.superRefine(refineSuggestionItemTarget);

export const suggestionItemSchema = suggestionItemObjectSchema
  .extend({
    evidenceRawEventIds: z.array(z.uuid()).min(1).max(32).optional(),
  })
  .superRefine(refineSuggestionItemTarget);

/** Dense meetings and long threads can carry many independent proposals. */
export const SUGGESTION_MAX_BUNDLES = 10;
export const SUGGESTION_MAX_ITEMS = 10;

/** Proposal items plus existing/no-action entries in one checked audit. */
export const COMMUNICATION_AUDIT_MAX_COVERAGE = 150;

// Every admitted draft may need both a removal entry and its replacement item,
// on top of the coverage ledger and amendment decisions.
export const COMMUNICATION_AUDIT_MAX_ACCOUNTING =
  2 * SUGGESTION_MAX_BUNDLES * SUGGESTION_MAX_ITEMS + COMMUNICATION_AUDIT_MAX_COVERAGE;

const suggestionBundleBaseSchema = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().max(1000).nullable().optional(),
  reason: z.string().max(1000).nullable().optional(),
  confidence: z.enum(['low', 'medium', 'high']).default('medium'),
  quote: z.string().max(1000).nullable().optional(),
  items: z.array(suggestionItemBaseSchema).max(SUGGESTION_MAX_ITEMS),
});

// Every source builds an evidence pack, so a drafted item must cite it: the
// structured output then cannot omit the citation that validation requires.
// A job retry replays a completed draft, so a citation outside the pack has to fail
// here, where the fallback model can answer, rather than in later validation.
export function suggestionExtractionSchema(packRowIds: readonly string[]) {
  const draftedItemSchema = suggestionItemObjectSchema
    .extend({
      evidenceRawEventIds: z
        .array(z.enum([...packRowIds]))
        .min(1)
        .max(32),
    })
    .superRefine(refineSuggestionItemTarget);
  return z.object({
    bundles: z
      .array(
        suggestionBundleBaseSchema.extend({
          items: z.array(draftedItemSchema).max(SUGGESTION_MAX_ITEMS),
        }),
      )
      .max(SUGGESTION_MAX_BUNDLES),
  });
}

export function refineHumanItem(
  item: Pick<
    z.infer<typeof suggestionItemObjectSchema>,
    'operation' | 'targetKind' | 'targetId' | 'proposedPayload'
  >,
  ctx: z.RefinementCtx,
): void {
  refineSuggestionItemTarget(item, ctx);
  if (
    item.operation === 'create' &&
    (item.targetKind === 'task' || item.targetKind === 'object') &&
    (typeof item.proposedPayload.canonicalName !== 'string' ||
      !item.proposedPayload.canonicalName.trim())
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['proposedPayload', 'canonicalName'],
      message:
        'Creates require the concrete work or object canonicalName; no-action explanations belong only in coverage',
    });
  }
  if (
    item.operation === 'create' &&
    item.targetKind === 'object' &&
    !objects.OBJECT_TYPES.some((type) => type === item.proposedPayload.type)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['proposedPayload', 'type'],
      message: 'Object creates require a supported explicit object type',
    });
  }
  if (item.targetKind === 'object_relationship') {
    for (const side of ['from', 'to']) {
      const id = item.proposedPayload[`${side}EntityId`];
      if (id !== undefined && !z.uuid().safeParse(id).success)
        ctx.addIssue({
          code: 'custom',
          path: ['proposedPayload', `${side}EntityId`],
          message: 'Use a UUID for existing endpoints, or fromRef/toRef for local references',
        });
    }
  }
}

const humanItemSchema = suggestionItemObjectSchema
  .extend({
    grounding: z.array(groundingClaimSchema).max(12),
  })
  .superRefine(refineHumanItem);
export const humanBundleSchema = suggestionBundleBaseSchema.extend({
  confidence: z.enum(['low', 'medium', 'high']),
  items: z.array(humanItemSchema).min(1).max(SUGGESTION_MAX_ITEMS),
});
export const humanExtractionSchemaCited = z.object({
  bundles: z
    .array(
      humanBundleSchema.extend({
        items: z
          .array(
            suggestionItemObjectSchema
              .extend({
                grounding: z.array(groundingClaimSchema).max(12),
                evidenceRawEventIds: z.array(z.uuid()).min(1).max(32),
              })
              .superRefine(refineHumanItem),
          )
          .min(1)
          .max(SUGGESTION_MAX_ITEMS),
      }),
    )
    .max(SUGGESTION_MAX_BUNDLES),
});

/**
 * Suggestion extraction can legitimately return many bundles with long
 * summary/reason/quote/payload fields. Keep this above the global 8k structured
 * default; most responses stay far below it.
 */
export const SUGGESTION_EXTRACTION_MAX_OUTPUT_TOKENS = 24_000;

/** Bound hung OpenRouter calls so the job fails into its retry policy instead of hanging. */
export const SUGGESTION_EXTRACTION_TIMEOUT_MS = 150_000;

/**
 * The checked-audit request repeats the prompt, the drafts and the literal quote
 * table. Its schema no longer grows with the evidence.
 */
export const COMMUNICATION_AUDIT_MAX_REQUEST_TOKENS = 240_000;

export type SuggestionItemOutput = Omit<z.infer<typeof suggestionItemSchema>, 'grounding'> & {
  /** The check's verdicts on the change and on each claim; absent before the check. */
  verdict?: VerificationVerdict | undefined;
  grounding?: (GroundingClaim & { verdict?: VerificationVerdict | undefined })[] | undefined;
};
export type SuggestionBundleOutput = Omit<z.infer<typeof suggestionBundleBaseSchema>, 'items'> & {
  items: SuggestionItemOutput[];
};
