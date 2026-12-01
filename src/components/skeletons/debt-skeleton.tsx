import { PageHeadingSkeleton, Skeleton, SkeletonCard, SkeletonRegion, TextSkeleton } from "./skeleton";

function MetricSkeleton({ hint = false }: { hint?: boolean }) {
  return (
    <div className="min-w-0">
      <TextSkeleton className="text-xs" width="w-28" />
      <TextSkeleton className="mt-0.5 text-lg font-semibold" width="w-32" />
      {hint ? <TextSkeleton className="text-[11px]" width="w-44" /> : null}
    </div>
  );
}

function TermRowSkeleton() {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
      <div className="min-w-0 flex-1">
        <TextSkeleton className="text-xs" width="w-24" />
        <TextSkeleton className="text-xs" width="w-36" />
      </div>
      <TextSkeleton className="shrink-0" width="w-20" />
    </div>
  );
}

function GroupCardSkeleton() {
  return (
    <div aria-hidden="true" className="min-w-0 rounded-xl border border-border bg-surface p-4">
      <div className="flex items-start gap-3">
        <Skeleton className="size-9 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1">
          <TextSkeleton width="w-32" />
          <TextSkeleton className="text-xs" width="w-28" />
          <TextSkeleton className="text-[11px]" width="w-40" />
        </div>
        <div className="shrink-0">
          <TextSkeleton className="font-semibold" width="w-24" />
          <TextSkeleton className="text-xs" width="w-20" />
        </div>
        <Skeleton className="mt-1 size-4 shrink-0" />
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Skeleton className="h-1.5 flex-1 rounded-full" />
        <TextSkeleton className="shrink-0 text-xs" width="w-20" />
      </div>
    </div>
  );
}

const GROUP_CARD_IDS = ["first", "second", "third"];

function TermSectionSkeleton({ cards }: { cards: number }) {
  return (
    <div className="space-y-2">
      <TextSkeleton className="text-sm font-semibold" width="w-24" />
      <div className="grid items-start gap-3 md:grid-cols-2">
        {GROUP_CARD_IDS.slice(0, cards).map((id) => <GroupCardSkeleton key={id} />)}
      </div>
    </div>
  );
}

function DebtCardSkeleton() {
  return (
    <SkeletonCard>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <Skeleton className="h-6 w-40 max-w-full" />
          <Skeleton className="h-4 w-32" />
        </div>
        <Skeleton className="h-6 w-24 shrink-0 rounded-full" />
      </div>
      <Skeleton className="mt-2 h-7 w-36" />
      <div className="mt-2 space-y-1">
        {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-4 w-full" />)}
      </div>
      <div className="mt-3 space-y-1">
        <Skeleton className="h-2 w-full rounded-full" />
        <Skeleton className="ml-auto h-4 w-10" />
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Skeleton className="h-8 w-28 rounded-lg" />
        <Skeleton className="h-8 w-16 rounded-lg" />
        <Skeleton className="h-8 w-20 rounded-lg" />
      </div>
    </SkeletonCard>
  );
}

export function DebtSkeleton() {
  return (
    <SkeletonRegion className="space-y-5">
      <PageHeadingSkeleton withAction withSubtitle />
      <section className="space-y-3">
        <div aria-hidden="true" className="min-w-0 rounded-xl border border-border bg-surface p-4 sm:p-5">
          <TextSkeleton className="text-xs" width="w-32" />
          <TextSkeleton className="mt-1 text-3xl font-semibold" width="w-48" />
          <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 border-t border-border pt-4 sm:grid-cols-3">
            <MetricSkeleton />
            <MetricSkeleton />
            <MetricSkeleton hint />
          </div>
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <TermRowSkeleton />
            <TermRowSkeleton />
          </div>
          <Skeleton className="mt-4 h-2 w-full rounded-full" />
        </div>
        <TermSectionSkeleton cards={3} />
      </section>
      <section className="space-y-2">
        <TextSkeleton className="text-sm font-semibold" width="w-28" />
        <div className="grid gap-3 md:grid-cols-2">
          <DebtCardSkeleton />
          <DebtCardSkeleton />
        </div>
      </section>
    </SkeletonRegion>
  );
}
