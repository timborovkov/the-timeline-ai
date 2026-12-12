'use client';

import type { GlobalSearchCoverage, GlobalSearchResult } from '@timeline/shared/search';
import {
  CalendarDays,
  Bot,
  CircleCheckBig,
  Clock3,
  House,
  ListTodo,
  Mail,
  PlugZap,
  Settings,
  Boxes,
  ExternalLink,
  FileText,
  LayoutDashboard,
  Loader2,
  Search,
  SquareKanban,
} from 'lucide-react';
import type { AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { useRouter } from 'next/navigation';
import { Collapsible } from 'radix-ui';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ActionDispatch, ComponentType, SetStateAction, Dispatch, SVGProps } from 'react';

import { DueDateDisplay } from '@/components/due-date-display';
import { PinOverflowMenu } from '@/components/pins/pin-overflow-menu';
import { ApiResponseError } from '@/lib/api-response';
import { isSchedulableObjectType } from '@/lib/due-dates';
import { fetchGlobalSearch } from '@/lib/global-search';
import { globalSearchCoverageText } from '@/lib/global-search-coverage';
import { cn } from '@/lib/utils';
import { searchErrorMessage } from '@/lib/ux-errors';

type Icon = ComponentType<SVGProps<SVGSVGElement>>;
interface PaletteViewState {
  loading: boolean;
  results: GlobalSearchResult[];
  warnings: string[];
  coverage: GlobalSearchCoverage;
  error: string | null;
  activeIndex: number;
}
type PaletteViewAction =
  | { type: 'search_start' }
  | {
      type: 'search_success';
      results: GlobalSearchResult[];
      warnings: string[];
      coverage: GlobalSearchCoverage;
    }
  | { type: 'search_error'; error: string }
  | { type: 'active'; value: number }
  | { type: 'reset_active' };

const GROUP_ORDER = ['Go to', 'Work', 'Timeline', 'Documents', 'Calendar', 'Other'] as const;

function paletteViewReducer(state: PaletteViewState, action: PaletteViewAction): PaletteViewState {
  if (action.type === 'search_start')
    return { ...state, loading: true, error: null, warnings: [], coverage: {} };
  if (action.type === 'search_success') {
    return {
      loading: false,
      results: action.results,
      warnings: action.warnings,
      coverage: action.coverage,
      error: null,
      activeIndex: -1,
    };
  }
  if (action.type === 'search_error') {
    return {
      loading: false,
      results: [],
      warnings: [],
      coverage: {},
      error: action.error,
      activeIndex: -1,
    };
  }
  if (action.type === 'active') return { ...state, activeIndex: action.value };
  return { ...state, activeIndex: -1 };
}

function resultGroup(result: GlobalSearchResult): (typeof GROUP_ORDER)[number] {
  if (result.kind === 'quick_link' || result.kind === 'external_link') {
    return 'Go to';
  }
  if (result.kind === 'timeline_event') return 'Timeline';
  if (result.kind === 'document_chunk') return 'Documents';
  if (result.kind === 'calendar_event') return 'Calendar';
  return 'Work';
}

