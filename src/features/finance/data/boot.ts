import type { AppState } from "../domain/types";
import { loadFailureMessage, loadState, type Client } from "./repository";

/** What the server hands the client. `state: null` means the account has no settings row, i.e. it is brand new. */
export type CloudBoot =
  | { kind: "ready"; userId: string; state: AppState | null; notes?: string[] }
  | { kind: "error"; message: string };

/** Waits before the 2nd and 3rd read attempt, so a failing read gives up after about a second. */
export const LOAD_BACKOFF_MS = [300, 900];

export interface BootDeps {
  load: typeof loadState;
  sleep: (ms: number) => Promise<void>;
}

const defaultDeps: BootDeps = { load: loadState, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/**
 * Runs on the server. null = nobody signed in (local mode). A failed read is an `error`, never "brand new":
 * treating it as empty would let the client create default rows over data it could not see.
 */
export async function resolveCloudBoot(client: Client, deps: BootDeps = defaultDeps): Promise<CloudBoot | null> {
  const { data, error } = await client.auth.getUser();
  if (!data.user) {
    if (error && error.name !== "AuthSessionMissingError") {
      console.error("fintrack: auth check failed", error);
      return { kind: "error", message: "ตรวจสอบสถานะการเข้าสู่ระบบไม่สำเร็จ" };
    }
    return null;
  }
  const userId = data.user.id;
  let lastError: unknown = null;
  const notes: string[] = [];
  for (let attempt = 0; attempt <= LOAD_BACKOFF_MS.length; attempt += 1) {
    if (attempt > 0) await deps.sleep(LOAD_BACKOFF_MS[attempt - 1]);
    try {
      notes.length = 0;
      const state = await deps.load(client, userId, notes);
      return notes.length > 0 ? { kind: "ready", userId, state, notes: [...notes] } : { kind: "ready", userId, state };
    } catch (e) {
      lastError = e;
    }
  }
  console.error("fintrack: cloud load failed", lastError);
  return { kind: "error", message: loadFailureMessage(lastError) };
}
