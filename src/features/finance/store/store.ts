"use client";

import { createContext, useContext } from "react";
import { createStore, useStore as useZustandStore, type StoreApi } from "zustand";
import { bangkokNowISO, bangkokToday } from "../domain/bangkok-time";
import type { MonthKey } from "../domain/dates";
import * as cmd from "../domain/commands";
import type { CommandResult } from "../domain/commands";
import * as rcv from "../domain/receivables";
import { emptyStateFor, isBlankState } from "../domain/empty-state";
import { remapIdsForImport } from "../domain/import-ids";
import { exportJson } from "../domain/serialization";
import type { Persister, SaveKind, SetStatus } from "../data/persist-storage";
import type { SyncBackend, SyncStatus } from "../data/sync";
import type {
  AppState, Debt, Goal, BudgetItem, Receivable, Settings, Transaction,
} from "../domain/types";
import { totalDebtBalance } from "../domain/schedule";

export interface Toast { id: number; kind: "success" | "error" | "info"; text: string }

/**
 * `prompt` shows the upload question (blank account only). `hint` is the informational notice for an account that already
 * has data: nothing is uploaded, the user is pointed to export and import. `later` is a dismissal (Esc, backdrop, X,
 * "ปิด") that remembers nothing. `declined` is the explicit "keep it on this device" choice, which is also stored.
 * `none` means there is nothing to ask right now.
 */
export type MigrationStatus = "none" | "prompt" | "hint" | "uploading" | "later" | "declined" | "done";

/** A valid local copy found in this browser next to a signed-in account. `state` is already validated. */
export interface MigrationOffer {
  state: AppState;
  /** True when the cloud account already holds data the user entered. */
  cloudHasData: boolean;
  /** True when the user chose "keep it on this device" earlier. */
  declined: boolean;
  /** Removes the local copy. Called only after the cloud save succeeded. */
  clearLocal: () => void;
  markDeclined: () => void;
  clearDeclined: () => void;
}

/** The data is on screen and queued, but the first save did not finish cleanly. Retries and refused rows are explained by the sync status. */
export const IMPORT_UNSAVED_MESSAGE = "แสดงข้อมูลใหม่บนหน้าจอแล้ว แต่ยังบันทึกไม่ครบ ดูสถานะการซิงก์ด้านบน ระบบจะลองใหม่เองถ้าเป็นข้อผิดพลาดชั่วคราว";
export const UPLOAD_UNSAVED_MESSAGE = "แสดงข้อมูลในเครื่องบนหน้าจอแล้ว แต่ยังบันทึกขึ้นบัญชีไม่ครบ ข้อมูลในเครื่องยังอยู่ ดูสถานะการซิงก์ด้านบน เมื่อบันทึกครบ ระบบจะลบสำเนาในเครื่องให้เอง";

/** Shown when the account already has data. Importing makes the screen equal to the file, so rows missing from the file are deleted. */
export const LOCAL_COPY_HINT_TEXT =
  "บัญชีนี้มีข้อมูลหรือการตั้งค่าที่ไม่ใช่ค่าเริ่มต้นอยู่แล้ว ระบบจึงไม่นำข้อมูลในเครื่องขึ้นให้อัตโนมัติเพื่อกันข้อมูลหาย ปุ่ม \"ส่งออกข้อมูลในเครื่อง\" จะบันทึกข้อมูลที่เก็บไว้ในเครื่องนี้เป็นไฟล์ JSON " +
  "หากต้องการนำไปใช้ต้องรู้ว่า การนำเข้าที่หน้า ตั้งค่า จะทำให้รายการที่แสดงอยู่ตอนนี้ถูกแทนที่ด้วยไฟล์ รายการที่ไม่มีในไฟล์จะถูกลบ " +
  "(ยกเว้นรายการที่ถูกเพิ่มจากที่อื่นหลังเปิดหน้านี้) รายการที่ลบไม่ได้เพราะมีข้อมูลจากที่อื่นผูกอยู่จะถูกเก็บไว้และแจ้งเหตุผล ควรส่งออกข้อมูลบัญชีปัจจุบันเก็บไว้ก่อนเสมอ";

export const RESTORED_MESSAGE = "กู้คืนรายการที่ลบไม่สำเร็จกลับมาแสดงแล้ว";

