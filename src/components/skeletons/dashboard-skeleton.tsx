import { PageHeadingSkeleton, Skeleton, SkeletonCard, SkeletonCardTitle, SkeletonRegion, TextSkeleton } from "./skeleton";

const KPIS = [
  { id: "income", hint: false }, { id: "expense", hint: true, wraps: true }, { id: "debt-burden", hint: false }, { id: "available", hint: true, wraps: true },
  { id: "savings", hint: false }, { id: "total-debt", hint: true }, { id: "savings-rate", hint: false }, { id: "dti", hint: false },
];
const INSIGHT_ROWS = [0, 1, 2, 3, 4, 5, 6, 7];
const CHART_TITLES = ["w-36", "w-32", "w-44", "w-40"];

function KpiSkeleton({ hint, wraps = false }: { hint: boolean; wraps?: boolean }) {
  return (
    <SkeletonCard>
      <TextSkeleton className="text-xs" width="w-24" />
      <TextSkeleton className="mt-1 text-lg font-semibold sm:text-xl" width="w-28" />
      {hint ? <TextSkeleton className="mt-0.5 text-xs" width="w-36" /> : null}
      {hint && wraps ? <TextSkeleton className="text-xs sm:hidden" width="w-24" /> : null}
    </SkeletonCard>
  );
}

export function DashboardSkeleton() {
  return (
    <SkeletonRegion className="space-y-5">
      <PageHeadingSkeleton />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {KPIS.map((kpi) => <KpiSkeleton key={kpi.id} hint={kpi.hint} wraps={kpi.wraps} />)}
      </div>
      <SkeletonCard>
        <SkeletonCardTitle width="w-28" />
        <div className="space-y-2">
          {INSIGHT_ROWS.map((row) => <Skeleton key={row} className="h-[42px] w-full sm:h-5" />)}
        </div>
      </SkeletonCard>
      <div className="grid gap-4 lg:grid-cols-2">
        {CHART_TITLES.map((width) => (
          <SkeletonCard key={width}>
            <SkeletonCardTitle width={width} />
            <Skeleton className="h-[240px] w-full" />
          </SkeletonCard>
        ))}
      </div>
    </SkeletonRegion>
  );
}

const PLANNER_FIELDS = [0, 1, 2, 3, 4, 5];
const PLANNER_ROWS = Array.from({ length: 12 }, (_, row) => row);

export function PlannerSkeleton() {
  return (
    <SkeletonRegion className="space-y-5">
      <PageHeadingSkeleton />
      <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
        <SkeletonCard className="space-y-3">
          <SkeletonCardTitle width="w-40" />
          {PLANNER_FIELDS.map((field) => (
            <div key={field} className="flex flex-col gap-1">
              <Skeleton className="h-4 w-48 max-w-full" />
              <Skeleton className="h-10 w-full rounded-lg" />
            </div>
          ))}
          <div className="flex gap-2 pt-1">
            <Skeleton className="h-10 w-32 rounded-lg" />
            <Skeleton className="h-10 w-28 rounded-lg" />
          </div>
        </SkeletonCard>
        <div className="space-y-4">
          <SkeletonCard>
            <SkeletonCardTitle width="w-36" />
            <div className="space-y-3">
              {[0, 1, 2].map((row) => <Skeleton key={row} className="h-6 w-full" />)}
            </div>
          </SkeletonCard>
        </div>
      </div>
      <SkeletonCard className="p-0">
        <div className="p-4 pb-0"><SkeletonCardTitle width="w-52" /></div>
        <div className="overflow-hidden">
          <div className="flex gap-3 border-b border-border px-3 py-2">
            {[0, 1, 2, 3, 4, 5].map((col) => <Skeleton key={col} className="h-4 w-20 shrink-0" />)}
          </div>
          {PLANNER_ROWS.map((row) => (
            <div key={row} className="flex gap-3 border-b border-border px-3 py-2 last:border-0">
              {[0, 1, 2, 3, 4, 5].map((col) => <Skeleton key={col} className="h-5 w-20 shrink-0" />)}
            </div>
          ))}
        </div>
      </SkeletonCard>
    </SkeletonRegion>
  );
}

export function PageSkeleton() {
  return (
    <SkeletonRegion className="space-y-5">
      <PageHeadingSkeleton />
      {[0, 1].map((card) => (
        <SkeletonCard key={card}>
          <SkeletonCardTitle />
          <div className="space-y-2">
            {[0, 1, 2].map((row) => <Skeleton key={row} className="h-5 w-full" />)}
          </div>
        </SkeletonCard>
      ))}
    </SkeletonRegion>
  );
}
