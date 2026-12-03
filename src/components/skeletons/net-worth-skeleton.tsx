import { Skeleton, SkeletonCard, SkeletonCardTitle, SkeletonRegion, TextSkeleton } from "./skeleton";

function MetricSkeleton() {
  return (
    <div className="min-w-0">
      <TextSkeleton className="text-xs" width="w-24" />
      <TextSkeleton className="mt-0.5 text-lg font-semibold" width="w-32" />
      <TextSkeleton className="text-[11px]" width="w-20" />
    </div>
  );
}

function RowSkeleton() {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
      <div className="min-w-0 flex-1">
        <TextSkeleton className="text-xs" width="w-24" />
        <TextSkeleton className="text-[11px]" width="w-28" />
      </div>
      <TextSkeleton className="shrink-0" width="w-20" />
    </div>
  );
}

const RATIO_IDS = ["liquidity", "debt", "savings", "net"];
const COMPARISON_IDS = ["assets", "debts"];
const GROUP_IDS = ["first", "second"];

function AssetCardSkeleton() {
  return (
    <SkeletonCard>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <TextSkeleton width="w-36" />
          <TextSkeleton className="text-xs" width="w-28" />
        </div>
        <TextSkeleton className="shrink-0 font-semibold" width="w-24" />
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <TextSkeleton className="text-[11px]" width="w-24" />
        <div className="flex gap-1.5">
          <Skeleton className="h-8 w-8 rounded-lg" />
          <Skeleton className="h-8 w-8 rounded-lg" />
        </div>
      </div>
    </SkeletonCard>
  );
}

export function NetWorthSkeleton() {
  return (
    <SkeletonRegion className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <TextSkeleton className="text-lg font-semibold" width="w-40" barClassName="my-1 h-5" />
          <TextSkeleton className="text-xs" width="w-44" />
          <TextSkeleton className="text-xs" width="w-40" />
        </div>
        <Skeleton className="h-10 w-32 shrink-0 rounded-lg max-[359px]:w-10" />
      </div>
      <div aria-hidden="true" className="min-w-0 rounded-xl border border-border bg-surface p-4 sm:p-5">
        <TextSkeleton className="text-xs" width="w-28" />
        <TextSkeleton className="mt-1 text-3xl font-semibold" width="w-48" />
        <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 border-t border-border pt-4 sm:grid-cols-3">
          <MetricSkeleton />
          <MetricSkeleton />
          <MetricSkeleton />
        </div>
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <RowSkeleton />
          <RowSkeleton />
        </div>
        <Skeleton className="mt-4 h-2 w-full rounded-full" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <SkeletonCard>
          <SkeletonCardTitle width="w-40" />
          <Skeleton className="h-[200px] w-full rounded-lg" />
        </SkeletonCard>
        <SkeletonCard>
          <SkeletonCardTitle width="w-44" />
          <Skeleton className="h-[200px] w-full rounded-lg" />
          <TextSkeleton className="mt-2 text-xs" width="w-56" />
        </SkeletonCard>
      </div>
      <SkeletonCard>
        <SkeletonCardTitle width="w-36" />
        <div className="space-y-3">
          {COMPARISON_IDS.map((id) => (
            <div key={id}>
              <div className="flex items-center justify-between gap-3">
                <TextSkeleton className="text-sm" width="w-24" />
                <TextSkeleton className="text-sm font-semibold" width="w-28" />
              </div>
              <Skeleton className="mt-1 h-2.5 w-full rounded-full" />
            </div>
          ))}
          <div className="grid grid-cols-1 gap-2 border-t border-border pt-3 sm:grid-cols-2">
            <TextSkeleton className="text-xs" width="w-full" />
            <TextSkeleton className="text-xs" width="w-full" />
          </div>
        </div>
      </SkeletonCard>
      <div className="space-y-2">
        <TextSkeleton className="text-sm font-semibold" width="w-36" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {RATIO_IDS.map((id) => (
            <SkeletonCard key={id}>
              <TextSkeleton className="text-sm" width="w-28" />
              <TextSkeleton className="mt-1 text-xl font-semibold" width="w-20" />
              <TextSkeleton className="mt-2 text-xs" width="w-full" />
              <TextSkeleton className="text-xs" width="w-3/4" />
              <TextSkeleton className="text-xs" width="w-2/3" />
              <TextSkeleton className="mt-1 text-[11px]" width="w-1/2" />
            </SkeletonCard>
          ))}
        </div>
      </div>
      {GROUP_IDS.map((id) => (
        <div key={id} className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <Skeleton className="size-7 shrink-0 rounded-lg" />
              <TextSkeleton className="text-sm font-semibold" width="w-36" />
            </div>
            <TextSkeleton className="shrink-0 text-sm font-semibold" width="w-28" />
          </div>
          <div className="grid items-start gap-3 md:grid-cols-2">
            <AssetCardSkeleton />
          </div>
        </div>
      ))}
    </SkeletonRegion>
  );
}
