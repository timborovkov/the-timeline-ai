'use server';

import { bucketAnalyticsCount } from '@timeline/shared/analytics';
import { enqueueSuggestionJob } from '@timeline/shared/queue';
import { suggestionRejectionReason } from '@timeline/shared/suggestions/rejection';
import { taskCategorySchema } from '@timeline/shared/task-categories/types';
import { z } from 'zod';

import { resolveScope, uuidSchema } from '@/lib/action-scope';
import { trackProductEventBestEffort } from '@/lib/analytics';
import { publicActionError } from '@/lib/public-error';
import { refreshMutation } from '@/lib/refresh-mutation';
import { runSentryServerAction } from '@/lib/sentry-action';
import type { SuggestionActionState } from '@/lib/suggestion-action-result';

const EXPECTED_SUGGESTION_APPLY_FAILURE_CODE = 'TIMELINE_EXPECTED_SUGGESTION_APPLY_FAILURE';
const MAX_VISIBLE_ACCEPT_ITEMS = 500;
const ACCEPT_BUNDLE_CONCURRENCY = 4;
const MAX_VISIBLE_REJECT_ITEMS = 500;

function trackApprovalDecision(
  resolved: { teamId: string; userId: string },
  decision: 'accepted' | 'rejected' | 'revised',
  itemCount: number,
  isBulk = itemCount > 1,
): void {
  if (itemCount < 1) return;
  trackProductEventBestEffort(
    { kind: 'user', userId: resolved.userId, teamId: resolved.teamId },
    'approval_decision_submitted',
    {
      decision,
      itemCountBucket: bucketAnalyticsCount(itemCount),
      isBulk,
    },
  );
}

function isExpectedSuggestionApplyFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (code === EXPECTED_SUGGESTION_APPLY_FAILURE_CODE) return true;
  if ((err as { name?: unknown }).name === 'ExpectedSuggestionApplyFailure') return true;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && isExpectedSuggestionApplyFailure(cause)) return true;
  return false;
}

function errorMessage(err: unknown, fallback: string): string {
  return err &&
    typeof err === 'object' &&
    typeof (err as { message?: unknown }).message === 'string'
    ? (err as { message: string }).message
    : fallback;
}

/** A proposal that needs its reviewer is an outcome of bulk acceptance, not an error. */
function bulkAcceptanceResult(result: {
  accepted: number;
  merged: number;
  failedItemIds: string[];
}): SuggestionActionState {
  return {
    ok: true,
    accepted: result.accepted,
    merged: result.merged,
    ...(result.failedItemIds.length > 0 ? { failedItemIds: result.failedItemIds } : {}),
  };
}

export async function acceptSuggestionItemAction(input: unknown): Promise<SuggestionActionState> {
  return runSentryServerAction('accept_suggestion_item', async () => {
    const parsed = z.object({ itemId: uuidSchema }).safeParse(input);
    if (!parsed.success) return { error: 'Invalid suggestion item id' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      const outcome = await r.scope.suggestions.acceptSuggestionItemWithOutcome(parsed.data.itemId);
      if (!outcome) return { error: 'Suggestion item no longer pending' };
      if (outcome !== 'superseded') trackApprovalDecision(r, 'accepted', 1);
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return { ok: true, ...(outcome === 'accepted' ? {} : { merged: 1 }) };
    } catch (err) {
      const failedSuggestions = await r.scope.suggestions
        .listSuggestions({ status: 'failed' })
        .catch(() => []);
      const itemIsFailed = failedSuggestions.some((suggestion) =>
        suggestion.items.some((item) => item.id === parsed.data.itemId && item.status === 'failed'),
      );
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return {
        error: isExpectedSuggestionApplyFailure(err)
          ? errorMessage(err, 'Failed to accept suggestion')
          : publicActionError(err, {
              operation: 'accept_suggestion_item',
              fallback: 'Failed to accept suggestion.',
            }),
        ...(itemIsFailed ? { failedItemIds: [parsed.data.itemId] } : {}),
      };
    }
  });
}

