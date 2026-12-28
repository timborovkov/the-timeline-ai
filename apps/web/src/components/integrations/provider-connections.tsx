'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_GITHUB_HISTORY_DAYS } from '@timeline/shared/integrations/github-history';
import {
  supportsTeamHistory,
  usesApiKeyAuthentication,
} from '@timeline/shared/integrations/provider-descriptors';
import { nativeProviderLabel } from '@timeline/shared/integrations/provider-labels';
import { ChevronRight, ExternalLink, Plug, Search } from 'lucide-react';
import { useRouter } from 'next/navigation';
import {
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { toast } from 'sonner';

import { EmptyState } from '@/components/empty-state';
import { InlineError } from '@/components/inline-error';
import { GoogleDriveConnectDisclosure } from '@/components/integrations/google-drive-connect-disclosure';
import { GranolaConnect } from '@/components/integrations/granola-connect';
import { GranolaSharing } from '@/components/integrations/granola-sharing';
import {
  type ObjectSearchResponse,
  visibleObjectSearchResultsForQuery,
} from '@/components/objects/object-search-results';
import { RelativeTimestamp } from '@/components/relative-timestamp';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { ItemActionGroup, ItemOverflowMenu } from '@/components/ui/item-actions';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';
import { readJson } from '@/lib/api-response';
import { isGoogleDriveProviderId } from '@/lib/google-drive-limited-use';
import { notifyAction } from '@/lib/notify';
import { queryKeys } from '@/lib/query-keys';
import { groupResourcesByKind, shareDisplayName } from '@/lib/resource-labels';
import { connectionErrorMessage } from '@/lib/ux-errors';

interface ProviderResource {
  kind: string;
  externalId: string;
  label: string;
  searchText?: string;
}

interface ResourceShare {
  id: string;
  providerConnectionId: string;
  resourceKind: string;
  externalId: string;
  externalLabel: string | null;
  revokedAt: string | null;
}

interface ProviderConnection {
  id: string;
  provider: string;
  displayName: string;
  lastError: string | null;
  lastConnectedAt: string;
}

interface ConnectionResourcesPayload {
  resources?: ProviderResource[];
  shares?: ResourceShare[];
  error?: string;
}

type SourcePickerAction =
  | { type: 'query'; query: string }
  | { type: 'toggle'; key: string; currentSelected: Set<string> }
  | { type: 'busy'; busy: 'save' | 'delete' | 'reconnect' | null }
  | { type: 'error'; error: string | null }
  | { type: 'openDeleteConfirmation' }
  | { type: 'closeDeleteConfirmation' }
  | { type: 'resetSelection' };

interface SourcePickerState {
  selectedOverride: Set<string> | null;
  query: string;
  busy: 'save' | 'delete' | 'reconnect' | null;
  error: string | null;
  confirmDelete: boolean;
}

const initialSourcePickerState: SourcePickerState = {
  selectedOverride: null,
  query: '',
  busy: null,
  error: null,
  confirmDelete: false,
};

const emptyResources: ProviderResource[] = [];
const emptyShares: ResourceShare[] = [];

const providerSourceHints: Partial<
  Record<
    string,
    {
      body: string;
      detail?: string;
      link?: { href: string; label: string };
    }
  >
> = {
  github: {
    body: 'Choose individual repositories for a fixed list, or choose a GitHub organization to include all repos your GitHub account can access there.',
    detail:
      'Missing an organization? GitHub may require org owner approval or SAML authorization before it appears here.',
    link: { href: 'https://github.com/settings/applications', label: 'GitHub access' },
  },
  monday: {
    body: 'Choose Monday.com boards to capture items, updates, columns, and subitems together. Classic “Subitems of …” helper boards stay hidden because the parent board already imports them. Choose WorkDocs when docs should become cited timeline evidence too.',
  },
  slack: {
    body: 'Choose the Slack channels whose messages, threads, files, reactions, and edits should become cited timeline events.',
  },
  sentry: {
    body: 'Choose individual Sentry projects for a fixed list, or choose an organization to include all projects your Sentry account can access there.',
  },
  google_drive: {
    body: 'Choose My Drive, a folder, a shared drive, or specific Docs, Sheets, Slides, PDFs, or Word files. Timeline captures only those selections.',
  },
};

function resourceKey(resource: Pick<ProviderResource, 'kind' | 'externalId'>) {
  return `${resource.kind}\x00${resource.externalId}`;
}

function shareKey(share: Pick<ResourceShare, 'resourceKind' | 'externalId'>) {
  return `${share.resourceKind}\x00${share.externalId}`;
}

function sourcePickerReducer(
  state: SourcePickerState,
  action: SourcePickerAction,
): SourcePickerState {
  switch (action.type) {
    case 'query':
      return { ...state, query: action.query };
    case 'toggle': {
      const next = new Set(action.currentSelected);
      if (next.has(action.key)) next.delete(action.key);
      else next.add(action.key);
      return { ...state, selectedOverride: next };
    }
    case 'busy':
      return { ...state, busy: action.busy };
    case 'error':
      return { ...state, error: action.error };
    case 'openDeleteConfirmation':
      return { ...state, confirmDelete: true };
    case 'closeDeleteConfirmation':
      return { ...state, confirmDelete: false };
    case 'resetSelection':
      return { ...state, selectedOverride: null };
  }
}

export function PersonalConnectionsUi({
  connections,
  connectProviderHref = '#connect-provider',
  compact = false,
  connectControl,
  onShared,
}: {
  connections: ProviderConnection[];
  connectProviderHref?: string;
  compact?: boolean;
  connectControl?: ReactNode;
  onShared?: (id: string, keys: string[]) => void;
}) {
  if (connections.length === 0) {
    return (
      <div className="space-y-3">
        {compact ? null : <PersonalConnectionFlow />}
        <EmptyState
          icon={Plug}
          size={compact ? 'compact' : undefined}
          title="No provider accounts yet"
          body="Connect an account to choose the sources this team may use."
        >
          {connectControl ?? (
            <Button asChild size="sm">
              <a href={connectProviderHref}>Connect a provider account</a>
            </Button>
          )}
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {compact ? null : <PersonalConnectionFlow />}
      {compact && connectControl ? <div className="flex justify-end">{connectControl}</div> : null}
      {connections.map((connection) => (
        <ConnectionSources
          onShared={onShared}
          compact={compact}
          connection={connection}
          key={connection.id}
        />
      ))}
    </div>
  );
}

function PersonalConnectionFlow() {
  return (
    <div className="space-y-3 py-3 text-sm">
      <div className="grid gap-2 md:grid-cols-3">
        <div>
          <p className="font-medium text-fg">1. Provider account</p>
          <p className="mt-1 text-fg-muted">Your provider authorization belongs to you.</p>
        </div>
        <div>
          <p className="font-medium text-fg">2. Shared sources</p>
          <p className="mt-1 text-fg-muted">
            Pick the boards, repos, projects, or channels this team may use.
          </p>
        </div>
        <div>
          <p className="font-medium text-fg">3. Team sync</p>
          <p className="mt-1 text-fg-muted">
            A team admin chooses which shared sources become timeline evidence.
          </p>
        </div>
      </div>
    </div>
  );
}

function TeamSyncFlow({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="rounded-sm border border-border bg-surface-2 px-3 py-2 text-sm text-fg-muted">
      {isAdmin
        ? 'Shared sources are not syncing yet. Select the sources this team should import, then activate team sync.'
        : 'Shared sources are not syncing yet. A team admin chooses which shared sources this team imports.'}
    </div>
  );
}

function TeamSyncStatus({
  selectedSize,
  hasActiveSources,
}: {
  selectedSize: number;
  hasActiveSources: boolean;
}) {
  if (selectedSize === 0) {
    return (
      <span className="text-xs text-fg-muted sm:text-right">
        {hasActiveSources ? 'Save to stop syncing' : 'Shared, not syncing'}
      </span>
    );
  }
  return (
    <span className="text-xs text-fg-muted sm:text-right">
      {String(selectedSize)} source{selectedSize === 1 ? '' : 's'} selected for team sync
    </span>
  );
}

function TeamConnectionRoleLine({ ownerLabel }: { ownerLabel: string }) {
  return (
    <p className="mt-0.5 truncate text-xs text-fg-muted">Provider account owner: {ownerLabel}</p>
  );
}

function PersonalConnectionRoleLine({ lastConnectedAt }: { lastConnectedAt: string }) {
  return (
    <p className="mt-0.5 truncate text-xs text-fg-muted">
      <RelativeTimestamp prefix="Connected" value={lastConnectedAt} />
    </p>
  );
}

function ProviderAccountHint({ provider }: { provider: string }) {
  if (provider !== 'monday') return null;
  return (
    <p className="rounded-sm border border-border bg-surface-2 px-2 py-1.5 text-xs text-fg-muted">
      To add another Monday.com account, start Connect account again and choose a different account
      in Monday.com before approving.
    </p>
  );
}

function PersonalConnectionHeader({ connection }: { connection: ProviderConnection }) {
  return (
    <div className="min-w-0">
      <p className="break-words text-sm font-medium">{connection.displayName}</p>
      <PersonalConnectionRoleLine lastConnectedAt={connection.lastConnectedAt} />
    </div>
  );
}

function TeamConnectionHeader({ connection }: { connection: TeamShareRow['connection'] }) {
  return (
    <div className="min-w-0">
      <p className="break-words text-sm font-medium">{connection.displayName}</p>
      <TeamConnectionRoleLine ownerLabel={connection.ownerLabel} />
    </div>
  );
}

function PersonalConnectionToolbar({
  busy,
  isSourcesLoading,
  hasSourceLoadError,
  confirmingDeletion,
  deleteButtonRef,
  onSave,
  onDelete,
  onReconnect,
}: {
  busy: SourcePickerState['busy'];
  isSourcesLoading: boolean;
  hasSourceLoadError: boolean;
  confirmingDeletion: boolean;
  deleteButtonRef: React.RefObject<HTMLButtonElement | null>;
  onSave: () => void;
  onDelete: () => void;
  onReconnect?: () => void;
}) {
  const canSave = !isSourcesLoading && !hasSourceLoadError;
  return (
    <ItemActionGroup label="Actions for this provider account" className="shrink-0">
      <Button
        size="sm"
        variant="outline"
        className="min-h-9"
        disabled={busy !== null || !canSave}
        onClick={onSave}
      >
        {busy === 'save' ? 'Saving' : 'Save sharing'}
      </Button>
      <ItemOverflowMenu targetLabel="this provider account" triggerRef={deleteButtonRef}>
        {onReconnect && (
          <DropdownMenuItem disabled={busy !== null} onSelect={onReconnect}>
            Reconnect account
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={busy !== null || confirmingDeletion}
          className="text-destructive focus:text-destructive"
          onSelect={onDelete}
        >
          Delete account
        </DropdownMenuItem>
      </ItemOverflowMenu>
    </ItemActionGroup>
  );
}

async function deleteProviderAccount(connection: ProviderConnection) {
  return notifyAction({
    id: `connection:${connection.id}:delete`,
    loading: 'Deleting provider account…',
    success: 'Provider account deleted',
    error: 'Couldn’t delete provider account',
    run: async () => {
      try {
        const res = await fetch(`/api/connections/${connection.id}`, { method: 'DELETE' });
        const result = await readJson<{ cleanupPending?: boolean }>(res, { emptyValue: {} });
        if (result.cleanupPending)
          toast.warning(
            'Capture stopped. Remove the remaining Timeline webhooks in Granola’s webhook settings.',
            { duration: 20000 },
          );
        return { ok: true };
      } catch {
        return { error: 'failed' };
      }
    },
  });
}

async function reconnectProviderAccount(connection: ProviderConnection) {
  return notifyAction({
    id: `connection:${connection.id}:reconnect`,
    loading: 'Opening sign-in…',
    success: 'Opening sign-in',
    error: 'Couldn’t start reconnection',
    run: async () => {
      const res = await fetch(`/api/integrations/${connection.provider}/start`, {
        method: 'POST',
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        return { error: data.error ?? connectionErrorMessage(data.error, res.status) };
      }
      window.location.href = data.url;
      return { ok: true };
    },
  });
}

/** Drive runs `search` itself, so a request waits for typing to pause and the last results stay up. */
function useConnectionResources(connectionId: string, search: string, driveParentId: string) {
  const typedQuery = search.length >= 2 ? search : undefined;
  const [settledQuery, setSettledQuery] = useState<string>();
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettledQuery(typedQuery);
    }, 250);
    return () => {
      clearTimeout(timer);
    };
  }, [typedQuery]);
  // Clearing the search returns to the folder at once; only typing waits.
  const driveQuery = typedQuery && settledQuery;
  const { data, error, isLoading, isFetching, isPlaceholderData, refetch } =
    useQuery<ConnectionResourcesPayload>({
      queryKey: queryKeys.providerConnectionResources(connectionId, {
        ...(driveQuery ? { query: driveQuery } : driveParentId ? { parentId: driveParentId } : {}),
      }),
      placeholderData: (previous) => (driveQuery ? previous : undefined),
      queryFn: async ({ signal }) => {
        const params = new URLSearchParams();
        if (driveQuery) params.set('query', driveQuery);
        else if (driveParentId) params.set('parentId', driveParentId);
        const suffix = params.size > 0 ? `?${params.toString()}` : '';
        const res = await fetch(`/api/connections/${connectionId}/resources${suffix}`, { signal });
        return readJson<ConnectionResourcesPayload>(res);
      },
    });
  const searching = typedQuery !== driveQuery || isPlaceholderData;
  return { data, error, isLoading, isFetching, searching, refetch };
}

function ConnectionSources({
  onShared,
  connection,
  compact = false,
}: {
  connection: ProviderConnection;
  onShared?: (id: string, keys: string[]) => void;
  compact?: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(sourcePickerReducer, initialSourcePickerState);
  const [driveParentId, setDriveParentId] = useState('');
  const [driveCrumbs, setDriveCrumbs] = useState([{ id: '', label: 'Google Drive' }]);
  const [granolaOpen, setGranolaOpen] = useState(false);
  const [granolaSharingOpen, setGranolaSharingOpen] = useState(false);
  const [driveDisclosureOpen, setDriveDisclosureOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputId = useId();
  const deleteConfirmationId = useId();
  const isDrive = connection.provider === 'google_drive';
  const {
    data,
    error: queryError,
    isLoading,
    isFetching,
    searching,
    refetch,
  } = useConnectionResources(connection.id, isDrive ? state.query.trim() : '', driveParentId);

  const resources = data?.resources ?? emptyResources;
  const shares = data?.shares ?? emptyShares;
  const knownResourcesRef = useRef(new Map<string, ProviderResource>());
  for (const resource of resources) {
    knownResourcesRef.current.set(resourceKey(resource), resource);
  }
  const resourceByKey = useMemo(() => {
    return new Map(resources.map((resource) => [resourceKey(resource), resource]));
  }, [resources]);
  const savedSelected = useMemo(() => {
    const next = new Set<string>();
    for (const share of shares) {
      const key = shareKey(share);
      const isMissingMondayBoard =
        connection.provider === 'monday' &&
        share.resourceKind === 'monday.board' &&
        !resourceByKey.has(key);
      if (!share.revokedAt && !isMissingMondayBoard) {
        next.add(key);
      }
    }
    return next;
  }, [connection.provider, resourceByKey, shares]);
  const selected = state.selectedOverride ?? savedSelected;
  const sourceLoadError = queryError instanceof Error ? queryError.message : null;
  const error = sourceLoadError;
  const query = state.query;

  const activeShareByKey = useMemo(() => {
    const next = new Map<string, ResourceShare>();
    for (const share of shares) {
      const key = shareKey(share);
      const isMissingMondayBoard =
        connection.provider === 'monday' &&
        share.resourceKind === 'monday.board' &&
        !resourceByKey.has(key);
      if (!share.revokedAt && !isMissingMondayBoard) {
        next.set(key, share);
      }
    }
    return next;
  }, [connection.provider, resourceByKey, shares]);
  const selectableResources = useMemo(() => {
    const hiddenSelectedResources: ProviderResource[] = [];
    for (const key of selected) {
      if (resourceByKey.has(key)) continue;
      const resource =
        knownResourcesRef.current.get(key) ?? activeShareToResource(activeShareByKey.get(key));
      if (resource) hiddenSelectedResources.push(resource);
    }
    return [...resources, ...hiddenSelectedResources];
  }, [activeShareByKey, resourceByKey, resources, selected]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return selectableResources;
    return selectableResources.filter(
      (resource) =>
        resource.label.toLowerCase().includes(q) ||
        resource.externalId.toLowerCase().includes(q) ||
        (resource.searchText?.toLowerCase().includes(q) ?? false) ||
        matchesResourceKind(resource.kind, q),
    );
  }, [query, selectableResources]);

  const grouped = useMemo(() => groupResourcesByKind(filtered), [filtered]);
  const hasSearchQuery = Boolean(query.trim());
  const showEmptyResult = !isLoading && !searching && !queryError && grouped.length === 0;

  function clearSearch() {
    dispatch({ type: 'query', query: '' });
    searchInputRef.current?.focus();
  }

  async function retrySourceLoad() {
    dispatch({ type: 'error', error: null });
    await refetch();
  }

  function toggle(resource: ProviderResource) {
    knownResourcesRef.current.set(resourceKey(resource), resource);
    dispatch({ type: 'toggle', key: resourceKey(resource), currentSelected: selected });
  }

  async function save(captureHistory?: '30_days' | 'new_only') {
    dispatch({ type: 'busy', busy: 'save' });
    dispatch({ type: 'error', error: null });
    const chosen = selectableResources.filter((resource) => selected.has(resourceKey(resource)));
    const result = await notifyAction({
      id: `connection:${connection.id}:save`,
      loading: 'Saving sources…',
      success: 'Sources saved',
      error: 'Couldn’t save sources',
      run: async () => {
        try {
          const res = await fetch(`/api/connections/${connection.id}/resources`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              ...(captureHistory ? { granolaConsent: true, captureHistory } : {}),
              resources: chosen.map((resource) => ({
                kind: resource.kind,
                externalId: resource.externalId,
                label: resource.label,
              })),
            }),
          });
          if (!res.ok) await readJson(res);
          await queryClient.invalidateQueries({
            queryKey: queryKeys.providerConnectionResourcesPrefix(connection.id),
          });
          return { ok: true };
        } catch {
          return { error: 'failed' };
        }
      },
    });
    dispatch({ type: 'busy', busy: null });
    if (result.error) return;
    onShared?.(
      connection.id,
      [...selected].filter((key) => !savedSelected.has(key)),
    );
    dispatch({ type: 'resetSelection' });
    router.refresh();
  }

  async function deleteConnection() {
    dispatch({ type: 'busy', busy: 'delete' });
    const result = await deleteProviderAccount(connection);
    dispatch({ type: 'busy', busy: null });
    if (!result.error) router.refresh();
  }

  async function reconnect() {
    dispatch({ type: 'busy', busy: 'reconnect' });
    await reconnectProviderAccount(connection);
    dispatch({ type: 'busy', busy: null });
  }

  return (
    <>
      <ConnectionSourcesPanel
        compact={compact}
        connection={connection}
        selected={selected}
        query={query}
        searchInputId={searchInputId}
        searchInputRef={searchInputRef}
        deleteConfirmationId={deleteConfirmationId}
        deleteButtonRef={deleteButtonRef}
        busy={state.busy}
        confirmDelete={state.confirmDelete}
        error={error}
        sourceLoadError={sourceLoadError}
        picker={{
          isLoading,
          showLoading: isLoading || (searching && grouped.length === 0),
          isFetching,
          showEmptyResult,
          hasSearchQuery,
        }}
        grouped={grouped}
        driveBrowse={
          isDrive
            ? {
                crumbs: driveCrumbs,
                onOpenFolder: (resource) => {
                  setDriveParentId(resource.externalId);
                  setDriveCrumbs((current) => [
                    ...current,
                    { id: resource.externalId, label: resource.label },
                  ]);
                  dispatch({ type: 'query', query: '' });
                },
                onCrumb: (id) => {
                  if (!id) {
                    setDriveParentId('');
                    setDriveCrumbs([{ id: '', label: 'Google Drive' }]);
                    return;
                  }
                  setDriveCrumbs((current) => {
                    const index = current.findIndex((crumb) => crumb.id === id);
                    return index >= 0 ? current.slice(0, index + 1) : current;
                  });
                  setDriveParentId(id);
                },
              }
            : null
        }
        onQueryChange={(nextQuery) => {
          dispatch({ type: 'query', query: nextQuery });
        }}
        onSave={() => {
          if (connection.provider === 'granola' && selected.size) setGranolaSharingOpen(true);
          else void save();
        }}
        onDelete={() => {
          dispatch({ type: 'openDeleteConfirmation' });
        }}
        onConfirmDelete={() => void deleteConnection()}
        onCancelDelete={() => {
          dispatch({ type: 'closeDeleteConfirmation' });
          deleteButtonRef.current?.focus();
        }}
        onReconnect={() => {
          if (connection.provider === 'granola') {
            setGranolaOpen(true);
            return;
          }
          if (isGoogleDriveProviderId(connection.provider)) {
            setDriveDisclosureOpen(true);
            return;
          }
          void reconnect();
        }}
        onRetry={() => {
          void retrySourceLoad();
        }}
        onToggle={toggle}
        onClearSearch={clearSearch}
      />
      <GranolaConnect
        open={granolaOpen}
        onOpenChange={setGranolaOpen}
        connectionId={connection.id}
        onConnected={() => {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.providerConnectionResourcesPrefix(connection.id),
          });
        }}
      />
      <GranolaSharing
        open={granolaSharingOpen}
        onOpenChange={setGranolaSharingOpen}
        folders={[...selected].map(
          (key) =>
            knownResourcesRef.current.get(key)?.label ??
            activeShareByKey.get(key)?.externalLabel ??
            key,
        )}
        onConfirm={(history) => {
          setGranolaSharingOpen(false);
          void save(history);
        }}
      />
      <GoogleDriveConnectDisclosure
        open={driveDisclosureOpen}
        onOpenChange={setDriveDisclosureOpen}
        pending={state.busy === 'reconnect'}
        onContinue={() => {
          setDriveDisclosureOpen(false);
          void reconnect();
        }}
      />
    </>
  );
}

