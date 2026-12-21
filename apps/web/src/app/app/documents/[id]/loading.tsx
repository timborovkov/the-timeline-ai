import { Skeleton } from '@/components/ui/skeleton';

export default function DocumentDetailLoading() {
  return (
    <>
      <output className="sr-only" aria-live="polite">
        Loading document
      </output>
      <div className="space-y-6" aria-busy="true" aria-label="Loading document">
        <h1 className="sr-only">Document</h1>
        <div className="space-y-2 pb-2 pt-1">
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-3 w-40" />
        </div>
        <div className="flex items-start justify-between gap-4 max-sm:flex-col">
          <div className="flex items-start gap-3">
            <Skeleton className="size-10 rounded-sm" />
            <div className="space-y-2">
              <Skeleton className="h-6 w-72 max-w-[60vw]" />
              <Skeleton className="h-4 w-48" />
            </div>
          </div>
          <div className="flex gap-1">
            <Skeleton className="size-8 rounded-sm" />
            <Skeleton className="h-8 w-24 rounded-sm" />
            <Skeleton className="size-8 rounded-sm" />
          </div>
        </div>
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <Skeleton className="h-[72vh] min-h-96 w-full rounded-md" />
          <div className="space-y-6">
            {['h-16', 'h-8', 'h-10', 'h-24'].map((height, index) => (
              <div key={index} className="space-y-2">
                <Skeleton className="h-3 w-20" />
                <Skeleton className={`${height} w-full rounded-sm`} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
