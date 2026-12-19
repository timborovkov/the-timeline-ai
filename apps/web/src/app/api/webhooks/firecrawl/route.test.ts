// Signed completion notices admit durable work; untrusted bodies cannot dispatch a crawl.
import { createHmac } from 'node:crypto';

import type * as Websites from '@timeline/shared/websites';
import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, it } from 'bun:test';

const accept = vi.fn().mockResolvedValue(undefined);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/websites'),
  async (original) => ({
    ...(await original<typeof Websites>()),
    acceptFirecrawlWebhook: accept,
  }),
  () => import('@timeline/shared/websites'),
);
const { resetEnvForTests } = await import('@timeline/shared/env');
const { POST } = await import('@/app/api/webhooks/firecrawl/route');
const { REQUEST_BODY_LIMITS } = await import('@/lib/request-body');
const backup = { ...process.env };
const secret = 'synthetic-webhook-secret';
beforeEach(() => {
  process.env.FIRECRAWL_WEBHOOK_SECRET = secret;
  resetEnvForTests();
  accept.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  process.env = { ...backup };
  resetEnvForTests();
});
function request(body: string, signature?: string) {
  return new Request('https://timeline.example/api/webhooks/firecrawl', {
    method: 'POST',
    body,
    headers: {
      'x-firecrawl-signature':
        signature ?? `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
  });
}
it('verifies exact bytes and rejects malformed signatures and bodies before dispatch', async () => {
  const body = JSON.stringify({ type: 'crawl.completed', id: 'crawl-1', success: true });
  expect((await POST(request(body, 'sha256=é'.repeat(64)))).status).toBe(401);
  expect((await POST(request(body, 'sha256=' + 'a'.repeat(64)))).status).toBe(401);
  expect((await POST(request('{'))).status).toBe(400);
  expect(accept).not.toHaveBeenCalled();
  expect((await POST(request(body))).status).toBe(204);
  expect(accept).toHaveBeenCalledWith({}, JSON.parse(body));
});
it('bounds bodies and requests redelivery when durable admission fails', async () => {
  expect((await POST(request('x'.repeat(REQUEST_BODY_LIMITS.integrationWebhook + 1)))).status).toBe(
    413,
  );
  expect(accept).not.toHaveBeenCalled();
  accept.mockRejectedValueOnce(new Error('database unavailable'));
  expect(
    (await POST(request(JSON.stringify({ type: 'crawl.completed', id: 'crawl-1' })))).status,
  ).toBe(503);
});
