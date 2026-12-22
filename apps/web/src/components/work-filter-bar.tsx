'use client';

import type * as boards from '@timeline/shared/boards';
import { TASK_CATEGORY_OPTIONS } from '@timeline/shared/task-categories/types';
import type { MemberFilterOption, WorkFilterState } from '@timeline/shared/work-filters';
import { NONE_FILTER_VALUE, UNASSIGNED_FILTER_VALUE } from '@timeline/shared/work-filters';
import { ChevronDown, Search, X } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

import { CollectionToolbar } from '@/components/collections/collection-toolbar';
import { DebouncedFilterForm } from '@/components/debounced-filter-form';
import { FilterMultiSelect } from '@/components/filter-multi-select';
import { ParamLink } from '@/components/navigation-pending';
import { useObjectSearch } from '@/hooks/use-object-search';
import { formatCollectionCount } from '@/lib/collection-count';
import { displayText } from '@/lib/display-dates';
import { cn } from '@/lib/utils';
import { hrefWithParams } from '@/lib/work-href';

interface Props {
  mode: 'tasks' | 'board' | 'objects';
  basePath: string;
  filters: WorkFilterState;
  active: boolean;
  resultCount: number;
  totalCount: number;
  hiddenParams?: Record<string, string>;
  members?: MemberFilterOption[];
  projects?: MemberFilterOption[];
  lanes?: boards.BoardLaneRow[];
  typeLabels?: Record<string, string>;
  statusOptions?: readonly string[];
  className?: string;
  viewControls?: ReactNode;
  actions?: ReactNode;
}

type DateRangeToggle =
  { state: 'auto' } | { state: 'open' } | { state: 'closed'; filterKey: string };

const EMPTY_PARAMS: Record<string, string> = {};
const EMPTY_MEMBERS: MemberFilterOption[] = [];
const EMPTY_LANES: boards.BoardLaneRow[] = [];
const EMPTY_LABELS: Record<string, string> = {};
const EMPTY_STATUS_OPTIONS: readonly string[] = [];
const COMMON_STATUS_OPTIONS = [
  'suggested',
  'proposed',
  'open',
  'active',
  'todo',
  'doing',
  'blocked',
  'pending',
  'ready',
  'done',
  'shipped',
  'cancelled',
  'archived',
] as const;

