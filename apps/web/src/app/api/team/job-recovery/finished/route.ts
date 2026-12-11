import { NextResponse } from 'next/server';

import { withRouteScope } from '@/lib/route-scope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const got = await withRouteScope({ role: 'admin' });
  if (got instanceof Response) return got;
  const { scope } = got;
  const url = new URL(req.url);
  const offset = finiteNumber(url.searchParams.get('offset'), 0);
  const limit = finiteNumber(url.searchParams.get('limit'), 20);
  const page = await scope.jobRecovery.listFinishedJobs({ offset, limit });
  return NextResponse.json({
    items: page.items.map((item) => ({
      ...item,
      processedAt: item.processedAt?.toISOString() ?? null,
      finishedAt: item.finishedAt.toISOString(),
    })),
    nextOffset: page.nextOffset,
  });
}

function finiteNumber(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
