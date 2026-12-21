import { llm } from '@timeline/shared';
import { z } from 'zod';

import {
  COMMUNICATION_AUDIT_INSTRUCTIONS,
  COMMUNICATION_AUDIT_VERSION,
  communicationCoverageQuotes,
  communicationCoverageSchema,
  communicationDraftAccountingErrors,
  referenceCommunicationCoverageQuotes,
  resolveCommunicationCitation,
  validateCommunicationCoverage,
} from '#src/workers/communication-audit.js';
import { communicationGroundingSchema } from '#src/workers/communication-grounding.js';
import {
  COMMUNICATION_CONTEXT_POLICY,
  COMMUNICATION_OUTPUT_POLICY,
  COMMUNICATION_REVIEW_FOCUS,
} from '#src/workers/communication-policy.js';
import type { preparePendingTaskAmendments } from '#src/workers/suggestions/amendments.js';
import type { RawEventRow } from '#src/workers/suggestions/common.js';
import type { SuggestionModels } from '#src/workers/suggestions/deps.js';
import { localRefSlug } from '#src/workers/suggestions/payload.js';
import {
  fenceExternalContent,
  SUGGESTION_PROMPT_MAX_INPUT_TOKENS,
} from '#src/workers/suggestions/prompt.js';
import {
  COMMUNICATION_AUDIT_MAX_ACCOUNTING,
  COMMUNICATION_AUDIT_MAX_COVERAGE,
  COMMUNICATION_AUDIT_MAX_REQUEST_TOKENS,
  humanBundleSchema,
  refineHumanItem,
  SUGGESTION_EXTRACTION_MAX_OUTPUT_TOKENS,
  SUGGESTION_EXTRACTION_TIMEOUT_MS,
  SUGGESTION_MAX_BUNDLES,
  SUGGESTION_MAX_ITEMS,
  type SuggestionBundleOutput,
  suggestionItemObjectSchema,
} from '#src/workers/suggestions/schemas.js';
import type { SourceProfile } from '#src/workers/suggestions/sources/profile.js';
import type { ConversationEvidence } from '#src/workers/suggestions/sources/types.js';
import { EVIDENCE_CITATION_SYSTEM } from '#src/workers/suggestions/stages/draft.js';
import type { SourceEvidencePack } from '#src/workers/suggestions/stages/evidence-pack.js';
import type { ProposalGrounding } from '#src/workers/suggestions/stages/grounding.js';
import type { PlanningContext } from '#src/workers/suggestions/stages/planning-context.js';
import type { WorkspaceObjects } from '#src/workers/suggestions/stages/workspace-objects.js';

type PendingAmendment = Awaited<ReturnType<typeof preparePendingTaskAmendments>>[number];

/**
 * The second model pass for audited communication: replaces the drafts with a
 * checked set that accounts for every draft, pending amendment and coverage
 * claim against quoted source evidence.
 */
