import { documentPresentation } from '@timeline/shared/documents/presentation';
import type { TeamScope } from '@timeline/shared/team-scope';

export interface TimelineCapturedFile {
  id: string;
  name: string;
  presentation: {
    displayTitle: string;
    storedName: string;
    suggestedTitle: string | null;
    isGeneratedName: boolean;
    fallbackTitle: string;
  };
  currentVersion: {
    id: string;
    version: number;
    contentType: string | null;
    processingStatus: string;
  } | null;
}

export async function listTimelineCapturedFilesByEventId(
  scope: Pick<TeamScope, 'documents'>,
  eventIds: string[],
): Promise<Record<string, TimelineCapturedFile[]>> {
  const rows = await scope.documents.listCapturedFilesForRawEvents(eventIds);
  const byEvent: Record<string, TimelineCapturedFile[]> = {};
  for (const row of rows) {
    if (!row.sourceRawEventId) continue;
    const item: TimelineCapturedFile = {
      id: row.documentId,
      name: row.documentName,
      presentation: documentPresentation({
        name: row.documentName,
        contentType: row.contentType,
        metadata:
          typeof row.documentMetadata === 'object' && row.documentMetadata !== null
            ? (row.documentMetadata as Record<string, unknown>)
            : {},
        fileKind: row.fileKind,
      }),
      currentVersion: row.versionId
        ? {
            id: row.versionId,
            version: row.version ?? 1,
            contentType: row.contentType,
            processingStatus: row.processingStatus ?? 'pending',
          }
        : null,
    };
    byEvent[row.sourceRawEventId] = [...(byEvent[row.sourceRawEventId] ?? []), item];
  }
  return byEvent;
}
