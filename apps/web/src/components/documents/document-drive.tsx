'use client';

import { type InfiniteData, useQueryClient } from '@tanstack/react-query';
import type { EventVisibility } from '@timeline/db/contracts/workspace-access';
import {
  documentPresentation,
  truncateFilenameMiddle,
} from '@timeline/shared/documents/presentation';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleX,
  FileText,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Link2,
  Loader2,
  Lock,
  MessageCircle,
  Sparkles,
  Trash2,
  Upload,
  Users,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  type ChangeEvent,
  type Dispatch,
  type DragEvent,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  Fragment,
  useEffect,
  useId,
  useState,
  useMemo,
  useReducer,
  useRef,
  useTransition,
} from 'react';

import {
  createFolderAction,
  deleteFolderAction,
  finalizeDocumentVersionAction,
  requestDocumentUploadAction,
  suggestDocumentObjectsAction,
} from '@/app/actions/documents';
import { CollectionGroup } from '@/components/collections/collection-group';
import { CollectionRow } from '@/components/collections/collection-row';
import { CollectionStatus } from '@/components/collections/collection-status';
import { InfiniteScroll } from '@/components/collections/infinite-scroll';
import { VirtualList } from '@/components/collections/virtual-list';
import { DocumentSearch } from '@/components/documents/document-search';
import { DocumentsViewNav } from '@/components/documents/documents-view-nav';
import { EmptyState } from '@/components/empty-state';
import { EvidenceLink } from '@/components/evidence-link';
import { PageHeader } from '@/components/page-header';
import { PinnedGlyph } from '@/components/pins/pin-glyph';
import { PinMenuItem } from '@/components/pins/pin-menu-item';
import { useAppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ItemActionGroup, ItemOverflowMenu } from '@/components/ui/item-actions';
import { NativeSelect } from '@/components/ui/native-select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useRegionalFormat } from '@/components/workspace-timezone-context';
import { useDocumentListQuery } from '@/hooks/use-paginated-queries';
import { formatDisplayDate } from '@/lib/display-dates';
import type { DocumentListPage } from '@/lib/document-list';
import { notifyAction } from '@/lib/notify';
import { queryKeys } from '@/lib/query-keys';
import { formatDisplayNumber, type RegionalFormat } from '@/lib/regional-format';
import { statusLabel } from '@/lib/status-labels';
import { cn } from '@/lib/utils';

interface FolderItem {
  id: string;
  name: string;
  visibility: string;
  updatedAt: string;
  optimistic?: boolean;
}

interface DocumentItem {
  id: string;
  fileKind: 'captured' | 'document';
  name: string;
  metadata: Record<string, unknown>;
  visibility: string;
  updatedAt: string;
  ownerUserId: string | null;
  pinned: boolean;
  currentVersion: {
    id: string;
    version: number;
    byteSize: number | null;
    contentType: string | null;
    processingStatus: string;
    sourceEventId: string | null;
    createdAt: string;
  } | null;
  provenance: {
    source: string;
    sourceEventId: string | null;
    parentEventId: string | null;
    occurredAt: string | null;
    summary: string | null;
  };
  description: string | null;
  presentation: {
    displayTitle: string;
    storedName: string;
    suggestedTitle: string | null;
    isGeneratedName: boolean;
    fallbackTitle: string;
  };
  optimistic?: boolean;
}

interface Crumb {
  id: string | null;
  name: string;
}

interface Props {
  currentFolderId: string | null;
  breadcrumbs: Crumb[];
  folders: FolderItem[];
  documents: DocumentItem[];
  documentsNextCursor: string | null;
  defaultVisibility: EventVisibility;
  defaultVisibilityUserIds: string[] | null;
  members: { id: string; label: string }[];
}

type UploadPhase = 'preparing' | 'uploading' | 'finalizing' | 'failed';

interface UploadState {
  id: string;
  name: string;
  phase: UploadPhase;
  error?: string;
}

interface DriveUiState {
  uploads: readonly UploadState[];
  visibility: Props['defaultVisibility'];
  visibilityUserIds: string[];
  optimisticFolders: readonly FolderItem[];
  deletedFolderIds: ReadonlySet<string>;
}

type DriveUiAction =
  | { type: 'add-upload'; upload: UploadState }
  | { type: 'update-upload'; id: string; patch: Partial<UploadState> }
  | { type: 'clear-upload'; id: string }
  | { type: 'set-visibility'; visibility: Props['defaultVisibility'] }
  | { type: 'set-visibility-user-ids'; value: SetStateAction<string[]> }
  | { type: 'add-optimistic-folder'; folder: FolderItem }
  | { type: 'confirm-folder'; tempId: string; id: string }
  | { type: 'remove-optimistic-folder'; id: string }
  | { type: 'hide-folder'; id: string }
  | { type: 'restore-folder'; id: string };

