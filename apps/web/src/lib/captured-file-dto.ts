import { VISION_BUDGET_DEFERRED } from '@timeline/shared/billing';
import type { withTeam } from '@timeline/shared/team-scope';

type CapturedFileRow = Awaited<
  ReturnType<ReturnType<typeof withTeam>['documents']['listCapturedFilesPage']>
>['items'][number];

export const CAPTURED_FILES_PAGE_SIZE = 50;

// Shared by the first page and the load-more route so appended rows match.
export function toCapturedFileDto(file: CapturedFileRow) {
  return {
    id: file.id,
    fileKind: file.fileKind,
    name: file.name,
    metadata: file.metadata,
    visibility: file.visibility,
    visibilityUserIds: file.visibilityUserIds,
    updatedAt: file.updatedAt.toISOString(),
    ownerUserId: file.ownerUserId,
    sourceRawEventId: file.sourceRawEventId,
    currentVersion: file.currentVersion
      ? {
          id: file.currentVersion.id,
          version: file.currentVersion.version,
          contentType: file.currentVersion.contentType,
          byteSize: file.currentVersion.byteSize,
          processingStatus: file.currentVersion.processingStatus,
          processingError:
            file.currentVersion.processingError === VISION_BUDGET_DEFERRED
              ? VISION_BUDGET_DEFERRED
              : null,
          createdAt: file.currentVersion.createdAt.toISOString(),
        }
      : null,
    provenance: {
      source: file.provenance.source,
      sender: file.provenance.sender ?? null,
      sourceEventId: file.provenance.sourceEventId,
      parentEventId: file.provenance.parentEventId,
      occurredAt: file.provenance.occurredAt?.toISOString() ?? null,
      summary: file.provenance.summary,
    },
    description: file.description,
    presentation: file.presentation,
  };
}
