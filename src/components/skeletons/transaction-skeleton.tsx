import { PageHeadingSkeleton, Skeleton, SkeletonCard, SkeletonCardTitle, SkeletonRegion } from "./skeleton";

const ROWS = Array.from({ length: 8 }, (_, row) => row);

export function TransactionSkeleton() {
  return (
    <SkeletonRegion className="space-y-5">
      <PageHeadingSkeleton withAction />
      <SkeletonCard>
        <SkeletonCardTitle width="w-56" />
        <div className="space-y-3">
          {[0, 1, 2].map((row) => (
            <div key={row}>
              <div className="mb-1 flex h-4 justify-between gap-3">
                <Skeleton className="h-3 w-28" />
                <Skeleton className="h-3 w-40 max-w-[50%]" />
              </div>
              <Skeleton className="h-2 w-full rounded-full" />
            </div>
          ))}
        </div>
        <Skeleton className="mt-3 h-8 w-full sm:h-4 sm:w-3/4" />
      </SkeletonCard>
      <div aria-hidden="true" className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Skeleton className="col-span-2 h-10 rounded-lg md:col-span-1" />
        <Skeleton className="h-10 rounded-lg" />
        <Skeleton className="h-10 rounded-lg" />
        <Skeleton className="h-10 rounded-lg" />
      </div>
      <div aria-hidden="true" className="divide-y divide-border rounded-xl border border-border bg-surface">
        <div className="flex items-center gap-2 px-3 py-1">
          <div className="-ml-2 flex size-10 shrink-0 items-center justify-center">
            <Skeleton className="size-5 rounded" />
          </div>
          <Skeleton className="h-4 w-40 max-w-full" />
        </div>
        <ul className="divide-y divide-border">
        {ROWS.map((row) => (
          <li key={row} className="flex items-center gap-3 p-3">
            <div className="-my-2 -ml-2 -mr-1 flex size-10 shrink-0 items-center justify-center">
              <Skeleton className="size-5 rounded" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <Skeleton className="h-5 w-32 max-w-full" />
              <Skeleton className="h-4 w-56 max-w-full" />
            </div>
            <Skeleton className="h-5 w-20 shrink-0" />
            <Skeleton className="size-[31px] shrink-0 rounded-lg" />
            <Skeleton className="size-[31px] shrink-0 rounded-lg" />
          </li>
        ))}
        </ul>
      </div>
    </SkeletonRegion>
  );
}
