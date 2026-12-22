'use client';

import {
  documentPresentation,
  truncateFilenameMiddle,
} from '@timeline/shared/documents/presentation';
import {
  Download,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Link2,
  Lock,
  Pencil,
  Trash2,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState, useTransition } from 'react';
import type { ReactNode } from 'react';

import {
  deleteDocumentAction,
  getDocumentDownloadUrlAction,
  renameDocumentAction,
} from '@/app/actions/documents';
import { Breadcrumb } from '@/components/breadcrumb';
import { ChatViewContextBinder } from '@/components/chat/chat-view-context';
import { CollectionStatus } from '@/components/collections/collection-status';
import type { StatusTone } from '@/components/collections/collection-status-tone';
import { DocumentPreview } from '@/components/documents/document-preview';
import { plainExcerpt } from '@/components/documents/plain-excerpt';
import { EmptyState } from '@/components/empty-state';
import { EvidenceLink } from '@/components/evidence-link';
import { ParamLink } from '@/components/navigation-pending';
import { PinButton } from '@/components/pins/pin-button';
import { RelativeTimestamp } from '@/components/relative-timestamp';
import { TechnicalDetails } from '@/components/technical-details';
import { useAppDialog } from '@/components/ui/app-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { ItemOverflowMenu } from '@/components/ui/item-actions';
import { useRegionalFormat } from '@/components/workspace-timezone-context';
import { notifyAction, notifyError } from '@/lib/notify';
import { formatDisplayNumber } from '@/lib/regional-format';
import { statusLabel } from '@/lib/status-labels';
import { cn } from '@/lib/utils';

interface VersionItem {
  id: string;
  version: number;
  byteSize: number | null;
  contentType: string | null;
  processingStatus: string;
  processingError: string | null;
  /** Model-written description of this version; null until generated. */
  summary?: string | null;
  createdAt: string;
  uploadedByUserId: string | null;
}

interface DocumentSummary {
  id: string;
  fileKind: 'captured' | 'document';
  name: string;
  metadata: Record<string, unknown>;
  folderId: string | null;
  folderPath: string;
  visibility: string;
  ownerUserId: string | null;
  currentVersionId: string | null;
  sourceRawEventId: string | null;
  createdAt: string;
  updatedAt: string;
  provenance: {
    source: string;
    sourceEventId: string | null;
    parentEventId: string | null;
    occurredAt: string | null;
    summary: string | null;
  };
}

interface Props {
  document: DocumentSummary;
  versions: VersionItem[];
  requestedVersion: number | null;
  activeVersionId: string | null;
  activeVersionChunks: {
    id: string;
    representationKind: string;
    text: string;
    summary: string | null;
    pageNumber: number | null;
  }[];
  initialPinned?: boolean;
}

