import { z } from 'zod';

import { defineAgentTool } from '#src/agent/tools/define.js';
import { UUID_RE } from '#src/identifiers.js';
import { PIN_TARGET_KINDS } from '#src/pins/index.js';

const pinTargetRefSchema = z.object({
  kind: z.enum(PIN_TARGET_KINDS),
  key: z.string().trim().min(1).max(500),
});
const listPinsInputSchema = z.object({
  kinds: z.array(z.enum(PIN_TARGET_KINDS)).max(PIN_TARGET_KINDS.length).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z.string().max(1000).optional(),
});
const movePinInputSchema = z
  .object({
    pinId: z.string().regex(UUID_RE),
    placement: z.enum(['top', 'bottom', 'before', 'after']),
    relativePinId: z.string().regex(UUID_RE).optional(),
  })
  .refine(
    (input) =>
      (input.placement === 'top' || input.placement === 'bottom') !== Boolean(input.relativePinId),
    { message: 'before/after require relativePinId; top/bottom do not accept it' },
  );

export const pinsTools = [
  defineAgentTool({
    name: 'list_pins',
    capability: 'pin_read',
    description:
      "List the current user's visible personal pinned workspace items in their saved order. Use this when the user asks what they have pinned or wants to refer to their pinned workspace.",
    inputSchema: listPinsInputSchema,
    groups: ['pins'],
    run: async ({ scope }, input) => {
      const page = await scope.pins.list({
        ...(input.kinds ? { kinds: input.kinds } : {}),
        ...(input.limit ? { limit: input.limit } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
      });
      return {
        count: page.items.length,
        next_cursor: page.nextCursor,
        items: page.items.map((item) => ({
          pin_id: item.pinId,
          target: item.target,
          title: item.title,
          subtitle: item.subtitle ?? null,
          href: item.href,
          status: item.status ?? null,
          pinned_at: item.pinnedAt,
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'pin_item',
    capability: 'pin_mutation',
    description:
      'Pin one personal workspace item. Use only when the user explicitly asks to pin or save that exact item. Resolve the item first; never invent a target key. This reversible personal preference does not require approval.',
    inputSchema: pinTargetRefSchema,
    groups: ['pins'],
    run: async ({ scope }, input) => {
      const item = await scope.pins.pin(input);
      return {
        ok: true,
        pin_id: item.pinId,
        target: item.target,
        href: item.href,
        message: `Pinned ${item.title}.`,
      };
    },
  }),
  defineAgentTool({
    name: 'unpin_item',
    capability: 'pin_mutation',
    description:
      'Unpin one personal workspace item. Use only when the user explicitly asks to unpin that exact item. Prefer a target returned by list_pins. This reversible personal preference does not require approval.',
    inputSchema: pinTargetRefSchema,
    groups: ['pins'],
    run: async ({ scope }, input) => {
      const current = await scope.pins.resolveTarget(input);
      const removed = await scope.pins.unpin(input);
      return {
        ok: true,
        removed,
        message: current ? `Unpinned ${current.title}.` : 'Item unpinned.',
      };
    },
  }),
  defineAgentTool({
    name: 'move_pin',
    capability: 'pin_mutation',
    description:
      'Reorder one personal pin after the user explicitly asks. Use pin IDs returned by list_pins. For before/after, relativePinId is required.',
    inputSchema: movePinInputSchema,
    groups: ['pins'],
    run: async ({ scope }, input) => {
      const current = await scope.pins.resolvePin(input.pinId);
      if (!current) {
        return { ok: false, message: 'Pinned item or position was not found.' };
      }
      const moveInput = {
        pinId: input.pinId,
        ...(input.placement === 'top' || input.placement === 'bottom'
          ? { edge: input.placement }
          : input.placement === 'before'
            ? { beforePinId: input.relativePinId }
            : { afterPinId: input.relativePinId }),
      } as Parameters<typeof scope.pins.move>[0];
      const moved = await scope.pins.move(moveInput);
      return {
        ok: moved,
        message: moved
          ? `Moved ${current.title}.`
          : `Could not move ${current.title}; the requested position was not found.`,
      };
    },
  }),
];