function ConnectionSourcesPanel({
  compact = false,
  connection,
  selected,
  query,
  searchInputId,
  searchInputRef,
  deleteConfirmationId,
  deleteButtonRef,
  busy,
  confirmDelete,
  error,
  sourceLoadError,
  picker,
  grouped,
  driveBrowse,
  onQueryChange,
  onSave,
  onDelete,
  onConfirmDelete,
  onCancelDelete,
  onReconnect,
  onRetry,
  onToggle,
  onClearSearch,
}: {
  compact?: boolean;
  connection: ProviderConnection;
  selected: Set<string>;
  query: string;
  searchInputId: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  deleteConfirmationId: string;
  deleteButtonRef: RefObject<HTMLButtonElement | null>;
  busy: SourcePickerState['busy'];
  confirmDelete: boolean;
  error: string | null;
  sourceLoadError: string | null;
  picker: {
    isLoading: boolean;
    showLoading: boolean;
    isFetching: boolean;
    showEmptyResult: boolean;
    hasSearchQuery: boolean;
  };
  grouped: ReturnType<typeof groupResourcesByKind>;
  driveBrowse: {
    crumbs: { id: string; label: string }[];
    onOpenFolder: (resource: ProviderResource) => void;
    onCrumb: (id: string) => void;
  } | null;
  onQueryChange: (query: string) => void;
  onSave: () => void;
  onDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
  onReconnect: () => void;
  onRetry: () => void;
  onToggle: (resource: ProviderResource) => void;
  onClearSearch: () => void;
}) {
  return (
    <section
      className="rounded-md border border-border"
      aria-label={`${nativeProviderLabel(connection.provider)} account ${connection.displayName}`}
    >
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <PersonalConnectionHeader connection={connection} />
        </div>
        <ConnectionReconnectControls
          apiKey={usesApiKeyAuthentication(connection.provider)}
          lastError={connection.lastError}
          busy={busy}
          onReconnect={onReconnect}
        />
        <SharedSourceCount
          selectedSize={selected.size}
          isLoading={picker.isLoading}
          sourceLoadError={sourceLoadError}
        />
        <PersonalConnectionToolbar
          onReconnect={
            connection.lastError || usesApiKeyAuthentication(connection.provider)
              ? undefined
              : onReconnect
          }
          busy={busy}
          isSourcesLoading={picker.isLoading}
          hasSourceLoadError={Boolean(sourceLoadError)}
          confirmingDeletion={confirmDelete}
          deleteButtonRef={deleteButtonRef}
          onSave={onSave}
          onDelete={onDelete}
        />
      </div>
      {confirmDelete ? (
        <ProviderAccountDeleteConfirmation
          id={deleteConfirmationId}
          busy={busy}
          onConfirm={onConfirmDelete}
          onCancel={onCancelDelete}
        />
      ) : null}
      <div className="space-y-2.5 border-t border-border px-3 py-3">
        {compact && providerSourceHints[connection.provider] ? (
          <details className="text-sm text-fg-muted">
            <summary className="cursor-pointer">Sharing guidance</summary>
            <div className="mt-2 space-y-2">
              <ProviderAccountHint provider={connection.provider} />
              <ProviderSourceHint provider={connection.provider} />
            </div>
          </details>
        ) : (
          <>
            <ProviderAccountHint provider={connection.provider} />
            <ProviderSourceHint provider={connection.provider} />
          </>
        )}
        <SourceSearchField
          id={searchInputId}
          inputRef={searchInputRef}
          query={query}
          onQueryChange={onQueryChange}
        />
        {error ? (
          <InlineError
            message={connectionErrorMessage(error)}
            details={error}
            onRetry={onRetry}
            retryLabel="Retry loading sources"
            retrying={picker.isFetching}
          />
        ) : null}
        {picker.showLoading ? <SourcePickerLoading /> : null}
        <SourceResourcePicker
          provider={connection.provider}
          grouped={grouped}
          selected={selected}
          driveBrowse={driveBrowse}
          onToggle={onToggle}
        />
        {picker.showEmptyResult ? (
          <SourcePickerEmptyState
            query={query}
            hasSearchQuery={picker.hasSearchQuery}
            onClearSearch={onClearSearch}
          />
        ) : null}
      </div>
    </section>
  );
}

