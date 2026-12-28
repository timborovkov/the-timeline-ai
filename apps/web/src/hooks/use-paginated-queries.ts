'use client';

import {
  hashKey,
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { ExtractedRepresentationKind } from '@timeline/db/contracts/document-kinds';
import type { ObjectDetail } from '@timeline/shared/objects/types';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { readJson } from '@/lib/api-response';
import type { DocumentListPage } from '@/lib/document-list';
import type { OnboardingChecklistView } from '@/lib/onboarding-checklist';
import { queryKeys } from '@/lib/query-keys';
import type { TimelinePage } from '@/lib/timeline-types';

function replaceFirstPage<TPage>(
  previous: InfiniteData<TPage, string | number | null> | undefined,
  initialPage: TPage,
): InfiniteData<TPage, string | number | null> {
  return {
    pages: previous ? [initialPage, ...previous.pages.slice(1)] : [initialPage],
    pageParams: previous ? [null, ...previous.pageParams.slice(1)] : [null],
  };
}

function initialInfiniteData<TPage, TParam extends string | number | null>(
  initialPage: TPage,
  initialPageParam: TParam,
): InfiniteData<TPage, TParam> {
  return { pages: [initialPage], pageParams: [initialPageParam] };
}

export function useTimelineInfiniteQuery(
  filters: {
    author?: string | null;
    from?: string | null;
    to?: string | null;
    source?: string | null;
    origin?: string | null;
    impact?: string | null;
    event?: string | null;
    moment?: string | null;
    mode?: 'moments' | 'events' | null;
  },
  initialPage: TimelinePage,
  options: { enabled?: boolean; timezone?: string } = {},
) {
  const queryClient = useQueryClient();
  const stableFilters = useMemo(
    () => ({
      author: filters.author,
      from: filters.from,
      to: filters.to,
      source: filters.source,
      origin: filters.origin,
      impact: filters.impact,
      event: filters.event,
      moment: filters.moment,
      mode: filters.mode,
    }),
    [
      filters.author,
      filters.from,
      filters.to,
      filters.source,
      filters.origin,
      filters.impact,
      filters.event,
      filters.moment,
      filters.mode,
    ],
  );
  const queryKey = useMemo(
    () => queryKeys.timeline(stableFilters, options.timezone),
    [options.timezone, stableFilters],
  );
  // The server page belongs to the filters it was rendered for. A client-side
  // view switch keeps that page, so it must never seed or replace another key.
  // The page names its own mode: after Back or Forward the client toggle can
  // disagree with the page the server sent for that address.
  const seedKey = (page: TimelinePage) =>
    page.mode && page.mode !== (stableFilters.mode ?? 'moments')
      ? queryKeys.timeline({ ...stableFilters, mode: page.mode }, options.timezone)
      : queryKey;
  const [seed, setSeed] = useState(() => ({
    page: initialPage,
    key: seedKey(initialPage),
    at: Date.now(),
  }));
  if (seed.page !== initialPage)
    setSeed({ page: initialPage, key: seedKey(initialPage), at: Date.now() });
  const seedsThisKey = hashKey(queryKey) === hashKey(seed.key);
  const firstSeed = useRef(seed);
  useEffect(() => {
    if (firstSeed.current === seed) return;
    // A fresh server render is current: store it as fresh so a remount does
    // not fetch the same page again.
    queryClient.setQueryData<InfiniteData<TimelinePage, string | null> | undefined>(
      seed.key,
      (previous) =>
        replaceFirstPage(previous, seed.page) as InfiniteData<TimelinePage, string | null>,
      { updatedAt: seed.at },
    );
  }, [queryClient, seed]);
  return useInfiniteQuery({
    queryKey,
    enabled: options.enabled ?? true,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams();
      if (stableFilters.author) params.set('author', stableFilters.author);
      if (stableFilters.from) params.set('from', stableFilters.from);
      if (stableFilters.to) params.set('to', stableFilters.to);
      if (stableFilters.source) params.set('source', stableFilters.source);
      if (stableFilters.origin) params.set('origin', stableFilters.origin);
      if (stableFilters.impact) params.set('impact', stableFilters.impact);
      if (stableFilters.event) params.set('event', stableFilters.event);
      if (stableFilters.moment) params.set('moment', stableFilters.moment);
      if (stableFilters.mode === 'events') params.set('mode', 'events');
      if (pageParam) params.set('cursor', pageParam);
      return readJson<TimelinePage>(await fetch(`/api/timeline?${params.toString()}`));
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    ...(seedsThisKey
      ? {
          initialData: initialInfiniteData(seed.page, null as string | null),
          initialDataUpdatedAt: seed.at,
        }
      : {}),
  });
}

async function fetchObjectSection(objectId: string, section: string, cursor: string | null) {
  const params = new URLSearchParams({ section });
  if (cursor) params.set('cursor', cursor);
  return readJson<{ items: unknown[]; nextCursor: string | null }>(
    await fetch(`/api/objects/${objectId}/sections?${params.toString()}`),
  );
}

export function useObjectSectionQuery(objectId: string, section: string) {
  return useInfiniteQuery({
    queryKey: queryKeys.objectSection(objectId, section),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchObjectSection(objectId, section, pageParam),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** Comments before `cursor`, the point where the object page's own list starts. Loads on request. */
export function useOlderObjectNotesQuery(objectId: string, cursor: string | null) {
  return useInfiniteQuery({
    queryKey: queryKeys.objectOlderNotes(objectId, cursor),
    enabled: false,
    initialPageParam: cursor,
    queryFn: async ({ pageParam }) => {
      const page = await fetchObjectSection(objectId, 'notes', pageParam);
      return {
        ...page,
        items: (page.items as ObjectDetail['notes']).map((note) => ({
          ...note,
          createdAt: new Date(note.createdAt),
          updatedAt: new Date(note.updatedAt),
        })),
      };
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

export function useDocumentSearchQuery(query: string, filters: Record<string, string | null> = {}) {
  return useInfiniteQuery({
    queryKey: queryKeys.documentSearch(query, filters),
    enabled: query.trim().length > 0,
    // The server owns the bounded Qdrant recovery budget.
    retry: false,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) =>
      readJson<{ items: DocumentSearchHit[]; nextOffset: number | null }>(
        await fetch('/api/documents/search', {
          method: 'POST',
          signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query, offset: pageParam, ...filters }),
        }),
      ),
    getNextPageParam: (lastPage) => lastPage.nextOffset,
  });
}

export function useDocumentListQuery(folderId: string | null, initialPage: DocumentListPage) {
  const queryClient = useQueryClient();
  const mounted = useRef(false);
  const queryKey = useMemo(() => queryKeys.documentList(folderId), [folderId]);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    queryClient.setQueryData<InfiniteData<DocumentListPage, string | null> | undefined>(
      queryKey,
      (previous) =>
        replaceFirstPage(previous, initialPage) as InfiniteData<DocumentListPage, string | null>,
    );
  }, [initialPage, queryClient, queryKey]);
  return useInfiniteQuery({
    queryKey,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams();
      if (folderId) params.set('folder', folderId);
      if (pageParam) params.set('cursor', pageParam);
      return readJson<DocumentListPage>(await fetch(`/api/documents/list?${params.toString()}`));
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialData: initialInfiniteData(initialPage, null as string | null),
  });
}

export function useJobDashboardQuery() {
  return useQuery({
    queryKey: queryKeys.jobDashboard(),
    queryFn: async () =>
      readJson<{
        updatedAt: string;
        summaries: { kind: string; label: string; needsAttention: number }[];
      }>(await fetch('/api/jobs/dashboard')),
    refetchInterval: 30_000,
  });
}

export interface FinishedJobArchivePage {
  items: {
    id: string;
    queue: string;
    name: string;
    kind: string;
    artifactKind: string | null;
    artifactId: string | null;
    label: string;
    status: 'completed' | 'failed';
    attemptsMade: number;
    processedAt: string | null;
    finishedAt: string;
    error: string | null;
    syncKind?: 'backfill' | 'incremental';
  }[];
  nextOffset: number | null;
}

export function useFinishedJobsInfiniteQuery() {
  return useInfiniteQuery({
    queryKey: queryKeys.finishedJobs(),
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ offset: String(pageParam), limit: '20' });
      return readJson<FinishedJobArchivePage>(
        await fetch(`/api/team/job-recovery/finished?${params.toString()}`),
      );
    },
    getNextPageParam: (lastPage) => lastPage.nextOffset,
    refetchInterval: 5_000,
  });
}

