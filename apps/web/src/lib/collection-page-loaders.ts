import { pageWindow } from '@timeline/shared/pagination';
import type { withTeam } from '@timeline/shared/team-scope';

import { MEETINGS_PAGE_SIZE, SUGGESTIONS_PAGE_SIZE } from '@/lib/collection-page-sizes';
import { isActionableSuggestionStatus } from '@/lib/suggestion-status';
import { serializeSuggestionBundle } from '@/lib/suggestions';

// First pages (server components) and load-more actions read through these so both
// return the same rows, order and DTO shape.

type TeamScope = ReturnType<typeof withTeam>;

export async function loadMeetingCapturesPage(scope: TeamScope, cursor: string | null) {
  const rows = await scope.meetings.listMeetings({ limit: MEETINGS_PAGE_SIZE + 1, cursor });
  const page = pageWindow(rows, MEETINGS_PAGE_SIZE, (row) => ({
    at: row.createdAt.toISOString(),
    id: row.id,
  }));
  const pinState = await scope.pins.isPinnedMany(
    page.items.map((meeting) => ({ kind: 'meeting' as const, key: meeting.id })),
  );
  return {
    meetings: page.items.map((meeting) => ({
      id: meeting.id,
      title: meeting.title,
      platform: meeting.platform,
      status: meeting.status,
      createdAt: meeting.createdAt.toISOString(),
      scheduledStartAt: meeting.scheduledStartAt?.toISOString() ?? null,
      pinned: pinState[`meeting:${meeting.id}`] ?? false,
    })),
    nextCursor: page.nextCursor,
  };
}

export const APPROVAL_STATUS_FILTERS = ['pending', 'failed', 'resolved', 'all'] as const;
export type ApprovalStatusFilter = (typeof APPROVAL_STATUS_FILTERS)[number];

type SuggestionBundleRow = Parameters<typeof serializeSuggestionBundle>[0];

function visibleApprovalBundles(
  rows: SuggestionBundleRow[],
  status: ApprovalStatusFilter,
  boardId?: string,
) {
  return rows.flatMap((bundle) => {
    const items = bundle.items.filter((item) => {
      if (boardId && item.proposedPayload.boardId !== boardId) return false;
      if (status === 'pending') return item.status === 'pending';
      if (status === 'failed') return item.status === 'failed';
      if (status === 'resolved') return !isActionableSuggestionStatus(item.status);
      return item.status !== 'failed';
    });
    return items.length > 0 ? [serializeSuggestionBundle({ ...bundle, items })] : [];
  });
}

export async function loadApprovalsPage(
  scope: TeamScope,
  input: {
    status: ApprovalStatusFilter;
    cursor: string | null;
    boardId?: string | undefined;
    projectId?: string | undefined;
    decisionOnly?: boolean | undefined;
    itemIds?: string[] | undefined;
  },
) {
  const rows = await scope.suggestions.withCalendarResolutionHints(
    await scope.suggestions.listSuggestions({
      status: input.status,
      boardId: input.boardId,
      projectId: input.projectId,
      decisionOnly: input.decisionOnly,
      itemIds: input.itemIds,
      limit: SUGGESTIONS_PAGE_SIZE + 1,
      cursor: input.cursor,
    }),
  );
  const page = pageWindow(rows, SUGGESTIONS_PAGE_SIZE, (row) => ({
    at: row.createdAt.toISOString(),
    id: row.id,
  }));
  return {
    suggestions: visibleApprovalBundles(page.items, input.status, input.boardId),
    nextCursor: page.nextCursor,
  };
}
