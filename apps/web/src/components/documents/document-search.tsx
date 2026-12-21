'use client';

import { FileText, Search, SearchX } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useId, useRef, useState } from 'react';

import { plainExcerpt } from '@/components/documents/plain-excerpt';
import { InfiniteScroll } from '@/components/collections/infinite-scroll';
import { VirtualList } from '@/components/collections/virtual-list';
import { EmptyState } from '@/components/empty-state';
import { InlineError } from '@/components/inline-error';
import { Button } from '@/components/ui/button';
import { useDocumentSearchQuery } from '@/hooks/use-paginated-queries';
import { ApiResponseError } from '@/lib/api-response';
import { searchErrorMessage } from '@/lib/ux-errors';

/**
 * Content search band for the Documents library. While a query is active the
 * results replace `children` (the folder browser) so the two lists never stack.
 */
export function DocumentSearch({
  actions,
  children,
}: {
  actions?: ReactNode;
  children?: ReactNode;
} = {}) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const search = useDocumentSearchQuery(query);
  const hits = search.data?.pages.flatMap((page) => page.items) ?? [];
  const hasInitialSearchError = query.length > 0 && search.isError && hits.length === 0;
  const hasNoMatches = query.length > 0 && search.isSuccess && hits.length === 0;
  const searchAnnouncement = documentSearchAnnouncement(
    query,
    search,
    hasInitialSearchError,
    hasNoMatches,
    hits,
  );

  function submitSearch(): void {
    setQuery(draft.trim());
  }

  function clearSearch(): void {
    setDraft('');
    setQuery('');
    inputRef.current?.focus();
  }

  return (
    <div className="min-w-0">
      <div
        data-slot="collection-band"
        className="flex min-h-12 min-w-0 flex-wrap items-center gap-2 border-b border-border px-2 py-1.5 sm:px-3"
      >
        <search className="relative block min-w-48 flex-1 sm:max-w-md">
          <label className="sr-only" htmlFor={inputId}>
            Search document content
          </label>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-dim"
          />
          <input
            ref={inputRef}
            id={inputId}
            type="search"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submitSearch();
              if (event.key === 'Escape' && (draft || query)) clearSearch();
            }}
            placeholder="Search inside documents"
            className="h-9 w-full rounded-sm border border-transparent bg-surface pl-8 pr-20 text-base placeholder:text-fg-dim hover:border-border focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40 sm:text-sm"
          />
          <button
            type="button"
            onClick={submitSearch}
            disabled={!draft.trim() || search.isFetching}
            className="absolute right-1 top-1/2 h-7 -translate-y-1/2 rounded-sm px-2 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50 disabled:opacity-40"
          >
            {search.isFetching ? 'Searching' : 'Search'}
          </button>
        </search>
        {actions ? <div className="ml-auto flex min-h-9 items-center gap-1">{actions}</div> : null}
      </div>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {searchAnnouncement}
      </p>
      {query ? (
        <DocumentSearchResults
          hasInitialSearchError={hasInitialSearchError}
          search={search}
          hasNoMatches={hasNoMatches}
          query={query}
          clearSearch={clearSearch}
          hits={hits}
        />
      ) : (
        children
      )}
    </div>
  );
}

function documentSearchAnnouncement(
  query: string,
  search: ReturnType<typeof useDocumentSearchQuery>,
  hasInitialSearchError: boolean,
  hasNoMatches: boolean,
  hits: NonNullable<ReturnType<typeof useDocumentSearchQuery>['data']>['pages'][number]['items'],
) {
  return !query
    ? ''
    : search.isFetching
      ? `Searching documents for ${query}`
      : hasInitialSearchError
        ? ''
        : hasNoMatches
          ? `No matches for ${query}`
          : `${String(hits.length)} document ${hits.length === 1 ? 'match' : 'matches'} for ${query}`;
}

function DocumentSearchResults({
  hasInitialSearchError,
  search,
  hasNoMatches,
  query,
  clearSearch,
  hits,
}: {
  hasInitialSearchError: boolean;
  search: ReturnType<typeof useDocumentSearchQuery>;
  hasNoMatches: boolean;
  query: string;
  clearSearch: () => void;
  hits: NonNullable<ReturnType<typeof useDocumentSearchQuery>['data']>['pages'][number]['items'];
}) {
  const error = search.error;
  const errorDetails = error instanceof Error ? error.message : undefined;
  const errorCode = (error instanceof ApiResponseError ? error.code : null) ?? errorDetails;
  return (
    <div>
      {hasInitialSearchError ? (
        <div className="px-2 py-3 sm:px-3">
          <InlineError
            message={searchErrorMessage(errorCode)}
            details={errorDetails}
            onRetry={() => {
              void search.refetch();
            }}
            retrying={search.isFetching}
            retryLabel="Retry search"
          />
        </div>
      ) : hasNoMatches ? (
        <EmptyState
          icon={SearchX}
          size="inset"
          title={`No matches for “${query}”`}
          body="Try a different phrase, or clear the search to return to the document browser."
        >
          <Button type="button" variant="outline" size="sm" onClick={clearSearch}>
            Clear search
          </Button>
        </EmptyState>
      ) : (
        <>
          <VirtualList
            items={hits}
            getItemKey={(hit) => hit.documentChunkId}
            estimateSize={88}
            renderItem={(hit) => (
              <Link
                href={`/app/documents/${hit.documentId}?version=${String(hit.version)}#chunk-${hit.documentChunkId}`}
                className="flex gap-3 border-b border-border/80 px-2 py-3 text-sm transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-signal/50 sm:px-3"
              >
                <FileText aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-fg-dim" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-fg [overflow-wrap:anywhere]">
                    {hit.documentDisplayTitle}
                  </span>
                  <span className="mt-1 line-clamp-2 block leading-5 text-fg-muted">
                    {hit.summary ?? plainExcerpt(hit.text)}
                  </span>
                  <span className="mt-1 block font-mono text-xs text-fg-dim">
                    v{String(hit.version)} · {hit.fileKind}
                    {hit.pageNumber !== null ? ` · page ${String(hit.pageNumber)}` : ''}
                  </span>
                </span>
              </Link>
            )}
          />
          <InfiniteScroll
            hasMore={search.hasNextPage}
            loading={search.isFetchingNextPage}
            error={search.isFetchNextPageError ? 'Could not load more documents.' : null}
            onLoadMore={() => {
              void search.fetchNextPage();
            }}
            boundLabel="No more matching documents"
          />
        </>
      )}
    </div>
  );
}
