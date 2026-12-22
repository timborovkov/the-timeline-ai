import { llm } from '@timeline/shared';
import { z } from 'zod';

import {
  COMMUNICATION_AUDIT_INSTRUCTIONS,
  COMMUNICATION_AUDIT_VERSION,
  communicationCoverageSchema,
  communicationDraftAccountingErrors,
} from '#src/workers/communication-audit.js';
import {
  COMMUNICATION_CONTEXT_POLICY,
  COMMUNICATION_OUTPUT_POLICY,
  COMMUNICATION_REVIEW_FOCUS,
} from '#src/workers/communication-policy.js';
import type { preparePendingTaskAmendments } from '#src/workers/suggestions/amendments.js';
import type { RawEventRow } from '#src/workers/suggestions/common.js';
import type { SuggestionModels } from '#src/workers/suggestions/deps.js';
import { localRefSlug } from '#src/workers/suggestions/payload.js';
import { SUGGESTION_PROMPT_MAX_INPUT_TOKENS } from '#src/workers/suggestions/prompt.js';
import {
  COMMUNICATION_AUDIT_MAX_ACCOUNTING,
  COMMUNICATION_AUDIT_MAX_COVERAGE,
  COMMUNICATION_AUDIT_MAX_REQUEST_TOKENS,
  groundingClaimSchema,
  humanBundleSchema,
  refineHumanItem,
  SUGGESTION_EXTRACTION_MAX_OUTPUT_TOKENS,
  SUGGESTION_EXTRACTION_TIMEOUT_MS,
  SUGGESTION_MAX_BUNDLES,
  SUGGESTION_MAX_ITEMS,
  type SuggestionBundleOutput,
  suggestionItemObjectSchema,
  VERIFICATION_VERDICTS,
} from '#src/workers/suggestions/schemas.js';
import type { SourceProfile } from '#src/workers/suggestions/sources/profile.js';
import { EVIDENCE_CITATION_SYSTEM } from '#src/workers/suggestions/stages/draft.js';
import type { SourceEvidencePack } from '#src/workers/suggestions/stages/evidence-pack.js';
import { quoteOccursIn } from '#src/workers/suggestions/stages/grounding.js';
import type { PlanningContext } from '#src/workers/suggestions/stages/planning-context.js';
import type { WorkspaceObjects } from '#src/workers/suggestions/stages/workspace-objects.js';

type PendingAmendment = Awaited<ReturnType<typeof preparePendingTaskAmendments>>[number];