function formatBytes(n: number | null, locale: string): string {
  if (n === null) return '—';
  if (n < 1024) return `${formatDisplayNumber(n, locale)} B`;
  if (n < 1024 * 1024)
    return `${formatDisplayNumber(n / 1024, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
  return `${formatDisplayNumber(n / 1024 / 1024, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}

function mediaKind(contentType: string | null): 'image' | 'audio' | 'pdf' | null {
  const base = contentType?.toLowerCase().split(';')[0]?.trim() ?? '';
  if (base.startsWith('image/')) return 'image';
  if (base.startsWith('audio/')) return 'audio';
  if (base === 'application/pdf') return 'pdf';
  return null;
}

export function DocumentDetail({
  document,
  versions,
  requestedVersion,
  activeVersionId,
  activeVersionChunks,
  initialPinned = false,
}: Props) {
  const dialog = useAppDialog();
  const { onDownload, downloadingIds } = useVersionDownloads();
  const { currentDocument, pending, onRename, onDelete } = useDocumentMutations(document, dialog);
  const activeVersion =
    versions.find((version) => version.id === activeVersionId) ??
    versions.find((version) => version.id === currentDocument.currentVersionId) ??
    versions[0];
  const presentation = documentPresentation({
    name: currentDocument.name,
    contentType: activeVersion?.contentType ?? null,
    metadata: currentDocument.metadata,
    fileKind: currentDocument.fileKind,
  });
  const visibleDocumentName = presentation.displayTitle;
  const usingFriendlyName =
    presentation.isGeneratedName && visibleDocumentName !== currentDocument.name;

  const isViewingCurrent = activeVersion?.id === currentDocument.currentVersionId;
  const folderHref = currentDocument.folderId
    ? `/app/documents?folder=${currentDocument.folderId}`
    : '/app/documents';
  const folderName = folderLabel(currentDocument.folderPath);
  return (
    <div className="space-y-6">
      <ChatViewContextBinder
        viewKey={`document:${currentDocument.id}`}
        kind="document"
        href={`/app/documents/${currentDocument.id}`}
        label={currentDocument.name}
        documentId={currentDocument.id}
      />
      <Breadcrumb
        items={[
          { label: 'Documents', href: '/app/documents' },
          ...(folderName ? [{ label: folderName, href: folderHref }] : []),
          { label: visibleDocumentName },
        ]}
      />

      <header className="flex items-start justify-between gap-4 max-sm:flex-col">
        <DocumentTitleBlock
          document={currentDocument}
          version={activeVersion ?? null}
          title={visibleDocumentName}
          usingFriendlyName={usingFriendlyName}
        />
        <div className="flex shrink-0 items-center gap-1">
          <PinButton
            target={{ kind: 'document', key: currentDocument.id }}
            initialPinned={initialPinned}
          />
          {activeVersion ? (
            <DownloadButton
              busy={downloadingIds.has(activeVersion.id)}
              onDownload={() => void onDownload(activeVersion.id)}
            />
          ) : null}
          <ItemOverflowMenu targetLabel={visibleDocumentName}>
            <DropdownMenuItem disabled={pending} onSelect={() => void onRename()}>
              <Pencil aria-hidden="true" className="size-4" />
              Rename
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={pending}
              onSelect={() => void onDelete()}
              className="text-danger focus:text-danger"
            >
              <Trash2 aria-hidden="true" className="size-4" />
              Delete
            </DropdownMenuItem>
          </ItemOverflowMenu>
        </div>
      </header>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <DocumentPreviewPane
          documentId={currentDocument.id}
          version={activeVersion ?? null}
          isViewingCurrent={isViewingCurrent}
          chunks={activeVersionChunks}
        />
        <DocumentContextRail
          document={currentDocument}
          version={activeVersion ?? null}
          versions={versions}
          chunks={activeVersionChunks}
          requestedVersion={requestedVersion}
          onDownload={onDownload}
          downloadingIds={downloadingIds}
        />
      </div>
      {dialog.node}
    </div>
  );
}

function DocumentTitleBlock({
  document,
  version,
  title,
  usingFriendlyName,
}: {
  document: DocumentSummary;
  version: VersionItem | null;
  title: string;
  usingFriendlyName: boolean;
}) {
  const fileLabel = fileKindLabel(document.name, version?.contentType ?? null);
  const FileIcon = mediaKind(version?.contentType ?? null) === 'image' ? ImageIcon : FileText;
  return (
    <div className="flex min-w-0 items-start gap-3">
      <span className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-sm bg-surface-2 text-fg-muted">
        <FileIcon aria-hidden="true" className="size-5" />
      </span>
      <div className="min-w-0 space-y-1">
        <h1
          className="text-xl font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]"
          title={document.name}
        >
          {title}
        </h1>
        <DocumentMetaLine
          fileLabel={fileLabel}
          byteSize={version?.byteSize ?? null}
          updatedAt={document.updatedAt}
          visibility={document.visibility}
        />
        {usingFriendlyName ? (
          <p className="max-w-full truncate font-mono text-xs text-fg-dim">
            Stored as <span title={document.name}>{truncateFilenameMiddle(document.name)}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}

function DownloadButton({ busy, onDownload }: { busy: boolean; onDownload: () => void }) {
  return (
    <Button size="sm" variant="outline" onClick={onDownload} disabled={busy}>
      <Download aria-hidden="true" className="size-3.5" />
      {busy ? 'Opening…' : 'Download'}
    </Button>
  );
}

function useVersionDownloads() {
  const [downloading, setDownloading] = useState<readonly string[]>([]);
  async function onDownload(versionId: string): Promise<void> {
    setDownloading((prev) => (prev.includes(versionId) ? prev : [...prev, versionId]));
    try {
      const res = await getDocumentDownloadUrlAction({ versionId });
      if (!res.ok || !res.url) {
        notifyError('document:download', 'Couldn’t download document');
        return;
      }
      window.open(res.url, '_blank', 'noopener,noreferrer');
    } finally {
      setDownloading((prev) => prev.filter((id) => id !== versionId));
    }
  }

  const downloadingIds = new Set(downloading);
  return { onDownload, downloadingIds };
}

function DocumentMetaLine({
  fileLabel,
  byteSize,
  updatedAt,
  visibility,
}: {
  fileLabel: string;
  byteSize: number | null;
  updatedAt: string;
  visibility: string;
}) {
  const { locale } = useRegionalFormat();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted">
      <span>{fileLabel}</span>
      {byteSize !== null ? (
        <>
          <span aria-hidden="true" className="text-fg-dim">
            ·
          </span>
          <span className="font-mono text-xs">{formatBytes(byteSize, locale)}</span>
        </>
      ) : null}
      <span aria-hidden="true" className="text-fg-dim">
        ·
      </span>
      <span>
        Updated <RelativeTimestamp value={updatedAt} />
      </span>
      {visibility !== 'team' ? (
        <Badge variant="outline" className="gap-1">
          <Lock aria-hidden="true" className="size-3" />
          {statusLabel(visibility)}
        </Badge>
      ) : null}
    </div>
  );
}

function DocumentPreviewPane({
  documentId,
  version,
  isViewingCurrent,
  chunks,
}: {
  documentId: string;
  version: VersionItem | null;
  isViewingCurrent: boolean;
  chunks: Props['activeVersionChunks'];
}) {
  return (
    <section aria-label="Preview" className="min-w-0 space-y-3">
      {version && !isViewingCurrent ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm bg-surface-2 px-3 py-2 text-sm text-fg-muted">
          <span>
            Viewing <span className="font-mono text-fg">v{String(version.version)}</span>, an
            earlier version.
          </span>
          <ParamLink
            href={`/app/documents/${documentId}`}
            pendingRegion={false}
            className="font-medium text-fg underline-offset-4 hover:underline"
          >
            Show current version
          </ParamLink>
        </p>
      ) : null}
      {version ? (
        mediaKind(version.contentType) ? (
          <DocumentPreview
            target={{ versionId: version.id }}
            autoLoad
            showButton={false}
            className="w-full"
          />
        ) : (
          <UnsupportedPreview chunks={chunks} />
        )
      ) : (
        <EmptyState
          icon={FileText}
          size="inset"
          title="No file yet"
          body="Upload a version of this document to preview it here."
        />
      )}
    </section>
  );
}

function useDocumentMutations(document: DocumentSummary, dialog: ReturnType<typeof useAppDialog>) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [optimisticRename, setOptimisticRename] = useState<{
    id: string;
    name: string;
    updatedAt: string;
  } | null>(null);
  const currentDocument =
    optimisticRename?.id === document.id ? { ...document, ...optimisticRename } : document;

  async function onRename(): Promise<void> {
    const name = await dialog.input({
      title: 'Rename document',
      description: 'Choose a new display name for this document.',
      inputLabel: 'Name',
      defaultValue: currentDocument.name,
      confirmLabel: 'Rename',
    });
    const trimmedName = name?.trim();
    if (!trimmedName || trimmedName === currentDocument.name) return;
    const previousRename = optimisticRename;
    const previousName = currentDocument.name;
    setOptimisticRename({
      id: currentDocument.id,
      name: trimmedName,
      updatedAt: new Date().toISOString(),
    });
    startTransition(async () => {
      const result = await notifyAction({
        id: `document:${currentDocument.id}`,
        loading: 'Renaming document…',
        success: 'Document renamed',
        error: 'Couldn’t rename document',
        run: async () => {
          const res = await renameDocumentAction({ id: currentDocument.id, name: trimmedName });
          return res.ok ? {} : { error: res.error ?? 'Couldn’t rename document' };
        },
        undo: {
          run: async () => {
            setOptimisticRename({
              id: currentDocument.id,
              name: previousName,
              updatedAt: new Date().toISOString(),
            });
            const res = await renameDocumentAction({
              id: currentDocument.id,
              name: previousName,
            });
            return res.ok ? {} : { error: res.error ?? 'Couldn’t undo' };
          },
          success: 'Document renamed',
        },
      });
      if (result.error) setOptimisticRename(previousRename);
    });
  }

  async function onDelete(): Promise<void> {
    const confirmed = await dialog.confirm({
      title: 'Delete document?',
      description: 'Versions stay in storage; the drive entry is hidden.',
      confirmLabel: 'Delete document',
      destructive: true,
    });
    if (!confirmed) return;
    startTransition(async () => {
      const result = await notifyAction({
        id: `document:${currentDocument.id}:delete`,
        loading: 'Deleting document…',
        success: 'Document deleted',
        error: 'Couldn’t delete document',
        run: async () => {
          const res = await deleteDocumentAction(currentDocument.id);
          return res.ok ? {} : { error: res.error ?? 'Couldn’t delete document' };
        },
      });
      if (result.error) return;
      router.push(
        currentDocument.folderId
          ? `/app/documents?folder=${currentDocument.folderId}`
          : '/app/documents',
      );
    });
  }

  return { currentDocument, pending, onRename, onDelete };
}

function DocumentContextRail({
  document,
  version,
  versions,
  chunks,
  requestedVersion,
  onDownload,
  downloadingIds,
}: {
  document: DocumentSummary;
  version: VersionItem | null;
  versions: VersionItem[];
  chunks: Props['activeVersionChunks'];
  requestedVersion: number | null;
  onDownload: (versionId: string) => Promise<void>;
  downloadingIds: ReadonlySet<string>;
}) {
  return (
    <aside aria-label="Document context" className="min-w-0 space-y-6">
      <SummaryBlock summary={version?.summary ?? null} chunks={chunks} />
      <SourceBlock provenance={document.provenance} />
      {version ? <SearchStatusBlock version={version} passageCount={chunks.length} /> : null}
      {chunks.length > 0 ? <ExcerptsBlock chunks={chunks} /> : null}
      <InfoBlock title="Version history">
        {versions.length === 0 ? (
          <p className="text-sm text-fg-dim">New uploads of this document will appear here.</p>
        ) : (
          <VersionList
            documentId={document.id}
            currentVersionId={document.currentVersionId}
            activeVersionId={version?.id ?? null}
            requestedVersion={requestedVersion}
            versions={versions}
            onDownload={onDownload}
            downloadingIds={downloadingIds}
          />
        )}
      </InfoBlock>
    </aside>
  );
}

function SummaryBlock({
  summary,
  chunks,
}: {
  summary: string | null;
  chunks: Props['activeVersionChunks'];
}) {
  const headingId = useId();
  const versionSummary = summary?.trim() ?? '';
  const description = versionSummary.length > 0 ? versionSummary : bestChunkDescription(chunks);
  return (
    <InfoBlock
      title="Summary"
      headingId={headingId}
      contentClassName="max-h-72 overflow-y-auto pr-1"
      contentScrollable
    >
      {description ? (
        <p className="break-words text-sm leading-6 text-fg-muted">{description}</p>
      ) : (
        <p className="text-sm text-fg-dim">
          {chunks.length > 0
            ? 'No summary yet. The excerpts below show what search can cite.'
            : 'No extracted description is available yet.'}
        </p>
      )}
    </InfoBlock>
  );
}

function SourceBlock({ provenance }: { provenance: DocumentSummary['provenance'] }) {
  const eventId = provenance.parentEventId ?? provenance.sourceEventId;
  const sourceLabel =
    provenance.source === 'manual' ? 'Manual upload' : statusLabel(`${provenance.source} capture`);
  return (
    <InfoBlock title="Source">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-muted">
        <span>{sourceLabel}</span>
        {eventId ? (
          <EvidenceLink
            eventId={eventId}
            previewText={provenance.summary}
            source={provenance.source}
            occurredAt={provenance.occurredAt}
            className="inline-flex h-7 items-center gap-1 rounded-sm border-0 bg-transparent px-1.5 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg"
          >
            <Link2 aria-hidden="true" className="size-3.5" />
            Source event
          </EvidenceLink>
        ) : null}
      </div>
    </InfoBlock>
  );
}

function SearchStatusBlock({
  version,
  passageCount,
}: {
  version: VersionItem;
  passageCount: number;
}) {
  return (
    <InfoBlock title="Search status">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <CollectionStatus
          value={version.processingStatus}
          tone={processingTone(version.processingStatus)}
        />
        <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
          <FileText aria-hidden="true" className="size-3.5" />
          {passageCount === 1 ? '1 passage' : `${String(passageCount)} passages`}
        </span>
      </div>
      {version.processingStatus === 'failed' ? (
        <p className="mt-2 text-xs leading-5 text-fg-muted">
          The file is saved, but Ask and search can’t cite it until text extraction succeeds.
        </p>
      ) : null}
      {version.processingError ? (
        <TechnicalDetails
          className="mt-2"
          items={[
            {
              label: 'Processing error',
              value: version.processingError,
              copyValue: version.processingError,
            },
          ]}
        />
      ) : null}
    </InfoBlock>
  );
}

function ExcerptsBlock({ chunks }: { chunks: Props['activeVersionChunks'] }) {
  const headingId = useId();
  return (
    <InfoBlock title="Content excerpts" headingId={headingId} contentClassName="space-y-3">
      <ChunkCitationList chunks={chunks} ariaLabelledBy={headingId} />
      <TechnicalDetails
        summary="Indexing details"
        items={chunks.map((chunk, index) => ({
          id: chunk.id,
          label: `Excerpt ${String(index + 1)}`,
          value: `${chunk.id} · ${chunk.representationKind}`,
          copyValue: chunk.id,
        }))}
      />
    </InfoBlock>
  );
}

function VersionList({
  documentId,
  currentVersionId,
  activeVersionId,
  requestedVersion,
  versions,
  onDownload,
  downloadingIds,
}: {
  documentId: string;
  currentVersionId: string | null;
  activeVersionId: string | null;
  requestedVersion: number | null;
  versions: VersionItem[];
  onDownload: (versionId: string) => Promise<void>;
  downloadingIds: ReadonlySet<string>;
}) {
  const { locale } = useRegionalFormat();
  return (
    <ul className="-mx-2">
      {versions.map((v) => {
        const isCurrent = v.id === currentVersionId;
        const isActive = v.id === activeVersionId || requestedVersion === v.version;
        const label = `v${String(v.version)}`;
        return (
          <li
            key={v.id}
            className={cn(
              'group flex items-center gap-1 rounded-sm px-2',
              isActive ? 'bg-surface-2' : 'hover:bg-surface',
            )}
          >
            <ParamLink
              href={`/app/documents/${documentId}?version=${String(v.version)}`}
              pendingRegion={false}
              aria-current={isActive ? 'true' : undefined}
              className="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-sm py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50"
            >
              <span className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono font-medium text-fg">
                  <span className="sr-only">Preview </span>
                  {label}
                </span>
                {isCurrent ? <span className="text-xs text-fg-muted">Current</span> : null}
                {v.processingStatus !== 'embedded' ? (
                  <CollectionStatus
                    value={v.processingStatus}
                    tone={processingTone(v.processingStatus)}
                  />
                ) : null}
              </span>
              <span className="text-xs text-fg-dim">
                <span className="font-mono">{formatBytes(v.byteSize, locale)}</span> ·{' '}
                <RelativeTimestamp value={v.createdAt} />
              </span>
            </ParamLink>
            <Button
              size="icon"
              variant="ghost"
              className="size-8 shrink-0 text-fg-dim hover:text-fg"
              aria-label={`Download ${label}`}
              onClick={() => {
                void onDownload(v.id);
              }}
              disabled={downloadingIds.has(v.id)}
            >
              <Download aria-hidden="true" className="size-4" />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function ChunkCitationList({
  chunks,
  ariaLabelledBy,
}: {
  chunks: Props['activeVersionChunks'];
  ariaLabelledBy: string;
}) {
  return (
    <ol
      aria-labelledby={ariaLabelledBy}
      className="max-h-72 space-y-2 overflow-y-auto rounded-sm pr-1"
    >
      {chunks.map((chunk) => (
        <li
          key={chunk.id}
          id={`chunk-${chunk.id}`}
          className="scroll-mt-24 rounded-sm bg-surface px-2.5 py-2 text-xs target:ring-2 target:ring-signal/50"
        >
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-dim">
            {chunk.pageNumber !== null ? <span>Page {String(chunk.pageNumber)}</span> : null}
          </div>
          <p className="mt-1 line-clamp-3 break-words leading-5 text-fg-muted">
            {chunk.summary ?? plainExcerpt(chunk.text)}
          </p>
        </li>
      ))}
    </ol>
  );
}

function InfoBlock({
  title,
  children,
  contentClassName = '',
  headingId,
  contentScrollable = false,
}: {
  title: string;
  children: ReactNode;
  contentClassName?: string;
  headingId?: string;
  contentScrollable?: boolean;
}) {
  const generatedHeadingId = useId();
  const resolvedHeadingId = headingId ?? generatedHeadingId;

  return (
    <div>
      <h2 id={resolvedHeadingId} className="text-xs font-medium text-fg-dim">
        {title}
      </h2>
      <div
        className={`mt-1.5 ${contentClassName}`}
        {...(contentScrollable
          ? {
              'aria-labelledby': resolvedHeadingId,
              role: 'region',
              tabIndex: 0,
            }
          : {})}
      >
        {children}
      </div>
    </div>
  );
}

function UnsupportedPreview({ chunks }: { chunks: Props['activeVersionChunks'] }) {
  const text = bestChunkText(chunks);
  return (
    <div className="min-h-72 rounded-md border border-border bg-surface p-5">
      {text ? (
        <div>
          <p className="mb-3 text-[11px] text-fg-dim">Extracted text</p>
          <pre className="max-h-[72vh] max-w-[70ch] overflow-y-auto whitespace-pre-wrap break-words pr-1 font-sans text-sm leading-[1.65] text-fg">
            {text}
          </pre>
        </div>
      ) : (
        <div className="flex min-h-64 items-center justify-center gap-3 text-sm text-fg-muted">
          <EyeOff className="size-4 shrink-0" />
          Preview is not available for this file type.
        </div>
      )}
    </div>
  );
}

const IN_FLIGHT_STATUSES = new Set(['pending', 'uploading', 'extracting', 'chunked', 'processing']);

function processingTone(status: string): StatusTone {
  if (status === 'embedded') return 'success';
  if (status === 'failed') return 'danger';
  return IN_FLIGHT_STATUSES.has(status) ? 'progress' : 'review';
}

function fileKindLabel(name: string, contentType: string | null): string {
  const kind = mediaKind(contentType);
  if (kind === 'pdf' || name.toLowerCase().endsWith('.pdf')) return 'PDF';
  if (kind === 'image') return 'Image';
  if (kind === 'audio') return 'Audio';
  if (contentType?.startsWith('text/')) return 'Text document';
  return 'Document';
}

/** The scope returns "/" for the root and "/A/B" for nested folders. */
function folderLabel(folderPath: string): string | null {
  const segments = folderPath
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean);
  return segments.at(-1) ?? null;
}

/**
 * A summary is model-written prose: a chunk summary or an image description.
 * Raw extracted text is never presented as one; it stays in the excerpts.
 */
function bestChunkDescription(chunks: Props['activeVersionChunks']): string | null {
  const summary = chunks.find((chunk) => chunk.summary?.trim())?.summary;
  if (summary?.trim()) return summary.trim();
  const visual = chunks.find((chunk) => chunk.representationKind === 'visual_description');
  return visual?.text.trim() ? visual.text.trim() : null;
}

function bestChunkText(chunks: Props['activeVersionChunks']): string | null {
  const sourceText = chunks.find((chunk) => chunk.representationKind === 'source_text');
  const firstText = sourceText?.text ?? chunks[0]?.text;
  if (!firstText?.trim()) return null;
  return firstText.trim().slice(0, 6000);
}
