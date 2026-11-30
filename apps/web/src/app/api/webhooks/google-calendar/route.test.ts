// Only a registered channel can wake its owner's import; DB admission survives queue outage.
import { createHash } from 'node:crypto';

import { expect, vi } from '@timeline/test-support';
import { beforeEach, it } from 'bun:test';

const lookup = vi.fn();
const notify = vi.fn();
const enqueue = vi.fn();
const withTeam = vi.fn(() => ({ calendar: { google: { notify } } }));
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: { select: () => ({ from: () => ({ where: lookup }) }) } }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({ withTeam }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/queue'),
  () => ({ getGoogleCalendarQueue: () => ({ add: enqueue }) }),
  () => import('@timeline/shared/queue'),
);
const { POST } = await import('@/app/api/webhooks/google-calendar/route');
const id = crypto.randomUUID();
const token = 'b'.repeat(64);
function request(overrides: Record<string, string> = {}) {
  return new Request('https://timeline.example/api/webhooks/google-calendar', {
    method: 'POST',
    headers: {
      'x-goog-channel-id': id,
      'x-goog-channel-token': token,
      'x-goog-resource-id': 'resource',
      'x-goog-resource-state': 'exists',
      'x-goog-message-number': '42',
      ...overrides,
    },
  });
}
beforeEach(() => {
  lookup
    .mockReset()
    .mockResolvedValue([
      {
        teamId: 'team',
        userId: 'user',
        tokenHash: createHash('sha256').update(token).digest('hex'),
      },
    ]);
  notify.mockReset().mockResolvedValue(true);
  enqueue.mockReset().mockResolvedValue(undefined);
  withTeam.mockClear();
});
it('validates notifications and resolves the recorded owner before scoped admission', async () => {
  expect((await POST(request({ 'x-goog-message-number': '-1' }))).status).toBe(400);
  expect(lookup).not.toHaveBeenCalled();
  expect((await POST(request())).status).toBe(204);
  expect(withTeam).toHaveBeenCalledWith(expect.anything(), 'team', 'user');
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({
      channelId: id,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      message: '42',
    }),
  );
  expect(enqueue).toHaveBeenCalledTimes(1);
});
it('ignores unknown or duplicate channels and keeps accepted work recoverable during queue failure', async () => {
  lookup.mockResolvedValueOnce([]);
  expect((await POST(request())).status).toBe(204);
  expect(notify).not.toHaveBeenCalled();
  notify.mockResolvedValueOnce(false);
  expect((await POST(request())).status).toBe(204);
  expect(enqueue).not.toHaveBeenCalled();
  enqueue.mockRejectedValueOnce(new Error('redis unavailable'));
  expect((await POST(request())).status).toBe(204);
  notify.mockRejectedValueOnce(new Error('database unavailable'));
  expect((await POST(request())).status).toBe(503);
});

it('rejects a wrong channel token before scoped admission or queueing', async () => {
  expect((await POST(request({ 'x-goog-channel-token': 'a'.repeat(64) }))).status).toBe(204);
  expect(withTeam).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  expect(enqueue).not.toHaveBeenCalled();
});