function driveUiReducer(state: DriveUiState, action: DriveUiAction): DriveUiState {
  switch (action.type) {
    case 'add-upload':
      return { ...state, uploads: [...state.uploads, action.upload] };
    case 'update-upload':
      return {
        ...state,
        uploads: state.uploads.map((upload) =>
          upload.id === action.id ? { ...upload, ...action.patch } : upload,
        ),
      };
    case 'clear-upload':
      return { ...state, uploads: state.uploads.filter((upload) => upload.id !== action.id) };
    case 'set-visibility':
      return { ...state, visibility: action.visibility };
    case 'set-visibility-user-ids':
      return {
        ...state,
        visibilityUserIds:
          typeof action.value === 'function' ? action.value(state.visibilityUserIds) : action.value,
      };
    case 'add-optimistic-folder':
      return {
        ...state,
        optimisticFolders: [action.folder, ...state.optimisticFolders],
      };
    case 'confirm-folder':
      return {
        ...state,
        optimisticFolders: state.optimisticFolders.map((folder) =>
          folder.id === action.tempId ? { ...folder, id: action.id, optimistic: false } : folder,
        ),
      };
    case 'remove-optimistic-folder':
      return {
        ...state,
        optimisticFolders: state.optimisticFolders.filter((folder) => folder.id !== action.id),
      };
    case 'hide-folder':
      return {
        ...state,
        deletedFolderIds: new Set([...state.deletedFolderIds, action.id]),
        optimisticFolders: state.optimisticFolders.filter((folder) => folder.id !== action.id),
      };
    case 'restore-folder': {
      const deletedFolderIds = new Set(state.deletedFolderIds);
      deletedFolderIds.delete(action.id);
      return { ...state, deletedFolderIds };
    }
  }
}

function uploadStateId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function uploadPhaseLabel(upload: UploadState): string {
  if (upload.phase === 'failed') return upload.error ? `Failed: ${upload.error}` : 'Failed';
  if (upload.phase === 'preparing') return 'Preparing upload';
  if (upload.phase === 'uploading') return 'Uploading';
  return 'Finishing';
}

function driveUploadButtonLabel(activeUploads: UploadState[]): string {
  const activeUpload = activeUploads[0];
  if (activeUploads.length === 0) return 'Upload';
  if (activeUploads.length === 1) {
    return `${activeUpload ? uploadPhaseLabel(activeUpload) : 'Uploading'}...`;
  }
  return `Uploading ${String(activeUploads.length)} files...`;
}

function mergeVisibleFolders(
  folders: readonly FolderItem[],
  optimisticFolders: readonly FolderItem[],
  deletedFolderIds: ReadonlySet<string>,
): FolderItem[] {
  const serverFolderIds = new Set(folders.map((folder) => folder.id));
  const activeOptimisticFolders = optimisticFolders.filter(
    (folder) => !serverFolderIds.has(folder.id),
  );
  const merged = [...activeOptimisticFolders, ...folders];
  const byId = new Map<string, FolderItem>();
  for (const folder of merged) {
    if (!deletedFolderIds.has(folder.id) && !byId.has(folder.id)) byId.set(folder.id, folder);
  }
  return Array.from(byId.values());
}

function useDocumentDriveFileActions({
  suggestObjects,
  currentFolderId,
  visibility,
  visibilityUserIds,
  queryClient,
  router,
  dispatchDriveUi,
}: {
  suggestObjects: boolean;
  currentFolderId: string | null;
  visibility: Props['defaultVisibility'];
  visibilityUserIds: string[];
  queryClient: ReturnType<typeof useQueryClient>;
  router: ReturnType<typeof useRouter>;
  dispatchDriveUi: Dispatch<DriveUiAction>;
}) {
  const failedUploadTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = failedUploadTimers.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  function updateUpload(id: string, patch: Partial<UploadState>): void {
    dispatchDriveUi({ type: 'update-upload', id, patch });
  }

  function clearUpload(id: string): void {
    dispatchDriveUi({ type: 'clear-upload', id });
  }

  function failUpload(id: string, message: string): void {
    updateUpload(id, { phase: 'failed', error: message });
    const timer = setTimeout(() => {
      failedUploadTimers.current.delete(timer);
      clearUpload(id);
    }, 8000);
    failedUploadTimers.current.add(timer);
  }

  function addOptimisticDocument(document: DocumentItem): void {
    queryClient.setQueryData<InfiniteData<DocumentListPage, string | null> | undefined>(
      queryKeys.documentList(currentFolderId),
      (previous) => {
        if (!previous?.pages[0]) return previous;
        const first = previous.pages[0];
        if (first.items.some((item) => item.id === document.id)) return previous;
        return {
          ...previous,
          pages: [{ ...first, items: [document, ...first.items] }, ...previous.pages.slice(1)],
        };
      },
    );
  }

  function removeOptimisticDocument(documentId: string): void {
    queryClient.setQueryData<InfiniteData<DocumentListPage, string | null> | undefined>(
      queryKeys.documentList(currentFolderId),
      (previous) => {
        if (!previous) return previous;
        return {
          ...previous,
          pages: previous.pages.map((page) => ({
            ...page,
            items: page.items.filter((item) => item.id !== documentId || !item.optimistic),
          })),
        };
      },
    );
  }

  async function handleUploadFile(file: File): Promise<void> {
    const uploadId = uploadStateId();
    dispatchDriveUi({
      type: 'add-upload',
      upload: { id: uploadId, name: file.name, phase: 'preparing' },
    });
    let optimisticDocumentId: string | null = null;
    await notifyAction({
      id: `document:upload:${uploadId}`,
      loading: 'Uploading document…',
      success: `Uploaded ${file.name}`,
      error: 'Couldn’t upload document',
      run: async () => {
        try {
          const req = await requestDocumentUploadAction({
            folderId: currentFolderId,
            name: file.name,
            filename: file.name,
            contentType: file.type || 'application/octet-stream',
            visibility,
            visibilityUserIds: visibility === 'specific_users' ? visibilityUserIds : [],
          });
          if (!req.ok || !req.url || !req.versionId) {
            const message = req.error ?? 'Couldn’t upload document';
            failUpload(uploadId, message);
            return { error: message };
          }
          if (req.maxBytes && file.size > req.maxBytes) {
            const message = `File exceeds ${String(Math.round(req.maxBytes / 1024 / 1024))} MiB limit`;
            failUpload(uploadId, message);
            return { error: message };
          }
          if (req.documentId) {
            optimisticDocumentId = req.documentId;
            addOptimisticDocument({
              id: req.documentId,
              fileKind: 'document',
              name: file.name,
              metadata: {},
              visibility,
              updatedAt: new Date().toISOString(),
              ownerUserId: null,
              pinned: false,
              currentVersion: null,
              provenance: {
                source: 'manual',
                sourceEventId: null,
                parentEventId: null,
                occurredAt: null,
                summary: null,
              },
              description: null,
              presentation: documentPresentation({
                name: file.name,
                contentType: file.type || 'application/octet-stream',
                metadata: {},
                fileKind: 'document',
              }),
              optimistic: true,
            });
          }
          updateUpload(uploadId, { phase: 'uploading' });
          const put = await fetch(req.url, {
            method: 'PUT',
            body: file,
            headers: { 'Content-Type': file.type || 'application/octet-stream' },
          });
          if (!put.ok) {
            if (optimisticDocumentId) removeOptimisticDocument(optimisticDocumentId);
            const message = `Storage upload failed (${String(put.status)})`;
            failUpload(uploadId, message);
            return { error: message };
          }
          updateUpload(uploadId, { phase: 'finalizing' });
          const fin = await finalizeDocumentVersionAction({
            versionId: req.versionId,
            suggestObjects,
          });
          if (!fin.ok) {
            if (optimisticDocumentId) removeOptimisticDocument(optimisticDocumentId);
            const message = fin.error ?? 'Couldn’t finish upload';
            failUpload(uploadId, message);
            return { error: message };
          }
          clearUpload(uploadId);
          router.refresh();
          return {};
        } catch (err) {
          if (optimisticDocumentId) removeOptimisticDocument(optimisticDocumentId);
          const message =
            err instanceof TypeError
              ? 'Unable to reach document storage. Check your connection, then try again.'
              : err instanceof Error
                ? err.message
                : 'Couldn’t upload document';
          failUpload(uploadId, message);
          return { error: message };
        }
      },
    });
  }

  return { handleUploadFile };
}

