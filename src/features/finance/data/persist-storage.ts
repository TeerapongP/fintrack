import { getBrowserClient } from "@/lib/supabase/client";
import type { AppState } from "../domain/types";
import {
  createSettingsIfMissing, describeSaveFailures, emptyKnownIds, failureRowJson, isPermanentCode, knownIdsOf, PARENT_REFUSED,
  RepositoryError, restoreRefusedRow, saveState, SaveFailedError, stateAfterPartialSave, userMessageOf, withIdsOf,
  type Client, type KnownIds, type SaveFailure,
} from "./repository";
import type { SyncStatus } from "./sync";

export const SAVE_DEBOUNCE_MS = 800;
export const RETRY_MS = 10_000;
export const LOCAL_KEY = "fintrack:v1";
const LOCAL_VERSION = 1;

/**
 * Both kinds are saved the same way, as a diff against the last saved state. `import` (import, reset, upload of the
 * local copy) only changes the status text while it is unfinished, because closing the page half way leaves a mix.
 */
export type SaveKind = "edit" | "import";

/** `restorable` is true while a refused delete can be undone with `restoreRefused`. */
export type SetStatus = (status: SyncStatus, message?: string | null, restorable?: boolean) => void;

/** Shown while an import / reset / upload is saving or retrying. A save cut off half way leaves old and new rows mixed in the cloud. */
export const IMPORT_UNFINISHED_MESSAGE =
  "กำลังบันทึกการนำเข้า อย่าปิดหน้านี้ ถ้าปิดกลางทางให้นำเข้าไฟล์เดิมอีกครั้ง ระบบจะบันทึกให้ตรงกับไฟล์";

/**
 * Where store actions send their result. Nothing here runs until an action calls `persist`, so creating a
 * persister does no I/O and registers no listeners.
 */
export interface Persister {
  /** Queues the state. False when it cannot be accepted at all (the account moved on elsewhere), so the edit must be refused. */
  persist(state: AppState, kind: SaveKind): boolean;
  /**
   * Saves anything pending now. Resolves true when everything not refused for good is stored, false when a save failed
   * (a transient failure is retried by the persister itself) or some rows were refused.
   */
  flush(): Promise<boolean>;
  /**
   * Cloud mode. Returns `current` with the rows of every refused delete put back from the last cloud-confirmed state,
   * or null when no refused delete can be restored. The caller commits the result like any edit.
   */
  restoreRefused?(current: AppState): AppState | null;
  /** Local mode only: reports states written by another tab. Returns the unsubscribe function. */
  watchExternal?(onState: (state: AppState) => void): () => void;
}

const messageOf = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export type LocalStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Reads the `{ state: { state }, version }` envelope this app has always written. Anything else is null. */
export function parseLocalState(raw: string | null): AppState | null {
  if (!raw) return null;
  try {
    const envelope: unknown = JSON.parse(raw);
    const inner = isObject(envelope) && isObject(envelope.state) ? envelope.state.state : null;
    if (!isObject(inner) || !isObject(inner.settings)) return null;
    const list = (key: string) => (Array.isArray(inner[key]) ? inner[key] : []);
    return {
      settings: inner.settings,
      budgetItems: list("budgetItems"),
      debts: list("debts"),
      payments: list("payments"),
      transactions: list("transactions"),
      goals: list("goals"),
      receivables: list("receivables"),
      receivableRepayments: list("receivableRepayments"),
    } as unknown as AppState;
  } catch {
    return null;
  }
}

export function serializeLocalState(state: AppState): string {
  return JSON.stringify({ state: { state }, version: LOCAL_VERSION });
}

export function readLocalRaw(storage: LocalStorageLike | null, key = LOCAL_KEY): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export interface StorageChange {
  key: string | null;
  newValue: string | null;
}

export interface LocalDeps {
  storage: LocalStorageLike | null;
  /** The raw value that produced the initial state, so a repeat of it is not treated as another tab's write. */
  initialRaw: string | null;
  setStatus: SetStatus;
  subscribeStorage: (listener: (change: StorageChange) => void) => () => void;
  key?: string;
}

export function browserStorageEvents(listener: (change: StorageChange) => void): () => void {
  const handler = (e: StorageEvent) => listener({ key: e.key, newValue: e.newValue });
  window.addEventListener("storage", handler);
  return () => window.removeEventListener("storage", handler);
}

/**
 * Local mode. Every edit rewrites the whole JSON, so a tab that applied the other tab's latest state first
 * (see `watchExternal`) never overwrites it with an older copy.
 */