export function WorkFilterBar({
  mode,
  basePath,
  filters,
  active,
  resultCount,
  totalCount,
  hiddenParams = EMPTY_PARAMS,
  members = EMPTY_MEMBERS,
  projects = EMPTY_MEMBERS,
  lanes = EMPTY_LANES,
  typeLabels = EMPTY_LABELS,
  statusOptions = EMPTY_STATUS_OPTIONS,
  className,
  viewControls,
  actions,
}: Props) {
  const formId = useId();
  const domFormId = `work-filters-${formId.replaceAll(':', '')}`;
  const filterKey = workFilterStateKey(filters);
  const clearHref = useMemo(() => hrefWithParams(basePath, hiddenParams), [basePath, hiddenParams]);
  const hasRangeFilters = Boolean(
    filters.due === 'range' ||
    filters.dueFrom ||
    filters.dueTo ||
    filters.createdFrom ||
    filters.createdTo ||
    filters.updatedFrom ||
    filters.updatedTo,
  );
  const [dateRangeToggle, setDateRangeToggle] = useState<DateRangeToggle>({ state: 'auto' });
  const dateRangesManuallyClosed =
    dateRangeToggle.state === 'closed' && dateRangeToggle.filterKey === filterKey;
  const showDateRanges =
    dateRangeToggle.state === 'open' || (hasRangeFilters && !dateRangesManuallyClosed);
  const activeFilterEntries = workFilterEntries(filters);
  const currentParams = { ...hiddenParams, ...workFilterParams(filters) };
  const clearControl = active ? (
    <ParamLink
      href={clearHref}
      scroll={false}
      className="inline-flex min-h-9 items-center gap-1.5 rounded-sm px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50"
    >
      <X className="size-3.5" aria-hidden />
      Clear all
    </ParamLink>
  ) : null;

  return (
    <DebouncedFilterForm
      id={domFormId}
      basePath={basePath}
      preservedParams={hiddenParams}
      className={className}
    >
      <CollectionToolbar
        activeFilters={activeFilterEntries.map(([key, label]) => ({
          key,
          label,
          clear: (
            <ParamLink
              href={hrefWithParams(basePath, omitParam(currentParams, key))}
              scroll={false}
              aria-label={`Remove ${label} filter`}
              className="inline-flex size-6 items-center justify-center rounded-sm hover:bg-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50"
            >
              <X aria-hidden="true" className="size-3" />
            </ParamLink>
          ),
        }))}
      >
        <CollectionToolbar.Count>
          {formatCollectionCount({
            matching: resultCount,
            total: totalCount,
            filtered: active,
          })}
        </CollectionToolbar.Count>
        <CollectionToolbar.Search>
          <label className="relative block min-w-0">
            <span className="sr-only">Search</span>
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-dim"
              aria-hidden
            />
            <input
              key={`search:${filters.q}`}
              name="q"
              type="search"
              defaultValue={filters.q}
              placeholder={
                mode === 'board'
                  ? 'Search board items…'
                  : mode === 'tasks'
                    ? 'Search tasks…'
                    : 'Search objects…'
              }
              className="h-9 w-full rounded-sm border-0 bg-transparent py-1 pl-8 pr-2 text-sm text-fg outline-none transition-colors placeholder:text-fg-dim focus-visible:ring-2 focus-visible:ring-signal/40"
            />
          </label>
        </CollectionToolbar.Search>
        <CollectionToolbar.Filters>
          <WorkFilterFields
            mode={mode}
            filters={filters}
            filterKey={filterKey}
            formId={formId}
            domFormId={domFormId}
            lanes={lanes}
            typeLabels={typeLabels}
            statusOptions={statusOptions}
            projects={projects}
            members={members}
            showDateRanges={showDateRanges}
            hasRangeFilters={hasRangeFilters}
            onDateRangeToggle={setDateRangeToggle}
          />
        </CollectionToolbar.Filters>
        {viewControls ? <CollectionToolbar.View>{viewControls}</CollectionToolbar.View> : null}
        {actions ? <CollectionToolbar.Actions>{actions}</CollectionToolbar.Actions> : null}
        <CollectionToolbar.ClearAll>{clearControl}</CollectionToolbar.ClearAll>
      </CollectionToolbar>
    </DebouncedFilterForm>
  );
}