/**
 * The one check for audited communication: replaces the drafts with a checked
 * set that accounts for every draft and pending amendment, and gives each
 * change and claim a verdict with verbatim source quotes. A quote that does not
 * occur in its cited row invalidates the evidence it supports.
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
    objects: WorkspaceObjects;
    pack: SourceEvidencePack;
    planning: PlanningContext;
  },
): Promise<{ bundles: SuggestionBundleOutput[]; selectedAmendments: PendingAmendment[] }> {
  const { row, text, modelId, prompt, drafts, amendmentCandidates } = input;
  const { matchingEntityRows } = input.objects;
  const { packSources } = input.pack;
  const { hubRows, pendingTaskRows, pendingCalendarRows, calendarRows } = input.planning;
  const draftRecords = drafts.flatMap((bundle, b) =>
    bundle.items.map((item, i) => ({ id: `draft-${b}-${i}`, item })),
  );
  const draftInput = drafts.map((bundle, b) => ({
    ...bundle,
    items: bundle.items.map((item, i) => ({ ...item, sourceDraftId: `draft-${b}-${i}` })),
  }));
  const auditPrompt = `${prompt}\n\nDRAFT_PROPOSALS_JSON\n${JSON.stringify(draftInput)}\nEND_DRAFT_PROPOSALS_JSON\nPENDING_AMENDMENTS_JSON\n${JSON.stringify(amendmentCandidates)}\nEND_PENDING_AMENDMENTS_JSON`;
  // Preserve the original evidence verbatim; never truncate it to make room for a check.
  if (
    llm.estimateTextTokens(auditPrompt) >
    SUGGESTION_PROMPT_MAX_INPUT_TOKENS + SUGGESTION_EXTRACTION_MAX_OUTPUT_TOKENS
  )
    throw new Error('Communication completeness prompt exceeds budget');
  // Only pack rows can be cited: a long email page shows context rows the pack leaves
  // out, and citing one of those would fail the job when its evidence is resolved.
  const auditSources = [
    ...packSources.map((item) => ({ id: item.rawEventId, text: item.contentText })),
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
  const citedSources = auditSources.filter((source) => visibleSourceIds.includes(source.id));
  const citationSchema = z.object({
    rawEventId: sourceIdSchema,
    quote: z.string().min(1).max(800).describe('A short verbatim span copied from that source row'),
  });
  const verdictSchema = z.enum(VERIFICATION_VERDICTS);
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
      verdict: verdictSchema,
      grounding: z
        .array(
          groundingClaimSchema.extend({
            rawEventId: sourceIdSchema,
            context: citationSchema.optional(),
            verdict: verdictSchema,
          }),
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
  const pendingTaskIds = new Set(pendingTaskRows.map((item) => item.id));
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
      if (
        audit.bundles.some((bundle) =>
          bundle.items.some((item) => item.targetId && pendingTaskIds.has(item.targetId)),
        )
      )
        ctx.addIssue({
          code: 'custom',
          path: ['bundles'],
          message: 'A pending approval is not a canonical record and cannot be a targetId',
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
  const checkedPrompt = auditPrompt;
  const checkedInstructions = `${COMMUNICATION_AUDIT_VERSION}\n${COMMUNICATION_AUDIT_INSTRUCTIONS}\n${COMMUNICATION_CONTEXT_POLICY}\n${COMMUNICATION_OUTPUT_POLICY}\n${COMMUNICATION_REVIEW_FOCUS}${EVIDENCE_CITATION_SYSTEM}`;
  // Include the serialized schema in the request budget. The original
  // evidence/draft prompt retains its existing tighter bound above.
  if (
    llm.estimateTextTokens(
      checkedPrompt + checkedInstructions + JSON.stringify(z.toJSONSchema(auditSchema)),
    ) > COMMUNICATION_AUDIT_MAX_REQUEST_TOKENS
  )
    throw new Error('Communication completeness request exceeds budget');
  const checked = await auditModel({
    stage: 'suggestion.audit',
    schema: auditSchema,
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
  const audited = auditSchema.parse(checked.object);
  // Evidence whose quote is not in its cited row is discarded. A proposal left
  // without evidence becomes unsupported; a no-action entry without evidence is
  // dropped, since it proposes nothing.
  const sourceText = new Map(citedSources.map((source) => [source.id, source.text]));
  const evidenced = <T extends { evidence: { rawEventId: string; quote: string }[] }>(
    coverage: T,
  ): T => ({
    ...coverage,
    evidence: coverage.evidence.filter((entry) =>
      quoteOccursIn(sourceText.get(entry.rawEventId) ?? '', entry.quote),
    ),
  });
  audited.coverage = audited.coverage.map(evidenced).filter((entry) => entry.evidence.length);
  audited.removedDrafts = audited.removedDrafts.map((draft) => ({
    ...draft,
    coverage: evidenced(draft.coverage),
  }));
  // A selected amendment whose quotes all fail the check is rejected rather than
  // applied, so every candidate stays accounted for exactly once.
  const checkedAmendments = audited.pendingAmendments.map((decision) => ({
    ...decision,
    coverage: evidenced(decision.coverage),
  }));
  audited.pendingAmendments = checkedAmendments.filter(
    (decision) => decision.coverage.evidence.length,
  );
  audited.rejectedAmendments = [
    ...audited.rejectedAmendments.map((decision) => ({
      ...decision,
      coverage: evidenced(decision.coverage),
    })),
    ...checkedAmendments.filter((decision) => !decision.coverage.evidence.length),
  ];
  for (const bundle of audited.bundles)
    for (const item of bundle.items) {
      item.coverage = evidenced(item.coverage);
      if (!item.coverage.evidence.length) item.verdict = 'unsupported';
    }
  const amendmentIds = audited.pendingAmendments.map((candidate) => candidate.id);
  if (
    new Set(amendmentIds).size !== amendmentIds.length ||
    amendmentIds.some((id) => !amendmentCandidates.some((candidate) => candidate.id === id))
  )
    throw new Error('Communication audit selected an unavailable pending amendment');
  const selectedAmendments = amendmentCandidates.filter((candidate) =>
    amendmentIds.includes(candidate.id),
  );
  const auditedBundles = audited.bundles.map((bundle, b) => ({
    ...bundle,
    items: bundle.items.map(({ coverage, sourceDraftId, ...item }, i) => ({
      ...item,
      proposedPayload: withDraftPriority(
        withUtcDeadline(item.proposedPayload),
        draftRecords.find((draft) => draft.id === sourceDraftId)?.item.proposedPayload,
      ),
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
  return { bundles: auditedBundles, selectedAmendments };
}

/** Stored deadlines are UTC instants; the model may answer with the workspace's offset. */
function withUtcDeadline(payload: Record<string, unknown>): Record<string, unknown> {
  if (typeof payload.dueAt !== 'string' || !/T.*[+-]\d{2}:?\d{2}$/u.test(payload.dueAt))
    return payload;
  const due = new Date(payload.dueAt);
  return Number.isNaN(due.getTime()) ? payload : { ...payload, dueAt: due.toISOString() };
}

/**
 * Priority has no claim for the check to rule on, so a kept draft's priority
 * survives a replacement that leaves it out. An explicit null still clears it.
 */
function withDraftPriority(
  payload: Record<string, unknown>,
  draft: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return payload.priority === undefined && typeof draft?.priority === 'number'
    ? { ...payload, priority: draft.priority }
    : payload;
}