export function createLocalPersister(deps: LocalDeps): Persister {
  const key = deps.key ?? LOCAL_KEY;
  let lastRaw = deps.initialRaw;
  let failed = false;
  let backedUp = false;

  const backupCorruptOnce = () => {
    if (backedUp) return;
    backedUp = true;
    const existing = readLocalRaw(deps.storage, key);
    if (existing && parseLocalState(existing) === null) deps.storage?.setItem(`${key}:corrupt-backup`, existing);
  };

  return {
    persist(state) {
      try {
        backupCorruptOnce();
        const raw = serializeLocalState(state);
        deps.storage?.setItem(key, raw);
        lastRaw = raw;
        if (failed) deps.setStatus("local");
        failed = false;
      } catch (e) {
        failed = true;
        deps.setStatus("error", messageOf(e, "บันทึกในเบราว์เซอร์ไม่สำเร็จ"));
      }
      return true;
    },
    flush: async () => !failed,
    watchExternal(onState) {
      const adopt = (raw: string | null) => {
        if (raw === null || raw === lastRaw) return;
        const state = parseLocalState(raw);
        if (!state) return;
        lastRaw = raw;
        onState(state);
      };
      const unsubscribe = deps.subscribeStorage((change) => {
        if (change.key !== null && change.key !== key) return;
        adopt(change.key === null ? readLocalRaw(deps.storage, key) : change.newValue);
      });
      adopt(readLocalRaw(deps.storage, key));
      return unsubscribe;
    },
  };
}

export interface CloudDeps {
  getClient: () => Client;
  save: typeof saveState;
  createSettings: typeof createSettingsIfMissing;
  setStatus: SetStatus;
  /** Called every time a save leaves nothing pending and nothing refused, also when it was a retry of an earlier queued state. */
  onSaved: () => void;
}

/** What the writer knows about the cloud copy. `unknown` means a save failed part way, so nothing is assumed. */
type CloudBase = { kind: "absent" } | { kind: "known"; state: AppState } | { kind: "unknown" };

const emptied = (state: AppState): AppState => ({
  ...state, budgetItems: [], debts: [], payments: [], transactions: [], goals: [], receivables: [], receivableRepayments: [],
});

/** `orphans`: payments / repayments of a refused parent delete that the same save round did delete, so "restore" can bring them back too. */
interface RefusedEntry {
  failure: SaveFailure;
  json: string | null;
  orphans?: Pick<AppState, "payments" | "receivableRepayments">;
}

const refusedKey = (f: SaveFailure) => `${f.table}/${f.op}/${f.id ?? ""}`;

/** What a refused delete remembers about its row: it was gone from the target, which is also what a later delete wants. */
const DELETE_SENTINEL = "deleted";
const snapshotOf = (state: AppState, f: SaveFailure): string | null =>
  failureRowJson(state, f) ?? (f.op === "delete" ? DELETE_SENTINEL : null);

/** The parent row a child of `table` points at, read from the state the child was saved from. */
function parentOf(state: AppState, f: SaveFailure): NonNullable<SaveFailure["parent"]> | null {
  if (f.table === "debt_payments") {
    const debtId = state.payments.find((p) => p.id === f.id)?.debtId;
    return debtId ? { table: "debts", id: debtId } : null;
  }
  if (f.table === "receivable_repayments") {
    const receivableId = state.receivableRepayments.find((r) => r.id === f.id)?.receivableId;
    return receivableId ? { table: "receivables", id: receivableId } : null;
  }
  return null;
}

/** Log text: SQLSTATE codes and counts only, never the raw database message or a row id. */
function logSummaryOf(error: unknown): string {
  if (error instanceof SaveFailedError) {
    return `save refused: ${error.failures.length} rows, ${error.written} written, codes ${[...new Set(error.failures.map((f) => f.code ?? "none"))].join(",")}`;
  }
  if (error instanceof RepositoryError) return `${error.action} failed, code ${error.code ?? "none"}`;
  return error instanceof Error ? error.name : "unknown";
}
export const CONFLICT_MESSAGE = "พบข้อมูลในบัญชีนี้อยู่แล้ว กรุณารีเฟรชหน้าเพื่อโหลดข้อมูลล่าสุด การแก้ไขล่าสุดยังไม่ถูกบันทึก";

/**
 * Cloud mode for one signed-in user. Debounced, one save at a time, retried every RETRY_MS after a failure.
 * The retry timer is armed by the failing save itself. Financial data is never written to localStorage.
 * `userId` and `initial` come from the server: `initial` is the state it loaded, or null when the account has no settings row yet.
 */