function ConnectionReconnectControls({
  apiKey,
  lastError,
  busy,
  onReconnect,
}: {
  apiKey: boolean;
  lastError: string | null;
  busy: SourcePickerState['busy'];
  onReconnect: () => void;
}) {
  if (!lastError && !apiKey) return null;
  return (
    <>
      {lastError ? (
        <span className="rounded-sm border border-destructive/40 px-1.5 py-0.5 text-xs text-destructive">
          Needs reconnect
        </span>
      ) : null}
      <Button size="sm" variant="outline" disabled={busy !== null} onClick={onReconnect}>
        {apiKey ? 'Replace key' : busy === 'reconnect' ? 'Redirecting…' : 'Reconnect'}
      </Button>
    </>
  );
}

function SharedSourceCount({
  selectedSize,
  isLoading,
  sourceLoadError,
}: {
  selectedSize: number;
  isLoading: boolean;
  sourceLoadError: string | null;
}) {
  const label = isLoading
    ? 'Loading sources'
    : sourceLoadError
      ? 'Unable to load sources'
      : `${String(selectedSize)} source${selectedSize === 1 ? '' : 's'} shared`;
  return <p className="text-xs text-fg-muted">{label}</p>;
}

function ProviderAccountDeleteConfirmation({
  id,
  busy,
  onConfirm,
  onCancel,
}: {
  id: string;
  busy: SourcePickerState['busy'];
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <section
      id={id}
      aria-label="Confirm provider account deletion"
      className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
    >
      <p role="status" className="notice-badge">
        Deleting this provider account stops team sync that depends on it.
      </p>
      <Button size="sm" variant="destructive" disabled={busy !== null} onClick={onConfirm}>
        {busy === 'delete' ? 'Deleting' : 'Delete provider account'}
      </Button>
      <Button size="sm" variant="outline" disabled={busy !== null} onClick={onCancel}>
        Cancel
      </Button>
    </section>
  );
}