function WorkFilterFields({
  mode,
  filters,
  filterKey,
  formId,
  domFormId,
  lanes,
  typeLabels,
  statusOptions,
  projects,
  members,
  showDateRanges,
  hasRangeFilters,
  onDateRangeToggle,
}: {
  mode: Props['mode'];
  filters: WorkFilterState;
  filterKey: string;
  formId: string;
  domFormId: string;
  lanes: boards.BoardLaneRow[];
  typeLabels: Record<string, string>;
  statusOptions: readonly string[];
  projects: MemberFilterOption[];
  members: MemberFilterOption[];
  showDateRanges: boolean;
  hasRangeFilters: boolean;
  onDateRangeToggle: (value: DateRangeToggle) => void;
}) {
  return (
    <div key={filterKey} className="flex min-w-0 flex-wrap items-end gap-2">
      {mode === 'board' ? (
        <FilterSelect name="lane" label="Lane" defaultValue={filters.lane} form={domFormId}>
          <option value="">Any lane</option>
          <option value={NONE_FILTER_VALUE}>Unset</option>
          {lanes.map((lane) => (
            <option key={lane.id} value={lane.id}>
              {displayText(lane.name)}
            </option>
          ))}
        </FilterSelect>
      ) : null}

      {mode === 'objects' || mode === 'board' ? (
        <FilterMultiSelect
          key={`type:${filters.type}`}
          name="type"
          label={mode === 'board' ? 'Object type' : 'Type'}
          defaultValue={filters.type}
          placeholder="Any type"
          options={Object.entries(typeLabels).map(([value, label]) => ({ value, label }))}
          form={domFormId}
        />
      ) : null}

      <StatusControl
        defaultValue={filters.status}
        mode={mode}
        statusOptions={statusOptions}
        form={domFormId}
      />

      <div className="task-category-ui">
        <FilterMultiSelect
          key={`category:${filters.category}`}
          name="category"
          label="Category"
          defaultValue={filters.category}
          placeholder="Any category"
          options={[...TASK_CATEGORY_OPTIONS, { value: 'uncategorized', label: 'Uncategorized' }]}
          form={domFormId}
        />
      </div>

      <ProjectFilterControl
        key={`project:${filters.project}`}
        defaultValue={filters.project}
        projects={projects}
        form={domFormId}
      />

      {mode === 'objects' ? (
        <FilterInput
          name="stage"
          label="Stage"
          defaultValue={filters.stage}
          placeholder="Any stage"
          form={domFormId}
        />
      ) : null}

      {mode === 'objects' ? (
        <PersonSelect
          name="owner"
          label="Owner"
          defaultValue={filters.owner}
          members={members}
          form={domFormId}
        />
      ) : null}

      {mode === 'board' ? (
        <PersonSelect
          name="responsible"
          label="Responsible"
          defaultValue={filters.responsible}
          members={members}
          form={domFormId}
        />
      ) : (
        <PersonSelect
          name="assignee"
          label="Assignee"
          defaultValue={filters.assignee}
          members={members}
          form={domFormId}
        />
      )}

      {mode === 'board' ? (
        <PersonSelect
          name="assignee"
          label="Object assignee"
          defaultValue={filters.assignee}
          members={members}
          form={domFormId}
        />
      ) : null}

      <FilterSelect
        name="priority"
        label="Priority"
        defaultValue={filters.priority}
        form={domFormId}
      >
        <option value="">Any priority</option>
        <option value={NONE_FILTER_VALUE}>No priority</option>
        {[1, 2, 3, 4].map((priority) => (
          <option key={priority} value={priority}>
            P{priority}
          </option>
        ))}
      </FilterSelect>

      <FilterSelect
        name="due"
        label={mode === 'board' ? 'Board due' : 'Due'}
        defaultValue={filters.due}
        form={domFormId}
        onChange={(value) => {
          if (value === 'range') onDateRangeToggle({ state: 'open' });
        }}
      >
        <option value="">Any due date</option>
        <option value="overdue">Overdue</option>
        <option value="today">Today</option>
        <option value="next7">Next 7 days</option>
        <option value="none">No due date</option>
        <option value="range">Date range</option>
      </FilterSelect>

      <button
        type="button"
        aria-expanded={showDateRanges}
        aria-controls={`${formId}-date-ranges`}
        onClick={() => {
          onDateRangeToggle(showDateRanges ? { state: 'closed', filterKey } : { state: 'open' });
        }}
        className={cn(
          'inline-flex h-9 items-center gap-2 rounded-sm border border-border bg-surface px-3 text-xs text-fg-muted transition-colors hover:border-border-strong hover:text-fg focus-visible:border-signal/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg',
          (showDateRanges || hasRangeFilters) && 'border-border-strong text-fg',
        )}
      >
        Date ranges
        <ChevronDown
          className={cn(
            'size-3.5 text-fg-dim transition-transform',
            showDateRanges && 'rotate-180',
          )}
          aria-hidden
        />
      </button>

      {
        <WorkDateFilters
          formId={formId}
          showDateRanges={showDateRanges}
          filters={filters}
          domFormId={domFormId}
          mode={mode}
        />
      }
    </div>
  );
}

