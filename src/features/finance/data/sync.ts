"use client";

import { useStore } from "../store/store";
import { SESSION_EXPIRED_MESSAGE } from "./repository";

export type SyncStatus = "local" | "loading" | "saved" | "saving" | "error";

export type SyncBackend = "local" | "cloud";

export function useSyncStatus<T>(selector: (s: { status: SyncStatus; message: string | null }) => T): T {
  const status = useStore((s) => s.syncStatus);
  const message = useStore((s) => s.syncMessage);
  return selector({ status, message });
}

export function useSyncBackend<T>(selector: (s: { backend: SyncBackend }) => T): T {
  const backend = useStore((s) => s.backend);
  return selector({ backend });
}

export function shouldWarnUnpersisted(backend: SyncBackend, localStorageOk: boolean): boolean {
  return backend === "local" && !localStorageOk;
}

export function syncErrorText(message: string | null, backend: SyncBackend = "cloud"): string {
  if (backend === "local") return message ? `บันทึกในเบราว์เซอร์ไม่สำเร็จ: ${message}` : "บันทึกในเบราว์เซอร์ไม่สำเร็จ";
  return message ?? "ซิงก์ข้อมูลไม่สำเร็จ";
}

export function isSessionExpiredMessage(message: string | null): boolean {
  return message?.startsWith(SESSION_EXPIRED_MESSAGE) === true;
}
