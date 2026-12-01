"use client";

import { Cloud, CloudOff, HardDrive, Loader2 } from "lucide-react";
import { badgeStatusUnderIndicator, isBackgroundSyncing, SyncIndicator, SyncIndicatorSpacer } from "@/components/ui/sync-indicator";
import { useSyncBackend, useSyncStatus, type SyncStatus } from "../data/sync";

const LABELS: Record<SyncStatus, { text: string; icon: typeof Cloud }> = {
  local: { text: "Local", icon: HardDrive },
  loading: { text: "กำลังโหลด", icon: Loader2 },
  saving: { text: "กำลังบันทึก", icon: Loader2 },
  saved: { text: "บันทึกแล้ว", icon: Cloud },
  error: { text: "ซิงก์ไม่สำเร็จ", icon: CloudOff },
};

export function syncLabelOf(status: SyncStatus): { text: string; icon: typeof Cloud; showTextOnMobile: boolean; problem: boolean } {
  return { ...LABELS[status], showTextOnMobile: status === "error", problem: status === "error" };
}

export function SyncBadge() {
  const status = useSyncStatus((s) => s.status);
  const message = useSyncStatus((s) => s.message);
  const backend = useSyncBackend((s) => s.backend);
  const busy = isBackgroundSyncing(status);
  const { text, icon: Icon, showTextOnMobile, problem } = syncLabelOf(badgeStatusUnderIndicator(status, backend));
  return (
    <span className="inline-grid items-center">
      <span
        role={busy ? undefined : "status"}
        aria-hidden={busy || undefined}
        title={message ?? undefined}
        className={`col-start-1 row-start-1 inline-flex items-center gap-1 text-xs ${problem ? "text-danger-text" : "text-muted"}`}
      >
        <Icon className="size-3.5" aria-hidden="true" />
        <span className={showTextOnMobile ? undefined : "sr-only sm:not-sr-only"}>{text}</span>
      </span>
      {busy ? <SyncIndicator title={message ?? undefined} className="col-start-1 row-start-1 bg-background" /> : <SyncIndicatorSpacer />}
    </span>
  );
}