export function useOnboardingChecklistQuery(initialData?: OnboardingChecklistView) {
  const queryClient = useQueryClient();
  const seededServerSnapshot = useRef(false);
  useLayoutEffect(() => {
    if (initialData && !seededServerSnapshot.current) {
      queryClient.setQueryData(queryKeys.onboarding(), initialData);
      seededServerSnapshot.current = true;
    }
  }, [initialData, queryClient]);
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: queryKeys.onboarding(),
    queryFn: async () =>
      readJson<OnboardingChecklistView>(await fetch('/api/onboarding/checklist')),
    ...(initialData ? { initialData } : {}),
  });
  const mutation = useMutation({
    mutationFn: async (input: { action: 'dismiss' | 'reopen' | 'complete'; key?: string }) =>
      readJson(
        await fetch('/api/onboarding/checklist', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
        }),
      ),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.onboarding() });
      const previous = queryClient.getQueryData<OnboardingChecklistView>(queryKeys.onboarding());
      if (previous) {
        queryClient.setQueryData<typeof previous>(queryKeys.onboarding(), {
          ...previous,
          dismissed:
            input.action === 'dismiss'
              ? true
              : input.action === 'reopen'
                ? false
                : previous.dismissed,
          items:
            input.action === 'complete' && input.key
              ? previous.items.map((item) =>
                  item.key === input.key ? { ...item, completed: true } : item,
                )
              : previous.items,
        });
      }
      return { previous };
    },
    onError: (_err, _input, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.onboarding(), context.previous);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.onboarding() });
    },
  });
  return {
    data,
    isPending,
    checklistLoadFailed: isError && !data,
    retryChecklist: refetch,
    mutateChecklist: mutation.mutate,
    checklistPending: mutation.isPending,
    checklistMutationFailed: mutation.isError,
    retryChecklistMutation: () => {
      if (mutation.variables) mutation.mutate(mutation.variables);
    },
  };
}

interface DocumentSearchHit {
  documentId: string;
  documentVersionId: string;
  documentChunkId: string;
  fileKind: 'captured' | 'document';
  representationKind: ExtractedRepresentationKind;
  version: number;
  chunkIndex: number;
  pageNumber: number | null;
  text: string;
  summary: string | null;
  documentDisplayTitle: string;
  documentName: string;
  folderId: string | null;
  sourceRawEventId: string | null;
  score: number;
}
