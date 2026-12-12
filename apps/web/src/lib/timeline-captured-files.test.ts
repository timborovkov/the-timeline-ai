import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { listTimelineCapturedFilesByEventId } from '@/lib/timeline-captured-files';

const EVENT_ID = '11111111-2222-4333-8444-555555555555';

function fakeScope(rows: unknown[]) {
  return {
    documents: { listCapturedFilesForRawEvents: () => Promise.resolve(rows) },
  } as unknown as Parameters<typeof listTimelineCapturedFilesByEventId>[0];
}

describe('listTimelineCapturedFilesByEventId', () => {
  it('groups the scoped captured files under their source event', async () => {
    const scope = fakeScope([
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
    const files = await listTimelineCapturedFilesByEventId(scope, [EVENT_ID]);
    expect(files[EVENT_ID]?.map((file) => file.id)).toEqual(['doc-1']);
    expect(files[EVENT_ID]?.[0]?.currentVersion).toEqual({
      id: 'ver-1',
      version: 2,
      contentType: 'application/pdf',
      processingStatus: 'ready',
    });
  });
});