export async function setRecordMaintenancePolicyAction(
  input: unknown,
): Promise<SuggestionActionState> {
  return runSentryServerAction('set_record_maintenance_policy', async () => {
    const parsed = z
      .object({
        reviewManualValues: z.boolean(),
        approveRemovals: z.boolean(),
        approveMerges: z.boolean(),
      })
      .safeParse(input);
    if (!parsed.success) return { error: 'Invalid record maintenance settings' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      const policy = await r.scope.suggestions.setRecordMaintenancePolicy(parsed.data);
      try {
        await enqueueSuggestionJob(
          { scope: 'record_maintenance', teamId: r.teamId },
          { jobIdSuffix: policy.revision },
        );
      } catch (err) {
        return {
          error: publicActionError(err, {
            operation: 'enqueue_record_maintenance',
            fallback:
              'Settings saved. Timeline could not schedule a check for pending approvals. Save again to retry.',
          }),
        };
      }
      return { ok: true };
    } catch (err) {
      return {
        error: publicActionError(err, {
          operation: 'set_record_maintenance_policy',
          fallback: 'Could not update record maintenance settings.',
        }),
      };
    }
  });
}

export async function undoAutomaticTaskUpdateAction(
  input: unknown,
): Promise<SuggestionActionState> {
  return runSentryServerAction('undo_automatic_task_update', async () => {
    const parsed = z.object({ itemId: uuidSchema }).safeParse(input);
    if (!parsed.success) return { error: 'Invalid suggestion item id' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      if (!(await r.scope.suggestions.undoAutomaticTaskUpdate(parsed.data.itemId))) {
        return { error: 'This change is no longer available to undo.' };
      }
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return { ok: true };
    } catch (err) {
      const message = 'A task field changed again. Open the task to edit its current values.';
      return {
        error:
          errorMessage(err, '') === message
            ? message
            : publicActionError(err, {
                operation: 'undo_automatic_task_update',
                fallback: 'Could not undo this change.',
              }),
      };
    }
  });
}

export async function rejectSuggestionItemAction(input: unknown): Promise<SuggestionActionState> {
  return runSentryServerAction('reject_suggestion_item', async () => {
    const parsed = z
      .object({ itemId: uuidSchema, reason: suggestionRejectionReason.optional() })
      .safeParse(input);
    if (!parsed.success) return { error: 'Invalid suggestion item id' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      const { itemId, reason } = parsed.data;
      const ok = await r.scope.suggestions.rejectSuggestionItem(
        itemId,
        ...(reason ? ([reason] as const) : []),
      );
      if (!ok) return { error: 'Suggestion item no longer pending' };
      trackApprovalDecision(r, 'rejected', 1);
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return { ok: true };
    } catch (err) {
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return {
        error: publicActionError(err, {
          operation: 'reject_suggestion_item',
          fallback: 'Failed to reject suggestion.',
        }),
      };
    }
  });
}

export async function reviseSuggestionItemAction(input: unknown): Promise<SuggestionActionState> {
  return runSentryServerAction('revise_suggestion_item', async () => {
    const parsed = z
      .object({
        itemId: uuidSchema,
        feedback: z.string().trim().min(1).max(2000),
      })
      .safeParse(input);
    if (!parsed.success) return { error: 'Tell Timeline what should change' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      const revisedItem = await r.scope.suggestions.reviseSuggestionItem(parsed.data);
      if (!revisedItem) return { error: 'Proposal is no longer editable' };
      trackApprovalDecision(r, 'revised', 1);
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return { ok: true, revisedItem };
    } catch (err) {
      return {
        error: publicActionError(err, {
          operation: 'revise_suggestion_item',
          fallback: 'Failed to update proposal.',
          expected: {
            TIMELINE_PROPOSAL_REVISION_CONFLICT: {
              message: 'Proposal changed while it was being revised. Try again.',
            },
          },
        }),
      };
    }
  });
}

