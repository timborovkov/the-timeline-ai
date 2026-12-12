import { NextResponse } from 'next/server';
import { z } from 'zod';

import { publicApiErrorResponse } from '@/lib/public-error';
import { withRouteScope } from '@/lib/route-scope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  linkedObjectId: z.uuid().nullable(),
});

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string; selectionId: string }> },
): Promise<Response> {
  const [{ id, selectionId }, got] = await Promise.all([ctx.params, withRouteScope()]);
  if (got instanceof Response) return got;
  const parsed = bodySchema.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'bad_request', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  try {
    await got.scope.integrations.setSelectionLinkedObject(
      id,
      selectionId,
      parsed.data.linkedObjectId,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === 'Integration not found' || message === 'Selection not found') {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    if (message === 'Object not found') {
      return NextResponse.json({ error: 'object_not_found' }, { status: 400 });
    }
    return publicApiErrorResponse(err, {
      operation: 'set_selection_linked_object',
      fallbackCode: 'update_failed',
      fallbackStatus: 500,
    });
  }
  return NextResponse.json({ ok: true });
}
