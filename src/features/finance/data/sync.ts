"use client";

import { useStore } from "../store/store";
import { SESSION_EXPIRED_MESSAGE } from "./repository";

export type SyncStatus = "local" | "loading" | "saved" | "saving" | "error";

/** Which backend this session persists to. Cloud mode never touches localStorage for financial data. */
export type SyncBackend = "local" | "cloud";

/** Sync state lives in the per-provider store; these hooks keep the selector API the views use. */
export function useSyncStatus<T>(selector: (s: { status: SyncStatus; message: string | null }) => T): T {
  const status = useStore((s) => s.syncStatus);
  const message = useStore((s) => s.syncMessage);
  return selector({ status, message });
}

export function useSyncBackend<T>(selector: (s: { backend: SyncBackend }) => T): T {
  const backend = useStore((s) => s.backend);
  return selector({ backend });
}

/** The "cannot persist" warning applies only to the local backend with unusable localStorage. */
export function shouldWarnUnpersisted(backend: SyncBackend, localStorageOk: boolean): boolean {
  return backend === "local" && !localStorageOk;
}

/**
 * The text of the sync error banner. The persister's own message already says whether the app retries (`ระบบจะลองใหม่อัตโนมัติ`)
 * or waits for the user (a refused row, a conflicting account), so no retry promise is added here.
 */
export function syncErrorText(message: string | null, backend: SyncBackend = "cloud"): string {
  if (backend === "local") return message ? `บันทึกในเบราว์เซอร์ไม่สำเร็จ: ${message}` : "บันทึกในเบราว์เซอร์ไม่สำเร็จ";
  return message ?? "ซิงก์ข้อมูลไม่สำเร็จ";
}

/**
 * The sync error is the expired-session one: pending edits exist only on this page, so the notice offers an Export JSON button.
 * The persister may append another sentence (the unfinished-import warning), so the message only has to start with it.
 */
export function isSessionExpiredMessage(message: string | null): boolean {
  return message !== null && message.startsWith(SESSION_EXPIRED_MESSAGE);
}