export function DocumentDrive({
  currentFolderId,
  breadcrumbs,
  folders,
  documents,
  documentsNextCursor,
  defaultVisibility,
  defaultVisibilityUserIds,
  members,
}: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const dialog = useAppDialog();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [suggestObjects, setSuggestObjects] = useState(true);
  const [
    { uploads, visibility, visibilityUserIds, optimisticFolders, deletedFolderIds },
    dispatchDriveUi,
  ] = useReducer(driveUiReducer, {
    uploads: [],
    visibility: defaultVisibility,
    visibilityUserIds: defaultVisibilityUserIds ?? [],
    optimisticFolders: [],
    deletedFolderIds: new Set<string>(),
  });
  const initialDocumentPage = useMemo(
    () => ({ items: documents, nextCursor: documentsNextCursor }),
    [documents, documentsNextCursor],
  );
  const documentQuery = useDocumentListQuery(currentFolderId, initialDocumentPage);
  const visibleDocuments: DocumentItem[] = documentQuery.data.pages.flatMap((page) => page.items);
  const visibleFolders = useMemo(
    () => mergeVisibleFolders(folders, optimisticFolders, deletedFolderIds),
    [deletedFolderIds, folders, optimisticFolders],
  );
  const activeUploads = uploads.filter((upload) => upload.phase !== 'failed');
  const uploadButtonLabel = driveUploadButtonLabel(activeUploads);
  const driveActions = useDocumentDriveFileActions({
    suggestObjects,
    currentFolderId,
    visibility,
    visibilityUserIds,
    queryClient,
    router,
    dispatchDriveUi,
  });

  function onFileChange(e: ChangeEvent<HTMLInputElement>): void {
    for (const file of Array.from(e.target.files ?? [])) void driveActions.handleUploadFile(file);
    e.target.value = '';
  }

  async function onNewFolder(): Promise<void> {
    const name = await dialog.input({
      title: 'New folder',
      description: 'Create a folder in the current location.',
      inputLabel: 'Folder name',
      confirmLabel: 'Create folder',
    });
    if (!name?.trim()) return;
    const trimmedName = name.trim();
    const tempId = `optimistic-folder-${uploadStateId()}`;
    const optimisticFolder: FolderItem = {
      id: tempId,
      name: trimmedName,
      visibility,
      updatedAt: new Date().toISOString(),
      optimistic: true,
    };
    dispatchDriveUi({ type: 'add-optimistic-folder', folder: optimisticFolder });
    startTransition(async () => {
      await notifyAction({
        id: `folder:create:${tempId}`,
        loading: 'Creating folder…',
        success: 'Folder created',
        error: 'Couldn’t create folder',
        run: async () => {
          const res = await createFolderAction({
            name: trimmedName,
            parentFolderId: currentFolderId,
            visibility,
            visibilityUserIds: visibility === 'specific_users' ? visibilityUserIds : [],
          });
          if (!res.ok) {
            dispatchDriveUi({ type: 'remove-optimistic-folder', id: tempId });
            return { error: res.error ?? 'Couldn’t create folder' };
          }
          const createdId = typeof res.id === 'string' ? res.id : null;
          if (createdId) {
            dispatchDriveUi({ type: 'confirm-folder', tempId, id: createdId });
          }
          router.refresh();
          return createdId ? { id: createdId } : {};
        },
        undo: {
          run: async (result) => {
            const createdId = 'id' in result && typeof result.id === 'string' ? result.id : null;
            if (!createdId) return { error: 'Couldn’t undo' };
            dispatchDriveUi({ type: 'hide-folder', id: createdId });
            const res = await deleteFolderAction(createdId);
            if (!res.ok) {
              dispatchDriveUi({ type: 'restore-folder', id: createdId });
              return { error: res.error ?? 'Couldn’t undo' };
            }
            router.refresh();
            return {};
          },
          success: 'Folder deleted',
        },
      });
    });
  }

  async function onDeleteFolder(id: string): Promise<void> {
    const confirmed = await dialog.confirm({
      title: 'Delete folder?',
      description: 'Documents inside stay where they are.',
      confirmLabel: 'Delete folder',
      destructive: true,
    });
    if (!confirmed) return;
    dispatchDriveUi({ type: 'hide-folder', id });
    startTransition(async () => {
      const result = await notifyAction({
        id: `folder:delete:${id}`,
        loading: 'Deleting folder…',
        success: 'Folder deleted',
        error: 'Couldn’t delete folder',
        run: async () => {
          const res = await deleteFolderAction(id);
          return res.ok ? {} : { error: res.error ?? 'Couldn’t delete folder' };
        },
      });
      if (result.error) dispatchDriveUi({ type: 'restore-folder', id });
      else router.refresh();
    });
  }

  function onDrop(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    for (const file of files) void driveActions.handleUploadFile(file);
  }

  return (
    <DocumentDriveChrome
      suggestObjects={suggestObjects}
      onSuggestObjectsChange={setSuggestObjects}
      breadcrumbs={breadcrumbs}
      pending={pending}
      uploadButtonLabel={uploadButtonLabel}
      uploadDisabled={activeUploads.length > 0}
      fileInputRef={fileInputRef}
      uploads={uploads}
      visibility={visibility}
      visibilityUserIds={visibilityUserIds}
      members={members}
      folders={visibleFolders}
      documents={visibleDocuments}
      query={documentQuery}
      dialogNode={dialog.node}
      onNewFolder={onNewFolder}
      onFileChange={onFileChange}
      onVisibilityChange={(nextVisibility) => {
        dispatchDriveUi({ type: 'set-visibility', visibility: nextVisibility });
      }}
      onVisibilityUserIdsChange={(value) => {
        dispatchDriveUi({ type: 'set-visibility-user-ids', value });
      }}
      onDrop={onDrop}
      onDeleteFolder={onDeleteFolder}
    />
  );
}