function WorkDateFilters({
  formId,
  showDateRanges,
  filters,
  domFormId,
  mode,
}: {
  formId: string;
  showDateRanges: boolean;
  filters: WorkFilterState;
  domFormId: string;
  mode: string;
}) {
  return (
    <div
      id={`${formId}-date-ranges`}
      hidden={!showDateRanges}
      className="grid min-w-full gap-2 pt-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6"
    >
      <FilterInput
        name="dueFrom"
        label="Due from"
        defaultValue={filters.dueFrom}
        type="date"
        form={domFormId}
      />
      <FilterInput
        name="dueTo"
        label="Due to"
        defaultValue={filters.dueTo}
        type="date"
        form={domFormId}
      />
      <FilterInput
        name="createdFrom"
        label={mode === 'board' ? 'Item created from' : 'Created from'}
        defaultValue={filters.createdFrom}
        type="date"
        form={domFormId}
      />
      <FilterInput
        name="createdTo"
        label={mode === 'board' ? 'Item created to' : 'Created to'}
        defaultValue={filters.createdTo}
        type="date"
        form={domFormId}
      />
      <FilterInput
        name="updatedFrom"
        label={mode === 'board' ? 'Item updated from' : 'Updated from'}
        defaultValue={filters.updatedFrom}
        type="date"
        form={domFormId}
      />
      <FilterInput
        name="updatedTo"
        label={mode === 'board' ? 'Item updated to' : 'Updated to'}
        type="date"
        defaultValue={filters.updatedTo}
        form={domFormId}
      />
    </div>
  );
}
function ProjectFilterControl({
  defaultValue,
  projects,
  form,
}: {
  defaultValue: string;
  projects: MemberFilterOption[];
  form: string;
}) {
  const { query, setQuery, options: searchResults } = useObjectSearch('project');
  const options = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const selectedIds = new Set(defaultValue.split(','));
    const byId = new Map<string, MemberFilterOption>();
    for (const project of projects) {
      if (
        normalized &&
        !selectedIds.has(project.id) &&
        !project.label.toLowerCase().includes(normalized)
      ) {
        continue;
      }
      byId.set(project.id, project);
    }
    for (const project of searchResults) byId.set(project.id, project);
    return [...byId.values()].map((project) => ({ value: project.id, label: project.label }));
  }, [defaultValue, projects, query, searchResults]);

  return (
    <FilterMultiSelect
      name="project"
      label="Project"
      defaultValue={defaultValue}
      placeholder="Any project"
      options={options}
      form={form}
      className="min-w-44"
      search={{
        value: query,
        onValueChange: setQuery,
        placeholder: 'Search projects…',
        ariaLabel: 'Search project filters',
      }}
    />
  );
}

function StatusControl({
  defaultValue,
  mode,
  statusOptions,
  form,
}: {
  defaultValue: string;
  mode: Props['mode'];
  statusOptions: readonly string[];
  form: string;
}) {
  return (
    <StatusMultiSelect
      defaultValue={defaultValue}
      mode={mode}
      options={dedupeStatusOptions(
        statusOptions.length === 0 ? COMMON_STATUS_OPTIONS : statusOptions,
      )}
      form={form}
    />
  );
}

function StatusMultiSelect({
  defaultValue,
  mode,
  options,
  form,
}: {
  defaultValue: string;
  mode: Props['mode'];
  options: readonly string[];
  form: string;
}) {
  return (
    <FilterMultiSelect
      key={`status:${defaultValue}`}
      name="status"
      label={mode === 'board' ? 'Object status' : 'Status'}
      defaultValue={normalizeStatusValue(defaultValue)}
      placeholder="Any status"
      options={options.map((status) => ({ value: status, label: status }))}
      form={form}
    />
  );
}

function dedupeStatusOptions(options: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const status of options) {
    const canonical = status === 'canceled' ? 'cancelled' : status;
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  return out;
}

function normalizeStatusValue(value: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const status of value.split(',')) {
    const canonical = status.trim() === 'canceled' ? 'cancelled' : status.trim();
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  return out.join(',');
}

