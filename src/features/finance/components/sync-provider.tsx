"use client";

import { Cloud, CloudOff, HardDrive, Loader2 } from "lucide-react";
import { useSyncStatus, type SyncStatus } from "../data/sync";

const LABELS: Record<SyncStatus, { text: string; icon: typeof Cloud }> = {
  local: { text: "Local", icon: HardDrive },
  loading: { text: "กำลังโหลด", icon: Loader2 },
  saving: { text: "กำลังบันทึก", icon: Loader2 },
  saved: { text: "บันทึกแล้ว", icon: Cloud },
  error: { text: "ซิงก์ไม่สำเร็จ", icon: CloudOff },
};

/** What the badge shows. Only the problem states keep their text visible on a phone; the healthy ones are icon-only there. */
export function syncLabelOf(status: SyncStatus): { text: string; icon: typeof Cloud; showTextOnMobile: boolean; problem: boolean } {
  return { ...LABELS[status], showTextOnMobile: status === "error", problem: status === "error" };
}

export function SyncBadge() {
  const status = useSyncStatus((s) => s.status);
  const message = useSyncStatus((s) => s.message);
  const { text, icon: Icon, showTextOnMobile, problem } = syncLabelOf(status);
  const spinning = status === "loading" || status === "saving";
  return (
    <span
      role="status"
      title={message ?? undefined}
      className={`inline-flex items-center gap-1 text-xs ${problem ? "text-danger-text" : "text-muted"}`}
    >
      <Icon className={`size-3.5 ${spinning ? "animate-spin" : ""}`} aria-hidden="true" />
      <span className={showTextOnMobile ? undefined : "sr-only sm:not-sr-only"}>{text}</span>
    </span>
  );
}