function SourceSearchField({
  id,
  inputRef,
  query,
  onQueryChange,
}: {
  id: string;
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (query: string) => void;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-fg">
        Search sources
      </label>
      <Input
        ref={inputRef}
        id={id}
        className="text-base sm:text-sm"
        placeholder="Search by name or type"
        value={query}
        onChange={(event) => {
          onQueryChange(event.currentTarget.value);
        }}
      />
    </div>
  );
}

function DriveFolderBreadcrumb({
  crumbs,
  onCrumb,
}: {
  crumbs: { id: string; label: string }[];
  onCrumb: (id: string) => void;
}) {
  return (
    <nav aria-label="Google Drive folders" className="flex flex-wrap items-center gap-1 text-xs">
      {crumbs.map((crumb, index) => (
        <span key={crumb.id || 'drive-root'} className="inline-flex items-center gap-1">
          {index > 0 ? <ChevronRight aria-hidden="true" className="size-3 text-fg-muted" /> : null}
          <button
            type="button"
            className="text-signal hover:underline"
            onClick={() => {
              onCrumb(crumb.id);
            }}
          >
            {crumb.label}
          </button>
        </span>
      ))}
    </nav>
  );
}

function SourceResourcePicker({
  provider,
  grouped,
  selected,
  driveBrowse,
  onToggle,
}: {
  provider: string;
  grouped: ReturnType<typeof groupResourcesByKind>;
  selected: Set<string>;
  driveBrowse: {
    crumbs: { id: string; label: string }[];
    onOpenFolder: (resource: ProviderResource) => void;
    onCrumb: (id: string) => void;
  } | null;
  onToggle: (resource: ProviderResource) => void;
}) {
  return (
    <div className="space-y-3" data-slot="provider-resource-picker" data-provider={provider}>
      {driveBrowse ? (
        <DriveFolderBreadcrumb crumbs={driveBrowse.crumbs} onCrumb={driveBrowse.onCrumb} />
      ) : null}
      {grouped.map((group) => (
        <ResourceGroup
          key={group.kind}
          title={group.label}
          description={resourceKindDescription(group.kind)}
          resources={group.resources}
          selected={selected}
          onToggle={onToggle}
          onOpen={
            driveBrowse && (group.kind === 'drive.folder' || group.kind === 'drive.shared_drive')
              ? driveBrowse.onOpenFolder
              : undefined
          }
        />
      ))}
    </div>
  );
}