export async function reviseTaskSuggestionItemAction(
  input: unknown,
): Promise<SuggestionActionState> {
  return runSentryServerAction('revise_task_suggestion_item', async () => {
    const parsed = z
      .object({
        itemId: uuidSchema,
        category: z.union([taskCategorySchema, z.literal('automatic')]).optional(),
        project: z
          .discriminatedUnion('kind', [
            z.object({ kind: z.literal('none') }),
            z.object({ kind: z.literal('existing'), projectId: uuidSchema }),
            z.object({ kind: z.literal('create'), projectName: z.string().trim().min(1).max(200) }),
          ])
          .optional(),
      })
      .refine((value) => value.category !== undefined || value.project !== undefined)
      .safeParse(input);
    if (!parsed.success) return { error: 'Invalid task proposal update' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      const ok = await r.scope.suggestions.reviseTaskSuggestionItem(parsed.data);
      if (!ok) return { error: 'Task proposal is no longer editable' };
      trackApprovalDecision(r, 'revised', 1);
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return { ok: true };
    } catch (err) {
      return {
        error: publicActionError(err, {
          operation: 'revise_task_suggestion_item',
          fallback: 'Failed to update task proposal.',
        }),
      };
    }
  });
}

export async function setProposalMemberAction(input: unknown): Promise<SuggestionActionState> {
  return runSentryServerAction('set_proposal_member', async () => {
    const parsed = z
      .object({ itemId: uuidSchema, field: z.enum(['assignee', 'owner']), userId: uuidSchema })
      .safeParse(input);
    if (!parsed.success) return { error: 'Choose a team member' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      const ok = await r.scope.suggestions.setProposalMember(parsed.data);
      if (!ok) return { error: 'This proposal was already handled.' };
      trackApprovalDecision(r, 'revised', 1);
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return { ok: true };
    } catch (err) {
      return {
        error: publicActionError(err, {
          operation: 'set_proposal_member',
          fallback: 'Failed to update proposal.',
        }),
      };
    }
  });
}

/** The reviewer confirms that a proposed task is the existing one, so its values replace it. */
export async function updateExistingTaskAction(input: unknown): Promise<SuggestionActionState> {
  const parsed = z.object({ itemId: uuidSchema }).safeParse(input);
  if (!parsed.success) return { error: 'Invalid suggestion item id' };
  const r = await resolveScope();
  if (!r.ok) return { error: r.error };
  try {
    if (!(await r.scope.suggestions.confirmExistingTaskUpdate(parsed.data.itemId)))
      return { error: 'This proposal was already handled.' };
  } catch (err) {
    return {
      error: publicActionError(err, {
        operation: 'confirm_existing_task_update',
        fallback: 'Failed to update the existing task.',
      }),
    };
  }
  return acceptSuggestionItemAction(parsed.data);
}

export async function rejectVisibleSuggestionsAction(
  input: unknown,
): Promise<SuggestionActionState> {
  return runSentryServerAction('reject_visible_suggestions', async () => {
    const parsed = z
      .object({
        reason: suggestionRejectionReason.optional(),
        suggestions: z
          .array(
            z.object({
              suggestionId: uuidSchema,
              itemIds: z.array(uuidSchema).min(1).max(MAX_VISIBLE_REJECT_ITEMS),
            }),
          )
          .min(1)
          .max(200),
      })
      .refine(
        (data) =>
          data.suggestions.reduce((sum, suggestion) => sum + suggestion.itemIds.length, 0) <=
          MAX_VISIBLE_REJECT_ITEMS,
      )
      .safeParse(input);
    if (!parsed.success) return { error: 'Invalid suggestion items' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      const itemIds = [
        ...new Set(parsed.data.suggestions.flatMap((suggestion) => suggestion.itemIds)),
      ];
      const results: boolean[] = [];
      await itemIds.reduce<Promise<void>>(
        (previousResults, itemId) =>
          previousResults.then((settledResults) =>
            r.scope.suggestions
              .rejectSuggestionItem(
                itemId,
                ...(parsed.data.reason ? ([parsed.data.reason] as const) : []),
              )
              .then((result) => {
                results.push(result);
                return settledResults;
              }),
          ),
        Promise.resolve(),
      );
      const failedItemIds = itemIds.filter((_, index) => results[index] === false);
      const failed = failedItemIds.length;
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      if (failed === 0) trackApprovalDecision(r, 'rejected', itemIds.length, true);
      return failed > 0
        ? { error: `${failed} item(s) failed to reject`, failedItemIds }
        : { ok: true };
    } catch (err) {
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return {
        error: publicActionError(err, {
          operation: 'reject_visible_suggestions',
          fallback: 'Failed to reject suggestions.',
        }),
      };
    }
  });
}

