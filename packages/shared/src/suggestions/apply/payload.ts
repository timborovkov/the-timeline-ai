import type { agentSuggestionItems } from '@timeline/db';

import { existingResultForItem } from '#src/suggestions/apply/results.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { normalizeLifecyclePayload } from '#src/suggestions/lifecycle-payload.js';
import {
  objectTypeForTarget,
  resolveBoardItemRefs,
  resolvePayloadMemberRefs,
} from '#src/suggestions/payload-refs.js';
import type { AutomaticApproval } from '#src/suggestions/types.js';

export type KindApplier = (
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  automatic: AutomaticApproval | null,
) => Promise<string | null>;

type PayloadApplier = (
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
  automatic: AutomaticApproval | null,
) => Promise<string | null>;

async function resolveApplyPayload(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<Record<string, unknown>> {
  const targetId = item.targetId;
  const payload = await resolveBoardItemRefs(
    ctx,
    await resolvePayloadMemberRefs(
      ctx,
      normalizeLifecyclePayload({
        ...item,
        objectType:
          item.targetKind === 'object' && item.operation !== 'create'
            ? await objectTypeForTarget(ctx, targetId)
            : null,
      }),
      {
        requireUnique:
          (item.targetKind === 'object' || item.targetKind === 'task') &&
          item.operation === 'update',
      },
    ),
    { requireUnique: true },
  );

  return payload;
}

/** Reuses a result an earlier attempt already applied before resolving payload references. */
export function withResolvedPayload(apply: PayloadApplier): KindApplier {
  return async (ctx, item, automatic) => {
    const existingResultId = await existingResultForItem(ctx, item);
    if (existingResultId) return existingResultId;
    return apply(ctx, item, await resolveApplyPayload(ctx, item), automatic);
  };
}