function DocumentDriveChrome({
  suggestObjects,
  onSuggestObjectsChange,
  breadcrumbs,
  pending,
  uploadButtonLabel,
  uploadDisabled,
  fileInputRef,
  uploads,
  visibility,
  visibilityUserIds,
  members,
  folders,
  documents,
  query,
  dialogNode,
  onNewFolder,
  onFileChange,
  onVisibilityChange,
  onVisibilityUserIdsChange,
  onDrop,
  onDeleteFolder,
}: {
  suggestObjects: boolean;
  onSuggestObjectsChange: (enabled: boolean) => void;
  breadcrumbs: Crumb[];
  pending: boolean;
  uploadButtonLabel: string;
  uploadDisabled: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  uploads: readonly UploadState[];
  visibility: Props['defaultVisibility'];
  visibilityUserIds: string[];
  members: Props['members'];
  folders: FolderItem[];
  documents: DocumentItem[];
  query: ReturnType<typeof useDocumentListQuery>;
  dialogNode: ReactNode;
  onNewFolder: () => Promise<void>;
  onFileChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onVisibilityChange: (visibility: Props['defaultVisibility']) => void;
  onVisibilityUserIdsChange: Dispatch<SetStateAction<string[]>>;
  onDrop: (e: DragEvent<HTMLDivElement>) => void;
  onDeleteFolder: (id: string) => Promise<void>;
}) {
  return (
    <div className="space-y-4">
      <PageHeader
        variant="collection"
        title="Documents"
        subtitle="Browse files, folders, and captured knowledge."
        trailing={
          <DocumentDriveActions
            pending={pending}
            uploadButtonLabel={uploadButtonLabel}
            uploadDisabled={uploadDisabled}
            fileInputRef={fileInputRef}
            onNewFolder={onNewFolder}
            onFileChange={onFileChange}
          />
        }
      />
      <DocumentsViewNav active="library" />
      <DocumentSearch
        actions={
          <UploadSettings
            suggestObjects={suggestObjects}
            onSuggestObjectsChange={onSuggestObjectsChange}
            visibility={visibility}
            visibilityUserIds={visibilityUserIds}
            members={members}
            onVisibilityChange={onVisibilityChange}
            onVisibilityUserIdsChange={onVisibilityUserIdsChange}
          />
        }
      >
        <Breadcrumbs breadcrumbs={breadcrumbs} />
        <UploadStatusList uploads={uploads} />
        <DocumentDropZone
          folders={folders}
          documents={documents}
          query={query}
          fileInputRef={fileInputRef}
          onDrop={onDrop}
          onDeleteFolder={onDeleteFolder}
        />
      </DocumentSearch>
      {dialogNode}
    </div>
  );
}

function DocumentDriveActions({
  pending,
  uploadButtonLabel,
  uploadDisabled,
  fileInputRef,
  onNewFolder,
  onFileChange,
}: {
  pending: boolean;
  uploadButtonLabel: string;
  uploadDisabled: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onNewFolder: () => Promise<void>;
  onFileChange: (e: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          void onNewFolder();
        }}
        disabled={pending}
      >
        <FolderPlus aria-hidden="true" className="size-4" />
        New folder
      </Button>
      <Button size="sm" onClick={() => fileInputRef.current?.click()} disabled={uploadDisabled}>
        <Upload aria-hidden="true" className="size-4" />
        {uploadButtonLabel}
      </Button>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={onFileChange}
        aria-label="Upload document"
      />
    </div>
  );
}

