import { RefreshCw } from "lucide-react";
import type { SyncBackend, SyncStatus } from "@/features/finance/data/sync";
import { cn } from "@/lib/utils";

export const SYNC_INDICATOR_TEXT = "กำลังซิงค์ข้อมูล";

export function isBackgroundSyncing(status: SyncStatus): boolean {
  return status === "loading" || status === "saving";
}

export function badgeStatusUnderIndicator(status: SyncStatus, backend: SyncBackend): SyncStatus {
  if (!isBackgroundSyncing(status)) return status;
  return backend === "local" ? "local" : "saved";
}

export function SyncIndicator({ title, className }: { title?: string; className?: string }) {
  return (
    <span role="status" aria-busy="true" title={title} className={cn("inline-flex animate-reveal items-center gap-1 text-xs text-muted opacity-0", className)}>
      <RefreshCw className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      <span className="sr-only sm:not-sr-only">{SYNC_INDICATOR_TEXT}</span>
    </span>
  );
}

export function SyncIndicatorSpacer() {
  return (
    <span className="invisible col-start-1 row-start-1 inline-flex items-center gap-1 text-xs" aria-hidden="true">
      <span className="size-3.5" />
      <span className="hidden before:content-['กำลังซิงค์'] after:content-['ข้อมูล'] sm:inline" />
    </span>
  );
}