function PersonSelect({
  name,
  label,
  defaultValue,
  members,
  form,
}: {
  name: string;
  label: string;
  defaultValue: string;
  members: MemberFilterOption[];
  form: string;
}) {
  return (
    <FilterMultiSelect
      key={`${name}:${defaultValue}`}
      name={name}
      label={label}
      defaultValue={defaultValue}
      placeholder="Anyone"
      options={[
        { value: UNASSIGNED_FILTER_VALUE, label: 'Unassigned' },
        ...members.map((member) => ({ value: member.id, label: member.label })),
      ]}
      form={form}
    />
  );
}

function FilterSelect({
  name,
  label,
  defaultValue,
  children,
  onChange,
  form,
}: {
  name: string;
  label: string;
  defaultValue: string;
  children: ReactNode;
  onChange?: (value: string) => void;
  form: string;
}) {
  return (
    <label className="min-w-32">
      <span className="mb-1 block text-[11px] text-fg-dim">{label}</span>
      <select
        name={name}
        form={form}
        defaultValue={defaultValue}
        onChange={(event) => onChange?.(event.currentTarget.value)}
        className="h-9 w-full rounded-sm border border-border bg-surface px-2 text-xs text-fg outline-none transition-colors focus-visible:border-signal/60 focus-visible:ring-2 focus-visible:ring-signal/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
      >
        {children}
      </select>
    </label>
  );
}

function FilterInput({
  name,
  label,
  defaultValue,
  placeholder,
  type = 'text',
  form,
}: {
  name: string;
  label: string;
  defaultValue: string;
  placeholder?: string;
  type?: 'text' | 'date';
  form: string;
}) {
  return (
    <label className={type === 'date' ? 'min-w-36' : 'min-w-32'}>
      <span className="mb-1 block text-[11px] text-fg-dim">{label}</span>
      <input
        name={name}
        form={form}
        type={type}
        defaultValue={defaultValue}
        placeholder={placeholder}
        className="h-9 w-full rounded-sm border border-border bg-surface px-2 text-xs text-fg outline-none transition-colors placeholder:text-fg-dim focus-visible:border-signal/60 focus-visible:ring-2 focus-visible:ring-signal/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
      />
    </label>
  );
}

function omitParam(params: Record<string, string>, key: string): Record<string, string> {
  const { [key]: _removed, ...rest } = params;
  return rest;
}

function workFilterParams(filters: WorkFilterState): Record<string, string> {
  return Object.fromEntries(
    Object.entries(filters).filter(([, value]) => typeof value === 'string' && value.length > 0),
  );
}

function workFilterEntries(filters: WorkFilterState): [string, string][] {
  const labels: Record<keyof WorkFilterState, string> = {
    q: 'Search',
    type: 'Type',
    status: 'Status',
    category: 'Category',
    project: 'Project',
    stage: 'Stage',
    owner: 'Owner',
    assignee: 'Assignee',
    responsible: 'Responsible',
    lane: 'Lane',
    priority: 'Priority',
    due: 'Due date',
    dueFrom: 'Due from',
    dueTo: 'Due to',
    createdFrom: 'Created from',
    createdTo: 'Created to',
    updatedFrom: 'Updated from',
    updatedTo: 'Updated to',
  };
  return Object.entries(filters).flatMap(([key, value]) =>
    key !== 'q' && typeof value === 'string' && value.length > 0
      ? [[key, labels[key as keyof WorkFilterState]]]
      : [],
  );
}

function workFilterStateKey(filters: WorkFilterState): string {
  return [
    filters.q,
    filters.type,
    filters.status,
    filters.category,
    filters.project,
    filters.stage,
    filters.owner,
    filters.assignee,
    filters.responsible,
    filters.lane,
    filters.priority,
    filters.due,
    filters.dueFrom,
    filters.dueTo,
    filters.createdFrom,
    filters.createdTo,
    filters.updatedFrom,
    filters.updatedTo,
  ].join('\0');
}
