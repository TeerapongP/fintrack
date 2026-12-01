import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("animate-pulse rounded-md bg-surface-2 motion-reduce:animate-none", className)} />;
}

export function SkeletonRegion({ label = "กำลังโหลดข้อมูล", className, children }: { label?: string; className?: string; children: ReactNode }) {
  return (
    <div role="status" aria-busy="true" className={cn("animate-reveal opacity-0", className)}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

export function SkeletonCard({ className, children }: { className?: string; children: ReactNode }) {
  return <div aria-hidden="true" className={cn("min-w-0 rounded-xl border border-border bg-surface p-4", className)}>{children}</div>;
}

export function TextSkeleton({ className, width, barClassName = "h-[1em]" }: { className?: string; width: string; barClassName?: string }) {
  return (
    <div aria-hidden="true" className={cn("min-w-0", className)}>
      <span className={cn("inline-block max-w-full animate-pulse rounded-md bg-surface-2 align-middle motion-reduce:animate-none", barClassName, width)} />
    </div>
  );
}

export function SkeletonCardTitle({ width = "w-32" }: { width?: string }) {
  return <TextSkeleton className="mb-3 text-sm font-semibold" width={width} />;
}

export function PageHeadingSkeleton({ withAction = false, withSubtitle = false }: { withAction?: boolean; withSubtitle?: boolean }) {
  const heading = (
    <div>
      <TextSkeleton className="text-lg font-semibold" width="w-40" barClassName="my-1 h-5" />
      {withSubtitle ? <TextSkeleton className="text-xs" width="w-56" /> : null}
    </div>
  );
  if (!withAction) return heading;
  return (
    <div className="flex items-center justify-between">
      {heading}
      <Skeleton className="h-10 w-28 rounded-lg" />
    </div>
  );
}