function SourcePickerLoading() {
  return (
    <div aria-busy="true" aria-label="Loading provider sources" className="space-y-2">
      <p role="status" className="sr-only">
        Loading provider sources
      </p>
      <div aria-hidden="true" className="rounded-sm border border-border p-2">
        <Skeleton className="h-4 w-2/5" />
        <Skeleton className="mt-2 h-10 w-full" />
        <Skeleton className="mt-2 h-10 w-full" />
      </div>
    </div>
  );
}

function SourcePickerEmptyState({
  query,
  hasSearchQuery,
  onClearSearch,
}: {
  query: string;
  hasSearchQuery: boolean;
  onClearSearch: () => void;
}) {
  if (hasSearchQuery) {
    return (
      <EmptyState
        icon={Search}
        size="compact"
        title={`No sources match “${query.trim()}”`}
        body="Clear the search to see every shareable source on this account."
      >
        <Button size="sm" variant="outline" onClick={onClearSearch}>
          Clear search
        </Button>
      </EmptyState>
    );
  }

  return (
    <EmptyState
      icon={Plug}
      size="compact"
      title="No shareable sources found"
      body="This provider account does not currently expose any sources you can share with this team."
    />
  );
}

function ProviderSourceHint({ provider }: { provider: string }) {
  const hint = providerSourceHints[provider];
  if (!hint) return null;
  return (
    <div className="space-y-1 text-sm text-fg-muted">
      <p>{hint.body}</p>
      {hint.detail ? <p>{hint.detail}</p> : null}
      {hint.link ? (
        <a
          className="inline-flex items-center gap-1 text-xs text-signal hover:underline"
          href={hint.link.href}
          target="_blank"
          rel="noreferrer"
        >
          {hint.link.label}
          <ExternalLink aria-hidden="true" className="size-3" />
        </a>
      ) : null}
    </div>
  );
}