export const REJECTED_EDIT_MESSAGE = "บันทึกการแก้ไขไม่ได้ เพราะบัญชีนี้มีข้อมูลที่ใหม่กว่า กรุณารีเฟรชหน้าแล้วแก้ไขอีกครั้ง";

export interface Store {
  state: AppState;
  selectedMonth: MonthKey;
  /**
   * Bangkok date "YYYY-MM-DD" for display. It starts as the date the page was rendered with (the server's, in cloud mode,
   * so hydration matches) and is re-read from the live clock by every store action and by `refreshToday`. Rules that
   * validate a date never read this field: they call the clock at the moment of use.
   */
  today: string;
  /** Re-reads the live clock into `today` (the date changed while the tab stayed open). */
  refreshToday: () => void;
  persistenceOk: boolean;
  backend: SyncBackend;
  syncStatus: SyncStatus;
  syncMessage: string | null;
  /** The sync error is a refused delete whose row can be put back on screen with `restoreRefusedRows`. */
  syncRestorable: boolean;
  /** Bumped when the whole state is replaced or adopted from another tab so views can remount their forms. */
  replaceEpoch: number;
  migration: MigrationStatus;
  /** A local copy that could still be uploaded exists in this browser. */
  migrationOffered: boolean;
  migrationNotice: string | null;
  toasts: Toast[];
  setMonth: (m: MonthKey) => void;
  toast: (kind: Toast["kind"], text: string) => void;
  dismissToast: (id: number) => void;
  /** Runs a domain command; the state only changes when it succeeds. */
  run: (fn: (s: AppState) => CommandResult, okText: string) => boolean;
  /**
   * Makes the screen equal to `s` and saves it like any other edit (cloud mode: a diff against what this tab knows, so
   * rows created elsewhere survive). In cloud mode every id is regenerated once, here, unless the current state already
   * owns it. Resolves true once everything not refused for good is stored; false when it is on screen but the save has not
   * finished cleanly (a transient failure keeps retrying by itself, refused rows are named in the sync status). Edits are
   * never blocked meanwhile. The store shows the failure toast itself.
   */
  replaceState: (s: AppState) => Promise<boolean>;
  resetAll: () => Promise<boolean>;
  /** Puts the rows of deletes the cloud refused for good back on screen, from the last cloud-confirmed state. */
  restoreRefusedRows: () => void;
  updateSettings: (patch: Partial<Settings>) => void;
  upsertTransaction: (tx: Transaction) => string | null;
  deleteTransaction: (id: string) => void;
  upsertDebt: (d: Debt) => void;
  deleteDebt: (id: string) => void;
  upsertGoal: (g: Goal) => void;
  deleteGoal: (id: string) => void;
  upsertBudgetItem: (b: BudgetItem) => void;
  /** Validates in the domain; shows the Thai error as a toast and returns false when rejected. */
  addReceivable: (r: Receivable) => boolean;
  receive: (id: string, amountSatang: number, on: string) => boolean;
  removeReceivable: (id: string, force: boolean) => boolean;
  /** Validates in the domain (see `updateReceivable`); toasts the Thai error and returns false when rejected. */
  updateReceivable: (id: string, patch: rcv.ReceivablePatch) => boolean;
  voidRepayment: (id: string) => void;
  acceptMigration: () => Promise<void>;
  /** Dismissal without a decision: nothing is remembered. */
  postponeMigration: () => void;
  /** Explicit "keep it on this device": remembered. */
  declineMigration: () => void;
  /** Settings button: blank account, forget an earlier decline and ask again; account with data, show the export hint. */
  reopenMigration: () => void;
  /** True when "upload the local copy" would be the plain upload (blank account or an interrupted upload); false means the export hint. */
  localCopyUploadable: () => boolean;
  /** The local copy as the app's Export JSON file, or null when this browser has none. Never touches the local copy. */
  localCopyJson: () => string | null;
  /** The raw localStorage text of a local copy that cannot be uploaded, byte for byte, or null when there is none. */
  invalidLocalRawJson: () => string | null;
}

export type FintrackStore = StoreApi<Store>;

