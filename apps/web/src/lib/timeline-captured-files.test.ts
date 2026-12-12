import type { Db } from '@timeline/db';
import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { listTimelineCapturedFilesByEventId } from '@/lib/timeline-captured-files';

const EVENT_ID = '11111111-2222-4333-8444-555555555555';

function fakeDb(rows: unknown[]) {
  const calls = { select: 0 };
  const chain = {
    from: () => chain,
    leftJoin: () => chain,
    where: () => Promise.resolve(rows),
  };
  const db = {
    select: () => {
      calls.select += 1;
      return chain;
    },
  } as unknown as Db;
  return { db, calls };
}

describe('listTimelineCapturedFilesByEventId', () => {
  it('queries captured files for standard five-group UUID event ids', async () => {
    const { db, calls } = fakeDb([
      {
        sourceRawEventId: EVENT_ID,
        documentId: 'doc-1',
        documentName: 'notes.pdf',
        documentMetadata: {},
        fileKind: 'captured',
        versionId: 'ver-1',
        version: 2,
        contentType: 'application/pdf',
        processingStatus: 'ready',
      },
    ]);
    const files = await listTimelineCapturedFilesByEventId({
      db,
      teamId: 'team',
      userId: 'user',
      eventIds: [EVENT_ID, 'not-a-uuid'],
    });
    expect(calls.select).toBe(1);
    expect(files[EVENT_ID]?.map((file) => file.id)).toEqual(['doc-1']);
    expect(files[EVENT_ID]?.[0]?.currentVersion).toEqual({
      id: 'ver-1',
      version: 2,
      contentType: 'application/pdf',
      processingStatus: 'ready',
    });
  });

  it('skips the query when no event id is a UUID', async () => {
    const { db, calls } = fakeDb([]);
    expect(
      await listTimelineCapturedFilesByEventId({ db, teamId: 't', userId: 'u', eventIds: ['x'] }),
    ).toEqual({});
    expect(calls.select).toBe(0);
  });
});