/** Folder trail. The root view needs none: the page title already names it. */
function Breadcrumbs({ breadcrumbs }: { breadcrumbs: Crumb[] }) {
  if (breadcrumbs.length < 2) return null;
  const parent = breadcrumbs.at(-2);
  return (
    <nav
      aria-label="Document location"
      className="flex min-h-11 min-w-0 items-center gap-1 border-b border-border/80 px-2 text-sm sm:px-3"
    >
      {parent ? (
        <Link
          href={parent.id ? `/app/documents?folder=${parent.id}` : '/app/documents'}
          aria-label={`Up to ${parent.name}`}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-fg-dim hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
        </Link>
      ) : null}
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1">
        {breadcrumbs.map((c, i) => (
          <li key={c.id ?? 'root'} className="flex min-w-0 items-center gap-1">
            {i > 0 ? (
              <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-fg-dim" />
            ) : null}
            {i === breadcrumbs.length - 1 ? (
              <span
                aria-current="page"
                className="inline-flex min-w-0 items-center gap-1.5 font-medium text-fg [overflow-wrap:anywhere]"
              >
                <FolderOpen aria-hidden="true" className="size-4 shrink-0 text-fg-dim" />
                {c.name}
              </span>
            ) : (
              <Link
                href={c.id ? `/app/documents?folder=${c.id}` : '/app/documents'}
                className="rounded-sm px-1 text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50"
              >
                {c.name}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function UploadStatusList({ uploads }: { uploads: readonly UploadState[] }) {
  if (uploads.length === 0) return null;
  return (
    <output aria-live="polite" className="block border-b border-border/80">
      {uploads.map((upload) => {
        const failed = upload.phase === 'failed';
        return (
          <div key={upload.id} className="flex min-h-11 items-center gap-3 px-2 text-sm sm:px-3">
            {failed ? (
              <CircleX aria-hidden="true" className="size-4 shrink-0 text-danger" />
            ) : (
              <Loader2
                aria-hidden="true"
                className="size-4 shrink-0 animate-spin text-fg-dim motion-reduce:animate-none"
              />
            )}
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg">{upload.name}</span>
            <span className={cn('shrink-0 text-xs', failed ? 'text-danger' : 'text-fg-muted')}>
              {uploadPhaseLabel(upload)}
            </span>
          </div>
        );
      })}
    </output>
  );
}

function visibilitySummary(visibility: Props['defaultVisibility'], selectedCount: number): string {
  if (visibility === 'private') return 'Private';
  if (visibility === 'specific_users') {
    return selectedCount === 1 ? '1 person' : `${String(selectedCount)} people`;
  }
  return 'Team';
}

function UploadSettings({
  suggestObjects,
  onSuggestObjectsChange,
  visibility,
  visibilityUserIds,
  members,
  onVisibilityChange,
  onVisibilityUserIdsChange,
}: {
  suggestObjects: boolean;
  onSuggestObjectsChange: (enabled: boolean) => void;
  visibility: Props['defaultVisibility'];
  visibilityUserIds: string[];
  members: Props['members'];
  onVisibilityChange: (visibility: Props['defaultVisibility']) => void;
  onVisibilityUserIdsChange: Dispatch<SetStateAction<string[]>>;
}) {
  const suggestId = useId();
  const VisibilityIcon = visibility === 'team' ? Users : Lock;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Upload settings: visible to ${visibilitySummary(visibility, visibilityUserIds.length)}`}
          className="inline-flex min-h-9 items-center gap-2 rounded-sm px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50"
        >
          <VisibilityIcon aria-hidden="true" className="size-3.5" />
          <span>
            New uploads
            <span className="text-fg-dim"> · </span>
            <span className="text-fg">
              {visibilitySummary(visibility, visibilityUserIds.length)}
            </span>
          </span>
          <ChevronDown aria-hidden="true" className="size-3.5 text-fg-dim" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] space-y-4 p-4">
        <div>
          <p className="text-sm font-semibold text-fg">New uploads</p>
          <p className="mt-0.5 text-xs leading-5 text-fg-muted">
            Applies to files and folders you add here. Existing items keep their access.
          </p>
        </div>
        <NewItemVisibilityPicker
          visibility={visibility}
          visibilityUserIds={visibilityUserIds}
          members={members}
          onVisibilityChange={onVisibilityChange}
          onVisibilityUserIdsChange={onVisibilityUserIdsChange}
        />
        <div className="flex items-start gap-2.5">
          <input
            id={suggestId}
            type="checkbox"
            checked={suggestObjects}
            onChange={(event) => {
              onSuggestObjectsChange(event.target.checked);
            }}
            className="mt-0.5 size-4 shrink-0 rounded-sm accent-signal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50"
          />
          <label htmlFor={suggestId} className="text-sm leading-5 text-fg">
            Suggest objects and relationships
            <span className="block text-xs text-fg-muted">
              Proposals wait in Approvals before anything changes.
            </span>
          </label>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function NewItemVisibilityPicker({
  visibility,
  visibilityUserIds,
  members,
  onVisibilityChange,
  onVisibilityUserIdsChange,
}: {
  visibility: Props['defaultVisibility'];
  visibilityUserIds: string[];
  members: Props['members'];
  onVisibilityChange: (visibility: Props['defaultVisibility']) => void;
  onVisibilityUserIdsChange: Dispatch<SetStateAction<string[]>>;
}) {
  const visibilityId = useId();

  const selectedMemberIds = new Set(visibilityUserIds);
  return (
    <fieldset className="space-y-2 text-sm">
      <legend className="mb-1.5 text-xs font-medium text-fg-muted">New item visibility</legend>
      <label className="sr-only" htmlFor={visibilityId}>
        Default visibility for new documents and folders
      </label>
      <NativeSelect
        id={visibilityId}
        value={visibility}
        onChange={(e) => {
          onVisibilityChange(e.target.value as Props['defaultVisibility']);
        }}
      >
        <option value="team">Team</option>
        <option value="private">Private</option>
        <option value="specific_users">Specific people</option>
      </NativeSelect>
      {visibility === 'specific_users' ? (
        <fieldset className="max-h-48 space-y-1 overflow-y-auto rounded-sm border border-border p-2">
          <legend className="sr-only">People with access</legend>
          {members.map((m, index) => {
            const memberId = `${visibilityId}-member-${String(index)}`;
            return (
              <label
                key={m.id}
                htmlFor={memberId}
                className="flex min-h-8 items-center gap-2 rounded-sm px-1 text-sm text-fg hover:bg-surface-2"
              >
                <input
                  id={memberId}
                  type="checkbox"
                  checked={selectedMemberIds.has(m.id)}
                  onChange={(e) => {
                    onVisibilityUserIdsChange((prev) =>
                      e.target.checked
                        ? [...new Set([...prev, m.id])]
                        : prev.filter((id) => id !== m.id),
                    );
                  }}
                  className="size-4 rounded-sm border-input accent-signal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                {m.label}
              </label>
            );
          })}
        </fieldset>
      ) : null}
    </fieldset>
  );
}

function DocumentDropZone({
  folders,
  documents,
  query,
  fileInputRef,
  onDrop,
  onDeleteFolder,
}: {
  folders: FolderItem[];
  documents: DocumentItem[];
  query: ReturnType<typeof useDocumentListQuery>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onDrop: (e: DragEvent<HTMLDivElement>) => void;
  onDeleteFolder: (id: string) => Promise<void>;
}) {
  const [dragging, setDragging] = useState(false);
  const isEmpty = folders.length === 0 && documents.length === 0;
  return (
    <div
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={(e) => {
        setDragging(false);
        onDrop(e);
      }}
      data-dragging={dragging ? 'true' : undefined}
      className="relative min-h-40"
    >
      {isEmpty ? (
        <EmptyDocumentDrive fileInputRef={fileInputRef} />
      ) : (
        <>
          <FolderList folders={folders} onDeleteFolder={onDeleteFolder} />
          <DocumentList documents={documents} query={query} />
        </>
      )}
      {dragging ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-sm bg-signal-soft/80 ring-2 ring-inset ring-signal/60"
        >
          <span className="inline-flex items-center gap-2 rounded-sm bg-bg px-3 py-2 text-sm font-medium text-fg">
            <Upload aria-hidden="true" className="size-4" />
            Drop to upload here
          </span>
        </div>
      ) : null}
    </div>
  );
}

type RowLinkProps =
  | { href: string; activateLabel: string; onNavigate: MouseEventHandler<HTMLAnchorElement> }
  | { href?: never; activateLabel?: undefined; onNavigate?: undefined };

/** Rows navigate client-side so uploads still in flight on this page are not cancelled. */
function useRowLink(): (href: string | null, activateLabel: string) => RowLinkProps {
  const router = useRouter();
  return (href, activateLabel) =>
    href
      ? {
          href,
          activateLabel,
          onNavigate: (event) => {
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            router.push(href);
          },
        }
      : {};
}

function EmptyDocumentDrive({
  fileInputRef,
}: {
  fileInputRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <EmptyState
      icon={FileText}
      title="No documents yet"
      body="Upload or drop a contract, policy, note, or customer file to make it searchable and citeable."
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => fileInputRef.current?.click()}
      >
        Upload first document
      </Button>
    </EmptyState>
  );
}

function FolderList({
  folders,
  onDeleteFolder,
}: {
  folders: FolderItem[];
  onDeleteFolder: (id: string) => Promise<void>;
}) {
  const region = useRegionalFormat();
  const rowLink = useRowLink();
  if (folders.length === 0) return null;
  return (
    <CollectionGroup title="Folders" count={folders.length}>
      <ul>
        {folders.map((f) => (
          <li key={f.id}>
            <CollectionRow
              {...rowLink(
                f.optimistic ? null : `/app/documents?folder=${f.id}`,
                `Open folder ${f.name}`,
              )}
            >
              <CollectionRow.Leading>
                <span className="mt-1 grid size-8 place-items-center rounded-sm bg-surface-2 text-fg-muted">
                  <FolderIcon aria-hidden="true" className="size-4" />
                </span>
              </CollectionRow.Leading>
              <CollectionRow.Title>
                <span className={f.optimistic ? 'opacity-70' : undefined}>{f.name}</span>
              </CollectionRow.Title>
              <CollectionRow.Metadata>
                <MetaList
                  items={[
                    f.visibility === 'team' ? null : (
                      <span
                        key="visibility"
                        className="inline-flex items-center gap-1 text-fg-muted"
                      >
                        <Lock aria-hidden="true" className="size-3" />
                        {statusLabel(f.visibility)}
                      </span>
                    ),
                    <time key="date" dateTime={f.updatedAt} className="font-mono">
                      {formatDisplayDate(f.updatedAt, region)}
                    </time>,
                  ]}
                />
              </CollectionRow.Metadata>
              <CollectionRow.Actions>
                <ItemActionGroup label={`Actions for ${f.name}`}>
                  {f.optimistic ? null : (
                    <ItemOverflowMenu targetLabel={`folder ${f.name}`}>
                      <DropdownMenuItem
                        onSelect={() => {
                          void onDeleteFolder(f.id);
                        }}
                        className="text-danger focus:text-danger"
                      >
                        <Trash2 aria-hidden="true" className="size-4" />
                        Delete folder
                      </DropdownMenuItem>
                    </ItemOverflowMenu>
                  )}
                </ItemActionGroup>
              </CollectionRow.Actions>
            </CollectionRow>
          </li>
        ))}
      </ul>
    </CollectionGroup>
  );
}

function DocumentList({
  documents,
  query,
}: {
  documents: DocumentItem[];
  query: ReturnType<typeof useDocumentListQuery>;
}) {
  if (documents.length === 0) return null;
  return (
    <CollectionGroup title="Files" count={documents.length}>
      <div>
        <VirtualList
          items={documents}
          getItemKey={(document) => document.id}
          estimateSize={64}
          renderItem={(document) => <DocumentListItem document={document} />}
        />
      </div>
      <InfiniteScroll
        hasMore={query.hasNextPage}
        loading={query.isFetchingNextPage}
        error={query.isFetchNextPageError ? 'Could not load more documents.' : null}
        onLoadMore={() => {
          void query.fetchNextPage();
        }}
        boundLabel="No more matching documents"
      />
    </CollectionGroup>
  );
}

function DocumentListItem({ document }: { document: DocumentItem }) {
  const region = useRegionalFormat();
  const rowLink = useRowLink();
  const {
    fileKind,
    title,
    usingFriendlyTitle,
    summary,
    size,
    source,
    status,
    updatedAt,
    sourceEventId,
  } = documentListPresentation(document, region);
  const Icon = fileKind.icon;
  const optimistic = document.optimistic === true;

  return (
    <div style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }}>
      <CollectionRow
        {...rowLink(optimistic ? null : `/app/documents/${document.id}`, `Open ${title}`)}
      >
        <CollectionRow.Leading>
          <span className="mt-1 grid size-8 place-items-center rounded-sm bg-surface-2 text-fg-muted">
            <Icon aria-hidden="true" className="size-4" />
          </span>
        </CollectionRow.Leading>
        <CollectionRow.Title title={title}>
          <span className={optimistic ? 'opacity-70' : undefined}>{title}</span>
        </CollectionRow.Title>
        {summary || usingFriendlyTitle ? (
          <CollectionRow.Subtitle>
            <DocumentRowSubtitle
              summary={summary}
              storedName={usingFriendlyTitle ? document.name : null}
            />
          </CollectionRow.Subtitle>
        ) : null}
        <CollectionRow.Metadata>
          <DocumentRowMeta
            document={document}
            kindLabel={fileKind.label}
            size={size}
            updatedAt={updatedAt}
            source={source}
            sourceEventId={sourceEventId}
            summary={summary}
            status={status}
          />
        </CollectionRow.Metadata>
        <CollectionRow.Actions>
          <ItemActionGroup label={`Actions for ${title}`}>
            {optimistic ? null : (
              <DocumentRowMenu
                key={`${document.id}:${String(document.pinned)}`}
                document={document}
                title={title}
                initialPinned={document.pinned}
              />
            )}
          </ItemActionGroup>
        </CollectionRow.Actions>
      </CollectionRow>
    </div>
  );
}

type DocumentPresentation = ReturnType<typeof documentListPresentation>;

function DocumentRowSubtitle({
  summary,
  storedName,
}: {
  summary: DocumentPresentation['summary'];
  storedName: string | null;
}) {
  return (
    <>
      {summary ? <span className="line-clamp-2">{summary}</span> : null}
      {storedName ? (
        <span className="block truncate font-mono text-fg-dim" title={storedName}>
          Stored as {truncateFilenameMiddle(storedName)}
        </span>
      ) : null}
    </>
  );
}

function DocumentRowMeta({
  document,
  kindLabel,
  size,
  updatedAt,
  source,
  sourceEventId,
  summary,
  status,
}: {
  document: DocumentItem;
  kindLabel: string;
  size: DocumentPresentation['size'];
  updatedAt: DocumentPresentation['updatedAt'];
  source: DocumentPresentation['source'];
  sourceEventId: DocumentPresentation['sourceEventId'];
  summary: DocumentPresentation['summary'];
  status: DocumentPresentation['status'];
}) {
  return (
    <MetaList
      items={[
        <span key="kind">{kindLabel}</span>,
        size ? (
          <span key="size" className="font-mono">
            {size}
          </span>
        ) : null,
        <span key="date" className="font-mono">
          {document.optimistic === true ? 'Uploading now' : updatedAt}
        </span>,
        document.provenance.source === 'manual' ? null : sourceEventId ? (
          <EvidenceLink
            key="source"
            eventId={sourceEventId}
            previewText={summary}
            source={document.provenance.source}
            occurredAt={document.provenance.occurredAt}
            className="-mx-1 inline-flex h-6 items-center gap-1 rounded-sm border-0 bg-transparent px-1 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg"
          >
            <source.icon aria-hidden="true" className="size-3" />
            {source.shortLabel}
          </EvidenceLink>
        ) : (
          <span key="source" className="inline-flex items-center gap-1 text-fg-muted">
            <source.icon aria-hidden="true" className="size-3" />
            {source.shortLabel}
          </span>
        ),
        document.visibility === 'team' ? null : (
          <span key="visibility" className="inline-flex items-center gap-1 text-fg-muted">
            <Lock aria-hidden="true" className="size-3" />
            {statusLabel(document.visibility)}
          </span>
        ),
        status && status !== 'embedded' ? <ProcessingStatus key="status" status={status} /> : null,
      ]}
    />
  );
}

function DocumentRowMenu({
  document,
  title,
  initialPinned,
}: {
  document: DocumentItem;
  title: string;
  initialPinned: boolean;
}) {
  const [pinned, setPinned] = useState(initialPinned);
  const canSuggest = Boolean(document.currentVersion) && document.visibility === 'team';
  return (
    <span className="inline-flex items-center">
      {pinned ? <PinnedGlyph /> : null}
      <ItemOverflowMenu targetLabel={title}>
        {canSuggest ? (
          <DropdownMenuItem
            onSelect={() => {
              void notifyAction({
                id: `document:suggestions:${document.id}`,
                loading: 'Reviewing document…',
                success: 'Document queued for suggestions',
                error: 'Couldn’t queue document',
                run: async () => {
                  if (!document.currentVersion) return { error: 'Document version unavailable' };
                  const result = await suggestDocumentObjectsAction(document.currentVersion.id);
                  return result.ok ? {} : { error: result.error ?? 'Couldn’t queue document' };
                },
              });
            }}
          >
            <Sparkles aria-hidden="true" className="size-4" />
            Find objects
          </DropdownMenuItem>
        ) : null}
        <PinMenuItem
          target={{ kind: 'document', key: document.id }}
          title={title}
          initialPinned={pinned}
          onOptimisticPinnedChange={setPinned}
        />
      </ItemOverflowMenu>
    </span>
  );
}

/** Row metadata with quiet dot separators between the items that exist. */
function MetaList({ items }: { items: ReactNode[] }) {
  const present = items.filter(Boolean);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-fg-dim">
      {present.map((item, index) => (
        <Fragment key={index}>
          {index > 0 ? <span aria-hidden="true">·</span> : null}
          {item}
        </Fragment>
      ))}
    </span>
  );
}

const IN_FLIGHT_STATUSES = new Set(['pending', 'uploading', 'extracting', 'chunked', 'processing']);

/** Searchable is the expected end state, so only exceptions earn row space. */
function ProcessingStatus({ status }: { status: string | null }) {
  if (!status || status === 'embedded') return null;
  const tone =
    status === 'failed' ? 'danger' : IN_FLIGHT_STATUSES.has(status) ? 'progress' : 'review';
  return <CollectionStatus value={status} tone={tone} />;
}

function documentListPresentation(document: DocumentItem, region: RegionalFormat) {
  const version = document.currentVersion;
  const sourceEventId = document.provenance.parentEventId ?? document.provenance.sourceEventId;
  const source = sourceDetails(document.provenance.source);
  const fileKind = fileKindDetails(document.name, version?.contentType ?? null);
  const presentation = document.presentation;
  const title = presentation.displayTitle;
  const usingFriendlyTitle = presentation.isGeneratedName && title !== document.name;
  const updatedAt = formatDisplayDate(document.updatedAt, region);
  const size = formatBytes(version?.byteSize ?? null, region.locale);
  const status = version?.processingStatus ?? (document.optimistic ? 'uploading' : null);
  const summary = document.optimistic
    ? null
    : (document.description ??
      normalizeDocumentSummary(document.provenance.summary, document.name, title));
  return {
    fileKind,
    title,
    usingFriendlyTitle,
    summary,
    size,
    source,
    status,
    updatedAt,
    sourceEventId,
  };
}

function sourceDetails(source: string): {
  label: string;
  shortLabel: string;
  icon: LucideIcon;
} {
  if (source === 'telegram') {
    return { label: 'Telegram capture', shortLabel: 'Telegram', icon: MessageCircle };
  }
  if (source === 'slack') {
    return { label: 'Slack capture', shortLabel: 'Slack', icon: MessageCircle };
  }
  if (source === 'google_drive') {
    return { label: 'Google Drive sync', shortLabel: 'Drive', icon: HardDrive };
  }
  if (source === 'github') {
    return { label: 'GitHub sync', shortLabel: 'GitHub', icon: Link2 };
  }
  if (source === 'linear') {
    return { label: 'Linear sync', shortLabel: 'Linear', icon: Link2 };
  }
  return { label: 'Manual upload', shortLabel: 'Manual', icon: Upload };
}

function fileKindDetails(
  name: string,
  contentType: string | null,
): { icon: LucideIcon; label: string } {
  const lowerName = name.toLowerCase();
  if (contentType?.startsWith('image/') || /\.(png|jpe?g|gif|webp|heic|avif)$/.test(lowerName)) {
    return { icon: ImageIcon, label: 'Image' };
  }
  if (contentType === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return { icon: FileText, label: 'PDF' };
  }
  if (contentType?.startsWith('text/') || /\.(md|txt|csv)$/.test(lowerName)) {
    return { icon: FileText, label: 'Text document' };
  }
  return { icon: FileText, label: 'Document' };
}

function normalizeDocumentSummary(
  summary: string | null,
  storedName: string,
  title: string,
): string | null {
  if (!summary) return null;
  const trimmed = summary.trim();
  if (!trimmed) return null;
  // The upload event summary only repeats the filename the row already shows.
  if (trimmed === `Uploaded ${storedName}`) return null;
  return trimmed.replace(storedName, title);
}

function formatBytes(bytes: number | null, locale: string): string | null {
  if (bytes === null) return null;
  if (bytes < 1024) return `${String(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = units[0] ?? 'KB';
  for (let i = 0; i < units.length; i++) {
    unit = units[i] ?? unit;
    if (value < 1024 || i === units.length - 1) break;
    value /= 1024;
  }
  return `${formatDisplayNumber(value, locale, { maximumFractionDigits: value >= 10 ? 0 : 1 })} ${unit}`;
}
