import { createHmac } from 'node:crypto';

import { expect, vi } from '@timeline/test-support';
import { afterEach, it } from 'bun:test';

const recipient = vi.fn().mockResolvedValue([]);
const record = vi.fn().mockResolvedValue({ deliveryId: 'receipt' });
const enqueue = vi.fn().mockResolvedValue(undefined);
await vi.mock(
  import.meta.resolve('@timeline/shared/integrations'),
  async () => ({
    ...(await import('@timeline/shared/integrations')),
    notionWebhookRecipients: recipient,
    recordWebhookDeliveryTargets: record,
  }),
  () => import('@timeline/shared/integrations'),
);
await vi.mock(
  import.meta.resolve('@/lib/queue'),
  () => ({ requireRedisQueue: () => Promise.resolve({ enqueueWebhookDeliveryJob: enqueue }) }),
  () => import('@/lib/queue'),
);
const { resetEnvForTests } = await import('@timeline/shared/env');
const { POST } = await import('./route.js');
const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
  resetEnvForTests();
  vi.clearAllMocks();
});
const secret = 'synthetic-signing-key';
function request(body: string, signature?: string, configuredSecret: string | null = secret) {
  if (configuredSecret) process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN = configuredSecret;
  else delete process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN;
  resetEnvForTests();
  return new Request('https://example.test/api/webhooks/notion', {
    method: 'POST',
    body,
    headers: signature ? { 'X-Notion-Signature': signature } : {},
  });
}
it('verifies the exact delivery bytes and queues only a content-free wakeup', async () => {
  const id = crypto.randomUUID(),
    page = crypto.randomUUID(),
    bot = crypto.randomUUID(),
    workspace = crypto.randomUUID();
  const payload = JSON.stringify(
    {
      id,
      workspace_id: workspace,
      accessible_by: [{ type: 'bot', id: bot }],
      entity: { type: 'comment', id: crypto.randomUUID() },
      type: 'comment.updated',
      data: { page_id: page },
      workspace_name: 'private label',
    },
    null,
    2,
  );
  const signature = 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
  expect((await POST(request(payload + ' ', signature))).status).toBe(401);
  expect((await POST(request(payload))).status).toBe(401);
  expect(record).not.toHaveBeenCalled();
  expect((await POST(request(payload, signature))).status).toBe(204);
  expect(record.mock.calls[0]?.[1]).toMatchObject({
    dedupKey: id,
    payload: {
      eventId: id,
      workspaceId: workspace,
      externalId: page,
      resourceType: 'notion.changed_page',
    },
  });
  expect(JSON.stringify(record.mock.calls[0]?.[1])).not.toContain('private label');
  expect(enqueue).toHaveBeenCalledWith({ deliveryId: 'receipt' });
});
it('requires a configured signing key even when a request supplies its own token', async () => {
  const body = JSON.stringify({ verification_token: secret });
  const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  expect((await POST(request(body))).status).toBe(401);
  expect((await POST(request(body, signature, null))).status).toBe(503);
  expect((await POST(request(body, signature, 'different-configured-key'))).status).toBe(401);
  expect(record).not.toHaveBeenCalled();
  expect(enqueue).not.toHaveBeenCalled();
});