export interface FintrackStoreOptions {
  backend?: SyncBackend;
  persistenceOk?: boolean;
  syncStatus?: SyncStatus;
  migration?: MigrationOffer;
  migrationNotice?: string | null;
  /** The untouched localStorage text of a local copy that cannot be uploaded (fails validation or cannot be read). */
  invalidLocalRaw?: string | null;
  /** Reads the same text again at click time (read-only); the mount-time snapshot is the fallback. */
  rereadInvalidLocalRaw?: () => string | null;
  /** Today's Bangkok month; injectable for tests. */
  month?: MonthKey;
  /** Live Bangkok date clock, called at each use. Defaults to the real clock. */
  clock?: () => string;
  /** Test convenience: a fixed clock (`() => today`) when no `clock` is given. */
  today?: string;
  /** The date the first render shows (the server's date, for hydration). Later renders use the live clock. */
  firstRenderToday?: string;
}

const now = () => bangkokNowISO();
let toastSeq = 0;

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  return list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];
}

/**
 * One store per provider. `makePersister` is handed the status setter and returns where saves go; every action
 * that changes the state calls `persister.persist` itself, so persistence is event-driven and nothing runs at import.
 */
export function createFintrackStore(
  initial: AppState,
  makePersister: (setStatus: SetStatus, onSaved: () => void) => Persister,
  options: FintrackStoreOptions = {},
): FintrackStore {
  const clock = options.clock ?? (options.today !== undefined ? (() => options.today as string) : bangkokToday);
  const todayAtStart = options.firstRenderToday ?? clock();
  let persister = null as Persister | null;
  /** Set once the store is built; the persister may report a save from its own retry timer. */
  let afterSave: () => void = () => {};
  const api = createStore<Store>()((set, get) => {
    const persisterNow = makePersister((status, message = null, restorable = false) =>
      set((st) => ({
        syncStatus: status,
        // A retry (`saving` without a text of its own) keeps the last explanation visible until a save succeeds.
        syncMessage: status === "saving" && message === null ? st.syncMessage : message,
        syncRestorable: status === "error" ? restorable : status === "saving" && message === null && st.syncRestorable,
        // Local mode: a failed browser write means this device cannot keep the data; a later good write clears it.
        persistenceOk: st.backend === "local" ? status !== "error" : st.persistenceOk,
      })),
      () => afterSave(),
    );
    persister = persisterNow;
    const syncToday = () => {
      const live = clock();
      if (live !== get().today) set({ today: live });
    };
    /** Hands the state to the persister first; an edit it refuses is never applied to the screen. */
    const commit = (next: AppState, kind: SaveKind = "edit"): boolean => {
      syncToday();
      if (persisterNow.persist(next, kind) === false) {
        get().toast("error", REJECTED_EDIT_MESSAGE);
        return false;
      }
      set(kind === "import" ? (st) => ({ state: next, replaceEpoch: st.replaceEpoch + 1 }) : { state: next });
      return true;
    };
    /** Commits an import-like state and waits for its first save. "rejected" means the persister refused it (nothing changed on screen). */
    const importAndFlush = async (next: AppState): Promise<"saved" | "unsaved" | "rejected"> => {
      if (!commit(next, "import")) return "rejected";
      return (await persisterNow.flush()) ? "saved" : "unsaved";
    };
    /** The local copy was committed to the screen and queued; asking again only waits for its save instead of importing it a second time. */
    let uploadQueued = false;
    /** The queued upload is fully saved: only now is the local copy removed. Runs once, whichever save completed it. */
    const finishUpload = () => {
      const offer = options.migration;
      if (!offer || get().migration === "done") return;
      offer.clearLocal();
      uploadQueued = false;
      set({ migration: "done", migrationOffered: false });
      get().toast("success", "นำข้อมูลในเครื่องขึ้นบัญชีแล้ว");
    };
    afterSave = () => {
      if (uploadQueued) finishUpload();
    };
    /** Only a blank account is uploaded to, and only the plain upload of the whole local copy (an interrupted one resumes). */
    // A blank account's plan month is the month it was created in, so blankness is judged against the start date, not the live clock.
    const uploadIsPlain = () =>
      uploadQueued || (!options.migration?.cloudHasData && isBlankState(get().state, todayAtStart.slice(0, 7)));
    const mutate = (fn: (s: AppState) => AppState): boolean => commit(fn(get().state));
    const initialOffer = options.migration;
    const fail = (error: string) => {
      get().toast("error", error);
      return false;
    };
    return {
      state: initial,
      selectedMonth: options.month ?? todayAtStart.slice(0, 7),
      today: todayAtStart,
      refreshToday: syncToday,
      replaceEpoch: 0,
      persistenceOk: options.persistenceOk ?? true,
      backend: options.backend ?? "local",
      syncStatus: options.syncStatus ?? "local",
      syncMessage: null,
      syncRestorable: false,
      migration: !initialOffer || initialOffer.declined ? "none" : initialOffer.cloudHasData ? "hint" : "prompt",
      migrationOffered: initialOffer !== undefined,
      migrationNotice: options.migrationNotice ?? null,
      toasts: [],
      setMonth: (m) => {
        syncToday();
        set({ selectedMonth: m });
      },
      toast: (kind, text) => {
        const id = ++toastSeq;
        set((st) => ({ toasts: [...st.toasts, { id, kind, text }] }));
        setTimeout(() => get().dismissToast(id), 4000);
      },
      dismissToast: (id) => set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) })),
      run: (fn, okText) => {
        const r = fn(get().state);
        if (!r.ok) return fail(r.error);
        if (!commit(r.state)) return false;
        get().toast("success", okText);
        return true;
      },
      replaceState: async (s) => {
        const next = get().backend === "cloud" ? remapIdsForImport(s, get().state) : s;
        uploadQueued = false;
        const outcome = await importAndFlush(next);
        if (outcome === "unsaved") get().toast("error", IMPORT_UNSAVED_MESSAGE);
        return outcome === "saved";
      },
      resetAll: async () => {
        uploadQueued = false;
        const outcome = await importAndFlush(emptyStateFor(clock()));
        if (outcome === "saved") get().toast("info", "รีเซ็ตข้อมูลเป็นค่าว่างแล้ว");
        else if (outcome === "unsaved") get().toast("error", IMPORT_UNSAVED_MESSAGE);
        return outcome === "saved";
      },
      restoreRefusedRows: () => {
        const restored = persisterNow.restoreRefused?.(get().state);
        if (!restored) return;
        if (commit(restored)) get().toast("info", RESTORED_MESSAGE);
      },
      updateSettings: (patch) => mutate((s) => ({ ...s, settings: { ...s.settings, ...patch } })),
      upsertTransaction: (tx) => {
        const err = cmd.validateTransaction(tx);
        if (err) return err;
        if (!mutate((s) => ({ ...s, transactions: upsert(s.transactions, tx) }))) return REJECTED_EDIT_MESSAGE;
        return null;
      },
      deleteTransaction: (id) => mutate((s) => ({ ...s, transactions: s.transactions.filter((t) => t.id !== id) })),
      upsertDebt: (d) =>
        mutate((s) => {
          const isNew = !s.debts.some((x) => x.id === d.id);
          const debts = upsert(s.debts, d);
          // The debt-free goal baseline moves only when it is unset or a debt is added, never on edits.
          const baselineDebtSatang = isNew || s.settings.baselineDebtSatang <= 0
            ? totalDebtBalance({ debts, payments: [] }, { shortTermOnly: true })
            : s.settings.baselineDebtSatang;
          return { ...s, debts, settings: { ...s.settings, baselineDebtSatang } };
        }),
      deleteDebt: (id) =>
        mutate((s) => ({
          ...s,
          debts: s.debts.filter((d) => d.id !== id),
          payments: s.payments.filter((p) => p.debtId !== id),
        })),
      upsertGoal: (g) => mutate((s) => ({ ...s, goals: upsert(s.goals, g) })),
      deleteGoal: (id) => mutate((s) => ({ ...s, goals: s.goals.filter((g) => g.id !== id) })),
      upsertBudgetItem: (b) => mutate((s) => ({ ...s, budgetItems: upsert(s.budgetItems, b) })),
      addReceivable: (r) => {
        syncToday();
        const res = rcv.addReceivable(get().state, r, clock());
        if (!res.ok) return fail(res.error);
        return commit(res.state);
      },
      receive: (id, amount, on) => {
        syncToday();
        const r = rcv.receiveRepayment(get().state, id, amount, on, "web", clock());
        if (!r.ok) return fail(r.error);
        if (!commit(r.state)) return false;
        get().toast("success", "บันทึกการรับคืนแล้ว");
        return true;
      },
      updateReceivable: (id, patch) => {
        syncToday();
        const res = rcv.updateReceivable(get().state, id, patch, clock());
        if (!res.ok) return fail(res.error);
        if (!commit(res.state)) return false;
        get().toast("success", "แก้ไขลูกหนี้แล้ว");
        return true;
      },
      removeReceivable: (id, force) => {
        const r = rcv.removeReceivable(get().state, id, { force });
        if (!r.ok) return fail(r.error);
        if (!commit(r.state)) return false;
        get().toast("success", "ลบรายการแล้ว");
        return true;
      },
      voidRepayment: (id) => mutate((s) => rcv.voidRepayment(s, id, now())),
      acceptMigration: async () => {
        const offer = options.migration;
        if (!offer || get().migration !== "prompt") return;
        set({ migration: "uploading" });
        const upload = uploadQueued ? null : get().backend === "cloud" ? remapIdsForImport(offer.state, get().state) : offer.state;
        // The local copy is never touched until the first save of the uploaded state finished cleanly.
        const outcome = upload ? await importAndFlush(upload) : (await persisterNow.flush()) ? "saved" : "unsaved";
        if (outcome !== "rejected") uploadQueued = true;
        if (outcome === "saved") {
          finishUpload();
          return;
        }
        set({ migration: outcome === "rejected" ? "prompt" : "later" });
        if (outcome === "unsaved") get().toast("error", UPLOAD_UNSAVED_MESSAGE);
      },
      postponeMigration: () => {
        const status = get().migration;
        if (status === "prompt" || status === "hint") set({ migration: "later" });
      },
      declineMigration: () => {
        if (get().migration !== "prompt") return;
        options.migration?.markDeclined();
        set({ migration: "declined" });
      },
      reopenMigration: () => {
        const status = get().migration;
        if (!options.migration || !get().migrationOffered) return;
        if (status !== "none" && status !== "declined" && status !== "later") return;
        if (!uploadIsPlain()) {
          set({ migration: "hint" });
          return;
        }
        options.migration.clearDeclined();
        set({ migration: "prompt" });
      },
      localCopyUploadable: () => uploadIsPlain(),
      localCopyJson: () => (options.migration ? exportJson(options.migration.state) : null),
      invalidLocalRawJson: () => {
        const snapshot = options.invalidLocalRaw ?? null;
        if (snapshot === null) return null;
        try {
          return options.rereadInvalidLocalRaw?.() ?? snapshot;
        } catch {
          return snapshot;
        }
      },
    };
  });

  // Another tab's writes are watched only while something is subscribed, i.e. inside useSyncExternalStore.
  let subscribers = 0;
  let detach: (() => void) | null = null;
  const subscribe: FintrackStore["subscribe"] = (listener) => {
    const unsubscribe = api.subscribe(listener);
    subscribers += 1;
    if (subscribers === 1 && persister?.watchExternal) {
      detach = persister.watchExternal((state) =>
        // Another tab's copy replaces ours, so forms seeded from the old values must remount.
        api.setState((st) => ({ state, replaceEpoch: st.replaceEpoch + 1 })),
      );
    }
    return () => {
      unsubscribe();
      subscribers -= 1;
      if (subscribers === 0) {
        detach?.();
        detach = null;
      }
    };
  };
  return { ...api, subscribe };
}

export const StoreContext = createContext<FintrackStore | null>(null);

export function useStoreApi(): FintrackStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStore must be used inside StoreProvider");
  return store;
}

export function useStore(): Store;
export function useStore<T>(selector: (s: Store) => T): T;
export function useStore<T>(selector?: (s: Store) => T): T | Store {
  const api = useStoreApi();
  return useZustandStore(api, (s) => (selector ? selector(s) : s)) as T | Store;
}

/** True inside the provider, which only mounts once the state has been loaded (never on the server for local mode). */
export function useHydrated(): boolean {
  return useContext(StoreContext) !== null;
}