export function createCloudPersister(
  userId: string,
  initial: AppState | null,
  deps: Pick<CloudDeps, "setStatus"> & Partial<Omit<CloudDeps, "setStatus">>,
): Persister {
  const getClient = deps.getClient ?? getBrowserClient;
  const save = deps.save ?? saveState;
  const createSettings = deps.createSettings ?? createSettingsIfMissing;

  let base: CloudBase = initial ? { kind: "known", state: initial } : { kind: "absent" };
  /** The last state the cloud confirmed (boot, a saved edit or import, a partial save's known part). */
  let confirmed: AppState | null = initial;
  /** Ids this tab has seen or written. With an unknown base only these may be deleted; rows made elsewhere are left alone. */
  let known: KnownIds = initial ? knownIdsOf(initial) : emptyKnownIds();
  /**
   * Rows the database refused for good, each with the row as it was when refused. A row stays out of every automatic
   * retry until the user changes it (or deletes it); the rest of the state is saved normally.
   */
  const refused = new Map<string, RefusedEntry>();
  let pending: AppState | null = null;
  /** An import is queued or retrying and not yet saved; its status text warns against closing the page. */
  let importUnfinished = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight: Promise<boolean> | null = null;
  let halted = false;

  const arm = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, ms);
  };

  /**
   * Forgets refusals whose row the user has since changed; a changed row is saved again. A refused delete is also
   * forgotten once the confirmed cloud copy no longer holds the row. A child skipped because its parent was refused
   * stays skipped for exactly as long as that parent entry stays, so it is never sent (and refused again) by an
   * unrelated save; the moment the parent entry goes (changed, deleted), its children are sent again with it.
   */
  function pruneRefused(target: AppState): void {
    const goneFromCloud = (f: SaveFailure) =>
      f.op === "delete" && f.id !== null && base.kind === "known" && failureRowJson(base.state, f) === null;
    for (const [key, entry] of refused) {
      if (entry.failure.code === PARENT_REFUSED) continue;
      if (snapshotOf(target, entry.failure) === entry.json && !goneFromCloud(entry.failure)) continue;
      refused.delete(key);
    }
    for (const [key, entry] of refused) {
      if (entry.failure.code !== PARENT_REFUSED) continue;
      const parent = entry.failure.parent;
      if (parent && refused.has(`${parent.table}/upsert/${parent.id}`) && snapshotOf(target, entry.failure) === entry.json) continue;
      refused.delete(key);
    }
  }

  /** A child the database refused with 23503 while its parent is itself a refused row is skipped, not refused on its own. */
  function recordRefusal(target: AppState, f: SaveFailure, before: AppState | null): void {
    let failure = f;
    const parent = f.code === "23503" ? parentOf(target, f) : null;
    if (parent && refused.has(`${parent.table}/upsert/${parent.id}`)) {
      failure = { ...f, code: PARENT_REFUSED, detail: "parent row is refused", parent };
    }
    const entry: RefusedEntry = { failure, json: snapshotOf(target, failure) };
    if (failure.op === "delete" && failure.id !== null && before) {
      if (failure.table === "debts") entry.orphans = { payments: before.payments.filter((p) => p.debtId === failure.id), receivableRepayments: [] };
      if (failure.table === "receivables") {
        entry.orphans = { payments: [], receivableRepayments: before.receivableRepayments.filter((r) => r.receivableId === failure.id) };
      }
    }
    refused.set(refusedKey(failure), entry);
  }

  const hasRefusedDeletes = () => [...refused.values()].some((e) => e.failure.op === "delete" && e.failure.id !== null);
  const refusalText = () => describeSaveFailures([...refused.values()].map((e) => e.failure));

  async function attempt(): Promise<boolean> {
    const target = pending;
    if (!target) return true;
    pruneRefused(target);
    const frozen = [...refused.values()].map((e) => e.failure);
    const baseNow: CloudBase = base;
    const baseState = baseNow.kind === "known" ? baseNow.state : null;
    // A refused row is rolled back to what the cloud was last confirmed to hold, also when the base is unknown.
    const effective = frozen.length > 0 ? stateAfterPartialSave(baseState ?? confirmed ?? emptied(target), target, frozen) : target;
    if (baseNow.kind === "known" && baseNow.state === effective) {
      pending = null;
      importUnfinished = false;
      deps.setStatus("saved");
      if (refused.size === 0) deps.onSaved?.();
      return true;
    }
    deps.setStatus("saving", importUnfinished ? IMPORT_UNFINISHED_MESSAGE : undefined);
    try {
      const client = getClient();
      if (base.kind === "absent") {
        if (!(await createSettings(client, userId, effective))) {
          halted = true;
          deps.setStatus("error", CONFLICT_MESSAGE);
          return false;
        }
        base = { kind: "unknown" };
      }
      known = withIdsOf(known, target);
      if (baseNow.kind === "known") {
        await save(client, userId, baseNow.state, effective);
      } else {
        // A refused row is left as the cloud holds it, so it must not look like a row the user deleted.
        const deletable = emptyKnownIds();
        for (const table of Object.keys(known) as (keyof KnownIds)[]) {
          const refusedIds = new Set(frozen.filter((f) => f.table === table).map((f) => f.id));
          for (const id of known[table]) if (!refusedIds.has(id)) deletable[table].add(id);
        }
        await save(client, userId, null, effective, deletable, confirmed);
      }
      // Everything but the refused rows (tracked in `refused`) is saved, so later saves can diff again instead of
      // reading the whole account first.
      base = { kind: "known", state: effective };
      confirmed = effective;
      if (pending === target) pending = null;
      if (!pending) importUnfinished = false;
      if (refused.size > 0) {
        deps.setStatus("error", refusalText(), hasRefusedDeletes());
        if (pending) arm(SAVE_DEBOUNCE_MS);
        return false;
      }
      deps.setStatus(pending ? "saving" : "saved");
      if (pending) arm(SAVE_DEBOUNCE_MS);
      else deps.onSaved?.();
      return true;
    } catch (e) {
      console.error("fintrack: cloud save failed", logSummaryOf(e));
      if (e instanceof SaveFailedError) {
        // Everything in `failures` was refused for good, so even the settings row is not retried on a timer.
        const retryable = e.failures.filter((f) => f.table === "user_settings" && base.kind !== "known" && !isPermanentCode(f.code));
        for (const f of e.failures) {
          if (retryable.includes(f)) continue;
          recordRefusal(target, f, baseState ?? confirmed);
        }
        if (e.saved) {
          base = { kind: "known", state: e.saved };
          confirmed = e.saved;
        } else if (base.kind !== "absent") base = { kind: "unknown" };
        if (retryable.length === 0 && !pending) importUnfinished = false;
        deps.setStatus("error", retryable.length > 0 ? e.userMessage : refusalText(), retryable.length === 0 && hasRefusedDeletes());
        if (retryable.length > 0) arm(RETRY_MS);
        else if (pending && pending !== target) arm(SAVE_DEBOUNCE_MS);
        return false;
      }
      if (base.kind !== "absent") base = { kind: "unknown" };
      const retryText = userMessageOf(e, "บันทึกไม่สำเร็จ ระบบจะลองใหม่อัตโนมัติ");
      deps.setStatus("error", importUnfinished ? `${retryText} ${IMPORT_UNFINISHED_MESSAGE}` : retryText);
      arm(RETRY_MS);
      return false;
    }
  }

  function run(): Promise<boolean> {
    if (inflight) return inflight;
    const started = attempt().finally(() => {
      inflight = null;
    });
    inflight = started;
    return started;
  }

  return {
    persist(state, kind) {
      if (halted) {
        deps.setStatus("error", CONFLICT_MESSAGE);
        return false;
      }
      if (kind === "import") importUnfinished = true;
      pending = state;
      if (!inflight) arm(SAVE_DEBOUNCE_MS);
      return true;
    },
    restoreRefused(current) {
      if (!confirmed) return null;
      let restored = current;
      for (let pass = 0; pass < 2; pass += 1) {
        for (const entry of refused.values()) restored = restoreRefusedRow(restored, confirmed, entry.failure);
      }
      for (const entry of refused.values()) {
        const { failure, orphans } = entry;
        if (!orphans || failure.id === null) continue;
        const payments = restored.payments;
        const repayments = restored.receivableRepayments;
        const parentBack = failure.table === "debts" ? restored.debts.some((d) => d.id === failure.id) : restored.receivables.some((r) => r.id === failure.id);
        if (!parentBack) continue;
        const missing = <T extends { id: string }>(rows: T[], have: T[]) => rows.filter((r) => !have.some((h) => h.id === r.id));
        const backPayments = missing(orphans.payments, payments);
        const backRepayments = missing(orphans.receivableRepayments, repayments);
        if (backPayments.length > 0) restored = { ...restored, payments: [...restored.payments, ...backPayments] };
        if (backRepayments.length > 0) restored = { ...restored, receivableRepayments: [...restored.receivableRepayments, ...backRepayments] };
      }
      return restored === current ? null : restored;
    },
    async flush() {
      if (timer) clearTimeout(timer);
      timer = null;
      for (;;) {
        if (inflight) await inflight;
        if (halted) return false;
        if (!pending) return refused.size === 0;
        if (!(await run())) return false;
      }
    },
  };
}
