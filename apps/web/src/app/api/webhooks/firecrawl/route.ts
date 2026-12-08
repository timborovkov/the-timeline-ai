import { getEnv } from '@timeline/shared/env';
import { acceptFirecrawlWebhook, verifyFirecrawlSignature } from '@timeline/shared/websites';

import { db } from '@/lib/db';
import {
  payloadTooLargeResponse,
  readCappedTextBody,
  REQUEST_BODY_LIMITS,
} from '@/lib/request-body';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const secret = getEnv().FIRECRAWL_WEBHOOK_SECRET;
  if (!secret) return new Response(null, { status: 503 });
  const capped = await readCappedTextBody(request, REQUEST_BODY_LIMITS.integrationWebhook);
  if (capped.tooLarge) return payloadTooLargeResponse();
  const body = capped.text;
  if (!verifyFirecrawlSignature(body, request.headers.get('x-firecrawl-signature'), secret))
    return new Response(null, { status: 401 });
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response(null, { status: 400 });
  }
  try {
    await acceptFirecrawlWebhook(db, payload);
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