export async function acceptAllSuggestionAction(input: unknown): Promise<SuggestionActionState> {
  return runSentryServerAction('accept_all_suggestion', async () => {
    const parsed = z
      .object({
        suggestionId: uuidSchema,
        itemIds: z.array(uuidSchema).min(1).max(MAX_VISIBLE_ACCEPT_ITEMS).optional(),
      })
      .safeParse(input);
    if (!parsed.success) return { error: 'Invalid suggestion id' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      const result = parsed.data.itemIds
        ? await r.scope.suggestions.acceptSelected({
            suggestionId: parsed.data.suggestionId,
            itemIds: parsed.data.itemIds,
          })
        : await r.scope.suggestions.acceptAll(parsed.data.suggestionId);
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      if (result.failed === 0) trackApprovalDecision(r, 'accepted', result.accepted, true);
      return bulkAcceptanceResult(result);
    } catch (err) {
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return {
        error: publicActionError(err, {
          operation: 'accept_all_suggestions',
          fallback: 'Failed to accept suggestion.',
        }),
      };
    }
  });
}

export async function acceptVisibleSuggestionsAction(
  input: unknown,
): Promise<SuggestionActionState> {
  return runSentryServerAction('accept_visible_suggestions', async () => {
    const parsed = z
      .object({
        suggestions: z
          .array(
            z.object({
              suggestionId: uuidSchema,
              itemIds: z.array(uuidSchema).min(1).max(MAX_VISIBLE_ACCEPT_ITEMS),
            }),
          )
          .min(1)
          .max(200),
      })
      .refine(
        (data) =>
          data.suggestions.reduce((sum, suggestion) => sum + suggestion.itemIds.length, 0) <=
          MAX_VISIBLE_ACCEPT_ITEMS,
      )
      .safeParse(input);
    if (!parsed.success) return { error: 'Invalid suggestion items' };
    const r = await resolveScope();
    if (!r.ok) return { error: r.error };
    try {
      const groups = new Map<string, Set<string>>();
      for (const { suggestionId, itemIds } of parsed.data.suggestions) {
        const ids = groups.get(suggestionId) ?? new Set<string>();
        for (const id of itemIds) ids.add(id);
        groups.set(suggestionId, ids);
      }
      const bundles = Array.from(groups, ([suggestionId, ids]) => ({
        suggestionId,
        itemIds: [...ids],
      }));
      let accepted = 0;
      let merged = 0;
      const failedItemIds: string[] = [];
      const unprocessedItemIds: string[] = [];
      for (let i = 0; i < bundles.length; i += ACCEPT_BUNDLE_CONCURRENCY) {
        const batch = bundles.slice(i, i + ACCEPT_BUNDLE_CONCURRENCY);
        const results = await Promise.all(
          batch.map(async (bundle) => {
            try {
              return await r.scope.suggestions.acceptSelected(bundle);
            } catch (err) {
              publicActionError(err, {
                operation: 'accept_visible_suggestion_bundle',
                fallback: 'Failed to accept proposal bundle.',
              });
              unprocessedItemIds.push(...bundle.itemIds);
              return { accepted: 0, merged: 0, failedItemIds: [] };
            }
          }),
        );
        for (const result of results) {
          accepted += result.accepted;
          merged += result.merged;
          failedItemIds.push(...result.failedItemIds);
        }
      }
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      if (failedItemIds.length === 0 && unprocessedItemIds.length === 0) {
        trackApprovalDecision(r, 'accepted', accepted, true);
      }
      if (unprocessedItemIds.length > 0)
        return {
          error: `Couldn’t update ${unprocessedItemIds.length} ${unprocessedItemIds.length === 1 ? 'proposal' : 'proposals'}. Try again.`,
          accepted,
          merged,
          failedItemIds: [...failedItemIds, ...unprocessedItemIds],
        };
      return bulkAcceptanceResult({ accepted, merged, failedItemIds });
    } catch (err) {
      refreshMutation({ kind: 'suggestions-changed' }, 'revalidate_suggestion_surfaces');
      return {
        error: publicActionError(err, {
          operation: 'accept_visible_suggestions',
          fallback: 'Failed to accept suggestions.',
        }),
      };
    }
  });
}