export async function auditCommunicationDrafts(
  auditModel: SuggestionModels['audit'],
  input: {
    row: RawEventRow;
    text: string;
    profile: SourceProfile;
    modelId: string;
    prompt: string;
    drafts: SuggestionBundleOutput[];
    amendmentCandidates: PendingAmendment[];
    grounding: ProposalGrounding;
    conversation: ConversationEvidence | null;
    objects: WorkspaceObjects;
    pack: SourceEvidencePack;
    planning: PlanningContext;
  },
): Promise<{ bundles: SuggestionBundleOutput[]; selectedAmendments: PendingAmendment[] }> {
  const { row, text, modelId, prompt, drafts, amendmentCandidates, grounding, conversation } =
    input;
  const { matchingEntityRows } = input.objects;
  const { packSources } = input.pack;
  const { objectRowsForMatching, hubRows, pendingTaskRows, pendingCalendarRows, calendarRows } =
    input.planning;
  const draftRecords = drafts.flatMap((bundle, b) =>
    bundle.items.map((item, i) => ({ id: `draft-${b}-${i}`, item })),
  );
  const draftInput = drafts.map((bundle, b) => ({
    ...bundle,
    items: bundle.items.map((item, i) => ({ ...item, sourceDraftId: `draft-${b}-${i}` })),
  }));
  // The audit sees the original drafts, including their mistakes. Tell it which
  // optional task claims the same source verifier could not substantiate.
  const provisional = grounding.preview(objectRowsForMatching, draftInput);
  const groundedByDraft = new Map(
    provisional.flatMap((bundle) =>
      bundle.items.map((item) => [item.sourceDraftId, item.proposedPayload] as const),
    ),
  );
  const unsupportedDraftFields = draftRecords.flatMap(({ id, item }) => {
    if (item.operation !== 'create' || item.targetKind !== 'task') return [];
    const fields = [
      'dueAt',
      'plannedDate',
      'assigneeUserId',
      'assigneeName',
      'ownerUserId',
      'ownerName',
      'status',
    ].filter(
      (field) =>
        item.proposedPayload[field] !== undefined &&
        item.proposedPayload[field] !== null &&
        groundedByDraft.get(id)?.[field] === undefined,
    );
    return fields.length ? [{ sourceDraftId: id, fields }] : [];
  });
  const auditPrompt = `${prompt}\n\nDRAFT_PROPOSALS_JSON\n${JSON.stringify(draftInput)}\nEND_DRAFT_PROPOSALS_JSON\nFIELDS_WITHOUT_VERIFIED_DRAFT_EVIDENCE\n${JSON.stringify(unsupportedDraftFields)}\nEND_FIELDS_WITHOUT_VERIFIED_DRAFT_EVIDENCE\nPENDING_AMENDMENTS_JSON\n${JSON.stringify(amendmentCandidates)}\nEND_PENDING_AMENDMENTS_JSON`;
  // Preserve the original evidence verbatim; never truncate it to make room for a check.
  if (
    llm.estimateTextTokens(auditPrompt) >
    SUGGESTION_PROMPT_MAX_INPUT_TOKENS + SUGGESTION_EXTRACTION_MAX_OUTPUT_TOKENS
  )
    throw new Error('Communication completeness prompt exceeds budget');
  const auditSources = [
    ...packSources.map((item) => ({ id: item.rawEventId, text: item.contentText })),
    ...(conversation?.window ?? []).map((event) => ({
      id: event.id,
      text: event.contentText,
    })),
    { id: row.id, text },
  ];
  const visibleSourceIds = [
    ...new Set(auditSources.map((source) => source.id).filter((id) => prompt.includes(id))),
  ];
  const visibleExistingIds = [
    ...new Set(
      [
        ...matchingEntityRows.map((object) => object.id),
        ...hubRows.map((hub) => hub.id),
        ...pendingTaskRows.map((item) => item.id),
        ...pendingCalendarRows.map((item) => item.id),
        ...calendarRows.map((item) => item.id),
      ].filter((id) => prompt.includes(id)),
    ),
  ];
  if (!visibleSourceIds.length) throw new Error('Communication audit has no visible source');
  const sourceIdSchema = z.enum(visibleSourceIds);
  const coverageQuotes = communicationCoverageQuotes({
    sources: auditSources.filter((source) => visibleSourceIds.includes(source.id)),
    packet: prompt,
    draftQuotes: drafts.flatMap((bundle) => [
      ...(bundle.quote ? [bundle.quote] : []),
      ...bundle.items.flatMap((item) =>
        (item.grounding ?? []).flatMap((support) => [
          support.quote,
          ...(support.context ? [support.context.quote] : []),
        ]),
      ),
    ]),
  });
  if (!coverageQuotes.length) throw new Error('Communication audit has no visible quote');

  const quoteOptions: Record<string, string> = Object.fromEntries(
    coverageQuotes.map((quote, index) => [`quote-${index}`, quote]),
  );
  const citedSources = auditSources.filter((source) => visibleSourceIds.includes(source.id));
  // A compact reference schema: an enum of every quote repeated at each citation
  // position grows past provider schema limits on long transcripts. Membership
  // and source binding are checked right after parsing instead.
  const citationSchema = z.object({
    rawEventId: sourceIdSchema,
    quote: z
      .string()
      .regex(/^quote-(?:0|[1-9]\d*)$/u)
      .refine((key) => Object.hasOwn(quoteOptions, key), 'Unknown quote key')
      .describe('A quote-N key from COVERAGE_QUOTE_OPTIONS found in the cited source'),
  });
  const itemCoverageSchema = communicationCoverageSchema.element
    .pick({ kind: true, evidence: true, reason: true })
    .extend({
      evidence: z.array(citationSchema).min(1).max(12),
    });
  const auditItemSchema = suggestionItemObjectSchema
    .omit({ auditId: true })
    .extend({
      coverage: itemCoverageSchema,
      sourceDraftId: draftRecords.length
        ? z.enum(draftRecords.map((draft) => draft.id)).nullable()
        : z.null(),
      grounding: z
        .array(
          communicationGroundingSchema
            .omit({ rawEventId: true, quote: true })
            .extend({ citation: citationSchema, context: citationSchema.optional() }),
        )
        .max(12),
      evidenceRawEventIds: z.array(sourceIdSchema).min(1).max(32),
    })
    .superRefine(refineHumanItem);
  const existingIdSchema = visibleExistingIds.length ? z.enum(visibleExistingIds) : z.uuid();
  const noActionCoverage = itemCoverageSchema.extend({
    disposition: z.literal('no_action'),
    existingIds: z.array(existingIdSchema).max(visibleExistingIds.length ? 25 : 0),
  });
  const settledCoverage = visibleExistingIds.length
    ? z.discriminatedUnion('disposition', [
        noActionCoverage,
        itemCoverageSchema.extend({
          disposition: z.literal('existing'),
          existingIds: z.array(existingIdSchema).min(1).max(25),
        }),
      ])
    : noActionCoverage;
  const amendmentDecisionSchema = z.object({
    id: amendmentCandidates.length
      ? z.enum(amendmentCandidates.map((candidate) => candidate.id))
      : z.uuid(),
    coverage: itemCoverageSchema,
  });
  const auditSchema = z
    .object({
      bundles: z
        .array(
          humanBundleSchema
            .extend({ items: z.array(auditItemSchema).min(1).max(SUGGESTION_MAX_ITEMS) })
            .superRefine((bundle, ctx) => {
              const refs = bundle.items
                .filter(
                  (item) =>
                    item.operation === 'create' &&
                    (item.targetKind === 'task' || item.targetKind === 'object') &&
                    item.proposedPayload.localRef !== undefined,
                )
                .map((item) => localRefSlug(item.proposedPayload.localRef));
              if (refs.some((ref) => !ref) || new Set(refs).size !== refs.length)
                ctx.addIssue({
                  code: 'custom',
                  path: ['items'],
                  message: 'Each localRef must identify exactly one proposal in its bundle',
                });
              for (const item of bundle.items) {
                const keys =
                  item.targetKind === 'object_relationship'
                    ? ['fromRef', 'toRef']
                    : item.targetKind === 'identity_facet'
                      ? ['entityRef']
                      : [];
                for (const key of keys) {
                  const value = item.proposedPayload[key];
                  if (value === undefined) continue;
                  const ref = localRefSlug(value);
                  const known =
                    item.targetKind === 'object_relationship' &&
                    typeof value === 'string' &&
                    [...matchingEntityRows, ...hubRows].some((object) => object.id === value);
                  if (!ref || (!refs.includes(ref) && !known))
                    ctx.addIssue({
                      code: 'custom',
                      path: ['items'],
                      message:
                        'Dependent references must resolve to a declared localRef in this bundle or a listed existing object',
                    });
                }
              }
            }),
        )
        .max(SUGGESTION_MAX_BUNDLES),
      coverage: z.array(settledCoverage).max(COMMUNICATION_AUDIT_MAX_COVERAGE),
      removedDrafts: z
        .array(
          z.object({
            id: draftRecords.length
              ? z.enum(draftRecords.map((draft) => draft.id))
              : z.string().min(1).max(80),
            coverage: itemCoverageSchema,
          }),
        )
        .max(draftRecords.length)
        .default([]),
      pendingAmendments: z
        .array(amendmentDecisionSchema)
        .max(Math.min(50, amendmentCandidates.length)),
      rejectedAmendments: z
        .array(amendmentDecisionSchema)
        .max(amendmentCandidates.length)
        .default([]),
    })
    .superRefine((audit, ctx) => {
      const coverageCount =
        audit.coverage.length +
        audit.removedDrafts.length +
        audit.pendingAmendments.length +
        audit.rejectedAmendments.length +
        audit.bundles.reduce((count, bundle) => count + bundle.items.length, 0);
      if (coverageCount < 1 || coverageCount > COMMUNICATION_AUDIT_MAX_ACCOUNTING)
        ctx.addIssue({
          code: 'custom',
          path: ['coverage'],
          message: `Return 1–${COMMUNICATION_AUDIT_MAX_ACCOUNTING} total coverage entries, including an evidenced no_action entry when no proposal is needed`,
        });
      const decisions = [...audit.pendingAmendments, ...audit.rejectedAmendments];
      for (const candidate of amendmentCandidates) {
        if (decisions.filter((decision) => decision.id === candidate.id).length !== 1)
          ctx.addIssue({
            code: 'custom',
            path: ['pendingAmendments'],
            message: `Account for pending amendment ${candidate.id} exactly once: select it or reject its proposed changes with source evidence`,
          });
      }
      for (const message of communicationDraftAccountingErrors({
        drafts: draftRecords,
        ...audit,
      }))
        ctx.addIssue({ code: 'custom', path: ['bundles'], message });
    });
  const checkedPrompt = `${auditPrompt}\nCOVERAGE_QUOTE_OPTIONS\n${fenceExternalContent(JSON.stringify(quoteOptions), { source: 'communication-coverage-quotes', eventId: row.id })}\nEND_COVERAGE_QUOTE_OPTIONS`;
  const checkedInstructions = `${COMMUNICATION_AUDIT_VERSION}\n${COMMUNICATION_AUDIT_INSTRUCTIONS}\n${COMMUNICATION_CONTEXT_POLICY}\n${COMMUNICATION_OUTPUT_POLICY}\n${COMMUNICATION_REVIEW_FOCUS}${EVIDENCE_CITATION_SYSTEM}`;
  // Include the serialized schema and the single quote mapping in the request budget.
  // The original evidence/draft prompt retains its existing tighter bound above.
  if (
    llm.estimateTextTokens(
      checkedPrompt + checkedInstructions + JSON.stringify(z.toJSONSchema(auditSchema)),
    ) > COMMUNICATION_AUDIT_MAX_REQUEST_TOKENS
  )
    throw new Error('Communication completeness request exceeds budget');
  const checked = await auditModel({
    stage: 'suggestion.audit',
    schema: auditSchema,
    normalizeOutput: (value) => referenceCommunicationCoverageQuotes(value, coverageQuotes),
    model: modelId,
    // Reasoning shares the completion limit. The full replacement plus grounded
    // coverage needs room even when a provider exceeds the requested low effort.
    maxOutputTokens: 40_000,
    ...(input.profile.humanCommunication ? { reasoningEffort: 'low' as const } : {}),
    // The caller-side signal starts the cutoff at call entry, before billing
    // admission; timeoutMs splits what remains between model attempts.
    abortSignal: AbortSignal.timeout(SUGGESTION_EXTRACTION_TIMEOUT_MS),
    timeoutMs: SUGGESTION_EXTRACTION_TIMEOUT_MS,
    instructions: checkedInstructions,
    prompt: checkedPrompt,
  });
  const checkedAudit = auditSchema.parse(
    referenceCommunicationCoverageQuotes(checked.object, coverageQuotes),
  );
  const audited = {
    ...checkedAudit,
    bundles: checkedAudit.bundles.map((bundle) => ({
      ...bundle,
      items: bundle.items.map((item) => ({
        ...item,
        grounding: item.grounding.map(({ citation, ...support }) => ({
          ...support,
          ...citation,
        })),
      })),
    })),
  };
  for (const coverage of [
    ...audited.coverage,
    ...audited.removedDrafts.map((draft) => draft.coverage),
    ...audited.bundles.flatMap((bundle) => bundle.items.map((item) => item.coverage)),
    ...audited.pendingAmendments.map((item) => item.coverage),
    ...audited.rejectedAmendments.map((item) => item.coverage),
  ])
    for (const evidence of coverage.evidence)
      Object.assign(evidence, resolveCommunicationCitation(evidence, quoteOptions, citedSources));
  for (const item of audited.bundles.flatMap((bundle) => bundle.items)) {
    for (const support of item.grounding) {
      Object.assign(support, resolveCommunicationCitation(support, quoteOptions, citedSources));
      if (support.context)
        support.context = resolveCommunicationCitation(support.context, quoteOptions, citedSources);
    }
  }
  const amendmentIds = audited.pendingAmendments.map((candidate) => candidate.id);
  if (
    new Set(amendmentIds).size !== amendmentIds.length ||
    amendmentIds.some((id) => !amendmentCandidates.some((candidate) => candidate.id === id))
  )
    throw new Error('Communication audit selected an unavailable pending amendment');
  const pendingTaskIds = new Set(pendingTaskRows.map((item) => item.id));
  if (
    audited.bundles.some((bundle) =>
      bundle.items.some((item) => item.targetId && pendingTaskIds.has(item.targetId)),
    )
  )
    throw new Error(
      'Communication audit cannot target a pending task approval as a canonical record',
    );
  const selectedAmendments = amendmentCandidates.filter((candidate) =>
    amendmentIds.includes(candidate.id),
  );
  const auditedBundles = audited.bundles.map((bundle, b) => ({
    ...bundle,
    items: bundle.items.map(({ coverage, sourceDraftId: _sourceDraftId, ...item }, i) => ({
      ...item,
      auditId: `checked-${b}-${i}`,
      evidenceRawEventIds: [
        ...new Set([
          ...coverage.evidence.map((entry) => entry.rawEventId),
          ...item.grounding.flatMap((entry) => [
            entry.rawEventId,
            ...(entry.context ? [entry.context.rawEventId] : []),
          ]),
        ]),
      ],
    })),
  }));
  // The flattened ledger also carries removals and per-item entries, so it is
  // bounded by the same aggregate limit the audit schema enforced.
  const coverage = z
    .array(communicationCoverageSchema.element)
    .min(1)
    .max(COMMUNICATION_AUDIT_MAX_ACCOUNTING)
    .parse([
      ...audited.coverage.map((entry) => ({ ...entry, proposalIds: [] })),
      ...audited.removedDrafts.map((draft) => ({
        ...draft.coverage,
        disposition: 'no_action',
        proposalIds: [],
        existingIds: [],
      })),
      ...audited.bundles.flatMap((bundle, b) =>
        bundle.items.map((item, i) => ({
          ...item.coverage,
          disposition: 'proposed',
          existingIds: [],
          proposalIds: [`checked-${b}-${i}`],
        })),
      ),
      ...audited.rejectedAmendments.map((candidate) => ({
        ...candidate.coverage,
        disposition: 'no_action',
        existingIds: [],
        proposalIds: [],
      })),
      ...audited.pendingAmendments.map((candidate) => ({
        ...candidate.coverage,
        disposition: 'proposed',
        existingIds: [],
        proposalIds: [`pending-${candidate.id}`],
      })),
    ]);
  validateCommunicationCoverage({
    coverage,
    bundles: [
      ...auditedBundles,
      {
        items: selectedAmendments.map((candidate) => ({
          auditId: `pending-${candidate.id}`,
          proposedPayload: {},
        })),
      },
    ],
    packet: prompt,
    sources: auditSources,
    existingIds: visibleExistingIds,
  });
  return { bundles: auditedBundles, selectedAmendments };
}
