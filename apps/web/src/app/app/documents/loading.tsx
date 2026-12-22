import {
  CollectionGroupSkeleton,
  CollectionToolbarSkeleton,
  PageHeaderSkeleton,
} from '@/components/loading-states';
import { Skeleton } from '@/components/ui/skeleton';

export default function DocumentsLoading() {
  return (
    <>
      <output className="sr-only" aria-live="polite">
        Loading documents
      </output>
      <div
        data-app-width="collection"
        className="motion-reduce:[&_.animate-pulse]:animate-none"
        aria-busy="true"
        aria-label="Loading documents"
      >
        <h1 className="sr-only">Documents</h1>
        <div className="space-y-4" aria-hidden="true" inert>
          <PageHeaderSkeleton variant="collection" action />
          <div className="flex gap-1">
            <Skeleton className="h-9 w-16 rounded-sm" />
            <Skeleton className="h-9 w-20 rounded-sm" />
          </div>
          <div>
            <CollectionToolbarSkeleton count={false} filters={false} action />
            <CollectionGroupSkeleton groups={2} rows={3} />
          </div>
        </div>
      </div>
    </>
  );
}