function resultIcon(result: GlobalSearchResult): Icon {
  const { kind } = result;
  if (kind === 'quick_link') {
    const path = result.href.split(/[?#]/)[0];
    const destinations: Record<string, Icon> = {
      '/app': House,
      '/app/chat': Bot,
      '/app/approvals': CircleCheckBig,
      '/app/boards': SquareKanban,
      '/app/calendar': CalendarDays,
      '/app/connect-agent': Bot,
      '/app/connections/agent-tools': Bot,
      '/app/documents': FileText,
      '/app/digests': Clock3,
      '/app/timeline': Clock3,
      '/app/team': Settings,
      '/app/tasks': ListTodo,
      '/app/objects': Boxes,
      '/app/work': ListTodo,
      '/app/connections': PlugZap,
      '/app/connections/sources': Mail,
    };
    return destinations[path ?? ''] ?? LayoutDashboard;
  }
  if (kind === 'timeline_event') return Search;
  if (kind === 'document_chunk') return FileText;
  if (kind === 'calendar_event') return CalendarDays;
  if (kind === 'board') return SquareKanban;
  if (kind === 'external_link') return ExternalLink;
  return LayoutDashboard;
}

function resultKindLabel(kind: GlobalSearchResult['kind']): string {
  return kind.replace(/_/g, ' ');
}

function openResult(result: GlobalSearchResult, router: ReturnType<typeof useRouter>): void {
  if (result.externalHref) {
    window.open(result.externalHref, '_blank', 'noopener,noreferrer');
    return;
  }
  router.push(result.href);
}

interface Props {
  hint?: string;
  className?: string;
}

export function GlobalSearchPalette({ hint, className }: Props) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [view, dispatchView] = useReducer(paletteViewReducer, {
    loading: false,
    results: [],
    warnings: [],
    coverage: {},
    error: null,
    activeIndex: -1,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(true);
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      dispatchView({ type: 'search_start' });
      fetchGlobalSearch({
        query,
        mode: 'preview',
        limit: 12,
        signal: controller.signal,
      })
        .then((response) => {
          if (controller.signal.aborted) return;
          dispatchView({
            type: 'search_success',
            results: response.results,
            coverage: response.coverage ?? {},
            warnings: response.warnings.map((warning) => warning.message),
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          dispatchView({
            type: 'search_error',
            error: searchErrorMessage(
              err instanceof ApiResponseError
                ? (err.code ?? undefined)
                : err instanceof Error
                  ? err.message
                  : undefined,
            ),
          });
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, GlobalSearchResult[]>();
    for (const group of GROUP_ORDER) map.set(group, []);
    for (const result of view.results) map.get(resultGroup(result))?.push(result);
    const groups: [string, GlobalSearchResult[]][] = [];
    for (const group of GROUP_ORDER) {
      const items = map.get(group) ?? [];
      if (items.length > 0) groups.push([group, items]);
    }
    return groups;
  }, [view.results]);
  const selectableResults = useMemo(() => grouped.flatMap(([, items]) => items), [grouped]);

  const searchHref = query.trim()
    ? `/app/search?q=${encodeURIComponent(query.trim())}`
    : '/app/search';
  const selectableCount = selectableResults.length + (query.trim() ? 1 : 0);

  function submitSearch(): void {
    setOpen(false);
    router.push(searchHref);
  }

  useEffect(() => {
    if (open && view.activeIndex >= 0)
      document
        .getElementById(`global-search-result-${view.activeIndex}`)
        ?.scrollIntoView({ block: 'nearest' });
  }, [open, view.activeIndex]);

  return (
    <Collapsible.Root
      open={open}
      ref={rootRef}
      className={cn('relative min-w-0 flex-1', className)}
    >
      <div
        className={cn(
          'flex h-9 w-full max-w-xl items-center gap-2 rounded-md border border-transparent bg-surface px-3',
          'hover:bg-surface-2/70 focus-within:border-signal focus-within:bg-bg focus-within:ring-2 focus-within:ring-signal/30',
          'transition-colors',
        )}
      >
        <span
          aria-hidden="true"
          className="order-last rounded-xs border border-border bg-bg px-1.5 font-mono text-[11px] leading-5 text-fg-dim"
        >
          ⌘K
        </span>
        <Search aria-hidden="true" className="size-3.5 text-fg-dim" />
        <label htmlFor="global-search-input" className="sr-only">
          Search or jump
        </label>
        <input
          id="global-search-input"
          ref={inputRef}
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="grid"
          aria-expanded={open}
          aria-controls={open ? 'global-search-results' : undefined}
          aria-activedescendant={
            open && view.activeIndex >= 0 && view.activeIndex < selectableCount
              ? `global-search-result-${view.activeIndex}`
              : undefined
          }
          value={query}
          placeholder="Ask, jump, capture, or search…"
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-fg-dim focus:outline-none"
          onFocus={() => {
            setOpen(true);
          }}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setOpen(true);
              dispatchView({
                type: 'active',
                value: Math.min(view.activeIndex + 1, selectableCount - 1),
              });
              return;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              dispatchView({ type: 'active', value: Math.max(view.activeIndex - 1, -1) });
              return;
            }
            if (event.key === 'Escape') {
              setOpen(false);
              return;
            }
            if (event.key !== 'Enter') return;
            event.preventDefault();
            const selected =
              view.activeIndex >= 0 && view.activeIndex < selectableResults.length
                ? selectableResults[view.activeIndex]
                : null;
            if (selected) {
              setOpen(false);
              openResult(selected, router);
              return;
            }
            submitSearch();
          }}
        />
        {view.loading ? (
          <Loader2
            aria-hidden="true"
            className="size-3.5 animate-spin motion-reduce:animate-none text-fg-dim"
          />
        ) : null}
        {hint ? (
          <span
            aria-hidden="true"
            className="hidden max-w-[40%] min-w-0 truncate text-xs text-fg-dim lg:inline"
          >
            {hint}
          </span>
        ) : null}
      </div>

      <SearchPaletteResults
        view={view}
        grouped={grouped}
        selectableResults={selectableResults}
        dispatchView={dispatchView}
        setOpen={setOpen}
        router={router}
        query={query}
        submitSearch={submitSearch}
      />
    </Collapsible.Root>
  );
}

function SearchPaletteFeedback({
  view,
  query,
  hasResults,
}: {
  view: PaletteViewState;
  query: string;
  hasResults: boolean;
}) {
  let message = '';
  if (view.error) message = view.error;
  else if (view.loading && !hasResults) message = 'Searching your workspace…';
  else if (query.trim()) {
    const coverage = globalSearchCoverageText(view.coverage);
    const unavailable = Object.values(view.coverage).includes('unavailable');
    const noMatches = !hasResults && view.warnings.length === 0 && !unavailable;
    message = [coverage, ...view.warnings, noMatches ? 'No matches.' : '']
      .filter(Boolean)
      .join(' ');
  }
  if (!message) return null;

  return (
    <div role="row">
      <div role="gridcell">
        <p
          role="status"
          className={cn('px-3 py-2 text-xs', view.error ? 'text-destructive' : 'text-fg-muted')}
        >
          {message}
        </p>
      </div>
    </div>
  );
}

function SearchPaletteResults({
  view,
  grouped,
  selectableResults,
  dispatchView,
  setOpen,
  router,
  query,
  submitSearch,
}: {
  view: PaletteViewState;
  grouped: [string, GlobalSearchResult[]][];
  selectableResults: GlobalSearchResult[];
  dispatchView: ActionDispatch<[action: PaletteViewAction]>;
  setOpen: Dispatch<SetStateAction<boolean>>;
  router: AppRouterInstance;
  query: string;
  submitSearch: () => void;
}) {
  return (
    <Collapsible.Content
      data-motion="popover"
      role="grid"
      id="global-search-results"
      aria-label="Search results"
      aria-busy={view.loading}
      className="absolute left-0 top-12 z-50 w-[min(44rem,calc(100vw-3rem))] max-w-full max-h-[min(32rem,calc(100dvh-5rem))] overflow-y-auto rounded-sm border border-border bg-bg shadow-xl"
    >
      <SearchPaletteFeedback view={view} query={query} hasResults={grouped.length > 0} />
      {!view.error ? (
        <div className="py-2">
          {grouped.map(([group, items]) => (
            <div role="rowgroup" aria-label={group} key={group} className="py-1">
              <div role="row">
                <div role="columnheader" className="px-3 py-1 text-xs text-fg-dim">
                  {group}
                </div>
              </div>
              {items.map((result) => {
                const index = selectableResults.indexOf(result);
                const IconComponent = resultIcon(result);
                const quickLink = result.kind === 'quick_link';
                const objectType =
                  typeof result.metadata?.type === 'string' ? result.metadata.type : '';
                const dueAt =
                  typeof result.metadata?.dueAt === 'string' ? result.metadata.dueAt : null;
                return (
                  <div
                    role="row"
                    aria-selected={view.activeIndex === index}
                    id={`global-search-result-${index}`}
                    key={result.id}
                    className={cn(
                      'flex items-center transition-colors',
                      view.activeIndex === index ? 'bg-surface-2' : 'hover:bg-surface',
                    )}
                    onMouseEnter={() => {
                      dispatchView({ type: 'active', value: index });
                    }}
                  >
                    <div role="gridcell" className="min-w-0 flex-1">
                      <button
                        type="button"
                        className={cn(
                          'flex w-full min-w-0 items-center gap-3 px-3 text-left',
                          quickLink ? 'min-h-10 py-1.5' : 'min-h-14 py-2',
                        )}
                        onClick={() => {
                          setOpen(false);
                          openResult(result, router);
                        }}
                      >
                        <IconComponent
                          aria-hidden="true"
                          className="size-4 shrink-0 text-fg-muted"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{result.title}</span>
                          {!quickLink ? (
                            <span className="block truncate text-xs text-fg-muted">
                              {result.snippet}
                            </span>
                          ) : null}
                          {isSchedulableObjectType(objectType) ? (
                            <DueDateDisplay
                              value={dueAt}
                              variant="compact"
                              className="mt-0.5 block truncate"
                            />
                          ) : null}
                        </span>
                        {!quickLink ? (
                          <span className="shrink-0 text-xs text-fg-dim">
                            {result.externalHref ? 'new tab' : resultKindLabel(result.kind)}
                          </span>
                        ) : null}
                      </button>
                    </div>
                    {result.pinTarget ? (
                      <div role="gridcell" className="mr-2 shrink-0">
                        <PinOverflowMenu
                          target={result.pinTarget}
                          title={result.title}
                          initialPinned={result.pinned ?? false}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
      {query.trim() ? (
        <div
          role="row"
          id={`global-search-result-${selectableResults.length}`}
          aria-selected={view.activeIndex === selectableResults.length}
        >
          <div role="gridcell">
            <button
              type="button"
              className={cn(
                'mt-1 flex w-full items-center gap-3 border-t border-border px-3 py-2 text-left transition-colors',
                view.activeIndex === selectableResults.length ? 'bg-surface-2' : 'hover:bg-surface',
              )}
              onMouseEnter={() => {
                dispatchView({ type: 'active', value: selectableResults.length });
              }}
              onClick={submitSearch}
            >
              <Search aria-hidden="true" className="size-4 text-fg-muted" />
              <span className="min-w-0 flex-1 truncate text-sm">
                Search all results for <span className="font-medium">"{query.trim()}"</span>
              </span>
            </button>
          </div>
        </div>
      ) : null}
    </Collapsible.Content>
  );
}