function ResourceGroup({
  title,
  description,
  resources,
  selected,
  onToggle,
  onOpen,
}: {
  title: string;
  description: string;
  resources: ProviderResource[];
  selected: Set<string>;
  onToggle: (resource: ProviderResource) => void;
  onOpen?: (resource: ProviderResource) => void;
}) {
  if (resources.length === 0) return null;
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-medium">{title}</h4>
      <p className="text-xs text-fg-muted">{description}</p>
      <div className="max-h-72 overflow-auto">
        {resources.map((resource) => {
          const key = `${resource.kind}\x00${resource.externalId}`;
          return (
            <div
              key={key}
              className="flex items-start gap-2 border-t border-border py-1.5 text-sm first:border-t-0"
            >
              <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={selected.has(key)}
                  className="mt-0.5 size-4 shrink-0 rounded-sm border-input accent-signal"
                  onChange={() => {
                    onToggle(resource);
                  }}
                />
                <span className="min-w-0 flex-1">
                  <span className="block break-words">{resource.label}</span>
                </span>
              </label>
              {onOpen ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0"
                  onClick={() => {
                    onOpen(resource);
                  }}
                >
                  Open
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function resourceKindDescription(kind: string): string {
  switch (kind) {
    case 'drive.folder':
      return 'Folder';
    case 'drive.file':
      return 'File';
    case 'drive.shared_drive':
      return 'Shared drive';
    case 'monday.board':
      return 'Board items, updates, columns, and subitems';
    case 'monday.doc':
      return 'WorkDoc pages imported as cited documents';
    case 'github.org':
      return 'All accessible repositories in this organization';
    case 'github.repo':
      return 'Repository activity and changes';
    case 'linear.team':
      return 'Team issues, projects, comments, and workflow changes';
    case 'slack.channel':
      return 'Channel messages, threads, files, reactions, and edits';
    case 'sentry.org':
      return 'All accessible projects in this organization';
    case 'sentry.project':
      return 'Project issues, resolutions, and releases';
    default:
      return 'Selected provider source';
  }
}

function resourceKindSearchText(kind: string): string {
  return resourceKindDescription(kind).toLowerCase();
}

function activeShareToResource(share: ResourceShare | undefined): ProviderResource | null {
  if (!share) return null;
  return {
    kind: share.resourceKind,
    externalId: share.externalId,
    label: shareDisplayName(share),
  };
}

interface TeamShareRow {
  historyDays?: number | undefined;
  share: ResourceShare;
  connection: ProviderConnection & { ownerLabel: string; ownerUserId: string };
  sourceLink?: {
    integrationId: string;
    selectionId: string;
    linkedObjectId: string | null;
  };
}

function sourceKey(share: Pick<ResourceShare, 'resourceKind' | 'externalId'>) {
  return `${share.resourceKind}\x00${share.externalId}`;
}

function buildSelectedByConnection(
  rows: TeamShareRow[],
  activeShareIdSet: Set<string>,
  choices: Record<string, boolean>,
  suggestions?: Record<string, Set<string>>,
) {
  const initial: Record<string, Set<string>> = {};
  for (const row of rows) {
    const selected = (initial[row.connection.id] ??= new Set<string>());
    const suggested =
      !row.share.revokedAt && suggestions?.[row.connection.id]?.has(shareKey(row.share));
    if (choices[row.share.id] ?? (activeShareIdSet.has(row.share.id) || suggested))
      selected.add(row.share.id);
  }
  return initial;
}

export function TeamSourcesUi({
  rows,
  activeShareIds,
  isAdmin,
  compact = false,
  suggestions,
  onSaved,
}: {
  rows: TeamShareRow[];
  activeShareIds: string[];
  isAdmin: boolean;
  compact?: boolean;
  suggestions?: Record<string, Set<string>>;
  onSaved?: (id: string) => void;
}) {
  const router = useRouter();
  const activeShareIdSet = useMemo(() => new Set(activeShareIds), [activeShareIds]);
  const activeSourceOwners = useMemo(() => {
    const owners = new Map<string, string>();
    for (const row of rows) {
      if (activeShareIdSet.has(row.share.id)) {
        owners.set(sourceKey(row.share), row.connection.id);
      }
    }
    return owners;
  }, [activeShareIdSet, rows]);
  const [historyDays, setHistoryDays] = useState<Record<string, number>>({});
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const selectedByConnection = useMemo(
    () =>
      buildSelectedByConnection(rows, activeShareIdSet, choices, isAdmin ? suggestions : undefined),
    [rows, activeShareIdSet, choices, isAdmin, suggestions],
  );
  const [busy, setBusy] = useState<string | null>(null);

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={Plug}
        size={compact ? 'compact' : 'inset'}
        title="No shared provider sources yet"
        body="Connection owners can share sources from Personal connections so this team can import them."
      />
    );
  }

  const groups = new Map<string, TeamShareRow[]>();
  for (const row of rows) {
    const key = row.connection.id;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  async function activate(providerConnectionId: string) {
    setBusy(providerConnectionId);
    const outcome = { success: 'Team sync saved' };
    const result = await notifyAction({
      id: `integration:activate:${providerConnectionId}`,
      loading: 'Saving team sync…',
      get success() {
        return outcome.success;
      },
      error: 'Couldn’t save team sync',
      run: async () => {
        const res = await fetch('/api/team/integrations/activate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            providerConnectionId,
            historyDays: historyDays[providerConnectionId],
            resourceShareIds: [...(selectedByConnection[providerConnectionId] ?? new Set())],
          }),
        });
        const payload = await readJson<{
          error?: string;
          syncRequired?: boolean;
          syncQueued?: boolean;
        }>(res);
        if (payload.error) return { error: payload.error };
        outcome.success = !payload.syncRequired
          ? 'Team sync sources saved. No historical import was needed.'
          : payload.syncQueued
            ? 'Initial import queued. Older items will be available after the first sync completes.'
            : 'Sources were saved, but the initial import could not be queued. Retry team sync.';
        onSaved?.(providerConnectionId);
        setChoices((previous) => {
          const saved = new Set(
            rows
              .filter((row) => row.connection.id === providerConnectionId)
              .map((row) => row.share.id),
          );
          return Object.fromEntries(Object.entries(previous).filter(([id]) => !saved.has(id)));
        });
        return { ok: true };
      },
    });
    setBusy(null);
    if (!result.error) router.refresh();
  }

  return (
    <div className="space-y-3">
      {compact ? null : <TeamSyncFlow isAdmin={isAdmin} />}
      {[...groups.entries()].map(([connectionId, groupRows]) => {
        const connection = groupRows[0]?.connection;
        if (!connection) return null;
        const selected = selectedByConnection[connectionId] ?? new Set<string>();
        const selectedRows = groupRows.filter((row) => selected.has(row.share.id));
        const hasActiveSources = groupRows.some((row) => activeShareIdSet.has(row.share.id));
        const replacesAnotherConnection = selectedRows.some((row) => {
          const activeConnectionId = activeSourceOwners.get(sourceKey(row.share));
          return activeConnectionId !== undefined && activeConnectionId !== connectionId;
        });
        const actionLabel = replacesAnotherConnection
          ? 'Replace active import'
          : hasActiveSources
            ? 'Save team sync'
            : 'Activate team sync';
        return (
          <section key={connectionId} className="overflow-hidden rounded-md border border-border">
            <div className="grid gap-2 border-b border-border px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center">
              <TeamConnectionHeader connection={connection} />
              <TeamSyncStatus selectedSize={selected.size} hasActiveSources={hasActiveSources} />
              {isAdmin ? (
                <Button
                  size="sm"
                  className="w-full sm:w-auto"
                  disabled={busy !== null}
                  onClick={() => void activate(connectionId)}
                >
                  {busy === connectionId ? 'Saving' : actionLabel}
                </Button>
              ) : null}
            </div>
            {isAdmin && supportsTeamHistory(connection.provider) ? (
              <label className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                {connection.provider === 'github'
                  ? 'Import GitHub history'
                  : 'Import activity history'}
                <NativeSelect
                  className="w-auto"
                  value={
                    historyDays[connectionId] ??
                    groupRows[0]?.historyDays ??
                    DEFAULT_GITHUB_HISTORY_DAYS
                  }
                  disabled={busy !== null}
                  onChange={(event) => {
                    const days = Number(event.currentTarget.value);
                    setHistoryDays((current) => ({ ...current, [connectionId]: days }));
                  }}
                >
                  <option value={0}>New activity only</option>
                  <option value={7}>Past 7 days</option>
                  <option value={30}>Past 30 days</option>
                  <option value={90}>Past 90 days</option>
                  <option value={365}>Past year</option>
                  <option value={730}>Past two years</option>
                </NativeSelect>
                <span className="text-fg-muted">
                  Save a longer window to import older activity.
                </span>
              </label>
            ) : null}
            {connection.provider === 'granola' ? (
              <p className="px-3 py-2 text-sm text-fg-muted">
                Activating capture shares summaries and available transcripts with this team,
                including notes in subfolders. Separate private-note fields and attachments are
                excluded, but Granola summaries may incorporate private notes. History follows the
                connection owner’s choice; captured history is retained after disconnect.
              </p>
            ) : null}
            <div className="divide-y divide-border">
              {groupRows.map((row) => {
                const checked = selected.has(row.share.id);
                const revoked = Boolean(row.share.revokedAt);
                return (
                  <div key={row.share.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <label className="flex min-w-0 flex-1 items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 accent-signal"
                        disabled={!isAdmin || revoked || busy !== null}
                        checked={checked}
                        onChange={() => {
                          setChoices((current) => ({ ...current, [row.share.id]: !checked }));
                        }}
                      />
                      <span className="min-w-0 flex-1 break-words">
                        {shareDisplayName(row.share)}
                      </span>
                    </label>
                    {isAdmin && row.sourceLink ? (
                      <SourceObjectLinkField
                        link={row.sourceLink}
                        projectOnly={row.connection.provider === 'notion'}
                        disabled={busy !== null}
                      />
                    ) : null}
                    {revoked ? (
                      <>
                        <span className="rounded-sm border border-destructive/40 px-1.5 py-0.5 text-[10px] uppercase text-destructive">
                          Access revoked
                        </span>
                        {isAdmin ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy !== null}
                            onClick={() => {
                              setChoices((current) => ({ ...current, [row.share.id]: false }));
                            }}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function SourceObjectLinkField({
  link,
  disabled,
  projectOnly,
}: {
  link: { integrationId: string; selectionId: string; linkedObjectId: string | null };
  disabled: boolean;
  projectOnly: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const trimmed = query.trim();
  const { data } = useQuery<ObjectSearchResponse>({
    queryKey: [...queryKeys.objectSearch(trimmed, ''), projectOnly],
    enabled: trimmed.length >= 2 && !disabled && !busy,
    staleTime: 0,
    gcTime: 30_000,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ q: trimmed });
      if (projectOnly) params.set('type', 'project');
      const payload = await readJson<{
        error?: string;
        results?: ObjectSearchResponse['results'];
      }>(await fetch(`/api/objects/search?${params.toString()}`, { signal }));
      return { query: trimmed, results: payload.results };
    },
  });
  const results = visibleObjectSearchResultsForQuery(data, trimmed);

  async function save(linkedObjectId: string | null) {
    setBusy(true);
    try {
      const result = await notifyAction({
        id: `source-link:${link.selectionId}`,
        loading: 'Saving object link…',
        success: linkedObjectId ? 'Linked source' : 'Cleared source object link',
        error: 'Couldn’t update source object link',
        run: async () => {
          const res = await fetch(
            `/api/integrations/manage/${link.integrationId}/selections/${link.selectionId}`,
            {
              method: 'PATCH',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ linkedObjectId }),
            },
          );
          await readJson(res);
          return { ok: true };
        },
      });
      if (!('error' in result)) {
        setQuery('');
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="relative min-w-[12rem] max-w-xs">
      <span className="flex items-center gap-1">
        <Input
          aria-label={
            projectOnly ? 'Link page to a Timeline project' : 'Link source to a Timeline object'
          }
          className="h-8 text-xs"
          placeholder={
            link.linkedObjectId
              ? 'Linked · search to replace'
              : projectOnly
                ? 'Link project'
                : 'Link object'
          }
          value={query}
          disabled={disabled || busy}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
          }}
        />
        {link.linkedObjectId ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || busy}
            onClick={() => {
              void save(null);
            }}
          >
            Clear
          </Button>
        ) : null}
      </span>
      {results.length > 0 ? (
        <ul
          aria-label="Matching Timeline objects"
          className="absolute z-10 mt-1 max-h-40 w-full overflow-auto rounded-sm border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {results.map((result) => (
            <li key={result.id}>
              <button
                type="button"
                className="w-full rounded-sm px-2 py-1 text-left text-xs text-fg hover:bg-accent"
                disabled={disabled || busy}
                onClick={() => {
                  void save(result.id);
                }}
              >
                {result.canonicalName}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </span>
  );
}

function matchesResourceKind(kind: string, query: string): boolean {
  const searchText: string = resourceKindSearchText(kind);
  return searchText.includes(query);
}
