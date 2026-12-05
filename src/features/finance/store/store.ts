"use client";

import { createContext, useContext } from "react";
import { createStore, useStore as useZustandStore, type StoreApi } from "zustand";
import * as assetCmd from "../domain/assets";
import { bangkokMonth, bangkokNowISO, bangkokToday } from "../domain/bangkok-time";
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
import { newId } from "@/lib/uuid";

export interface Toast { id: number; kind: "success" | "error" | "info"; text: string }

export type MigrationStatus = "none" | "prompt" | "hint" | "uploading" | "later" | "declined" | "done";

export interface MigrationOffer {
  state: AppState;
  cloudHasData: boolean;
  declined: boolean;
  clearLocal: () => void;
  markDeclined: () => void;
  clearDeclined: () => void;
}

export const IMPORT_UNSAVED_MESSAGE = "แสดงข้อมูลใหม่บนหน้าจอแล้ว แต่ยังบันทึกไม่ครบ ดูสถานะการซิงก์ด้านบน ระบบจะลองใหม่เองถ้าเป็นข้อผิดพลาดชั่วคราว";
export const UPLOAD_UNSAVED_MESSAGE = "แสดงข้อมูลในเครื่องบนหน้าจอแล้ว แต่ยังบันทึกขึ้นบัญชีไม่ครบ ข้อมูลในเครื่องยังอยู่ ดูสถานะการซิงก์ด้านบน เมื่อบันทึกครบ ระบบจะลบสำเนาในเครื่องให้เอง";

export const LOCAL_COPY_HINT_TEXT =
  "บัญชีนี้มีข้อมูลหรือการตั้งค่าที่ไม่ใช่ค่าเริ่มต้นอยู่แล้ว ระบบจึงไม่นำข้อมูลในเครื่องขึ้นให้อัตโนมัติเพื่อกันข้อมูลหาย ปุ่ม \"ส่งออกข้อมูลในเครื่อง\" จะบันทึกข้อมูลที่เก็บไว้ในเครื่องนี้เป็นไฟล์ JSON " +
  "หากต้องการนำไปใช้ต้องรู้ว่า การนำเข้าที่หน้า ตั้งค่า จะทำให้รายการที่แสดงอยู่ตอนนี้ถูกแทนที่ด้วยไฟล์ รายการที่ไม่มีในไฟล์จะถูกลบ " +
  "(ยกเว้นรายการที่ถูกเพิ่มจากที่อื่นหลังเปิดหน้านี้) รายการที่ลบไม่ได้เพราะมีข้อมูลจากที่อื่นผูกอยู่จะถูกเก็บไว้และแจ้งเหตุผล ควรส่งออกข้อมูลบัญชีปัจจุบันเก็บไว้ก่อนเสมอ";

export const RESTORED_MESSAGE = "กู้คืนรายการที่ลบไม่สำเร็จกลับมาแสดงแล้ว";

export const REJECTED_EDIT_MESSAGE = "บันทึกการแก้ไขไม่ได้ เพราะบัญชีนี้มีข้อมูลที่ใหม่กว่า กรุณารีเฟรชหน้าแล้วแก้ไขอีกครั้ง";

export interface Store {
  state: AppState;
  selectedMonth: MonthKey;
  today: string;
  refreshToday: () => void;
  persistenceOk: boolean;
  backend: SyncBackend;
  syncStatus: SyncStatus;
  syncMessage: string | null;
  syncRestorable: boolean;
  replaceEpoch: number;
  migration: MigrationStatus;
  migrationOffered: boolean;
  migrationNotice: string | null;
  toasts: Toast[];
  setMonth: (m: MonthKey) => void;
  toast: (kind: Toast["kind"], text: string) => void;
  dismissToast: (id: number) => void;
  run: (fn: (s: AppState) => CommandResult, okText: string) => boolean;
  replaceState: (s: AppState) => Promise<boolean>;
  resetAll: () => Promise<boolean>;
  restoreRefusedRows: () => void;
  updateSettings: (patch: Partial<Settings>) => void;
  upsertTransaction: (tx: Transaction) => string | null;
  deleteTransaction: (id: string) => void;
  deleteTransactions: (ids: readonly string[]) => number;
  upsertDebt: (d: Debt) => void;
  deleteDebt: (id: string) => void;
  upsertGoal: (g: Goal) => void;
  deleteGoal: (id: string) => void;
  upsertBudgetItem: (b: BudgetItem) => void;
  addReceivable: (r: Receivable) => boolean;
  receive: (id: string, amountSatang: number, on: string) => boolean;
  removeReceivable: (id: string, force: boolean) => boolean;
  updateReceivable: (id: string, patch: rcv.ReceivablePatch) => boolean;
  voidRepayment: (id: string) => void;
  saveAsset: (input: assetCmd.AssetInput, id?: string) => AssetSaveOutcome;
  deleteAsset: (id: string) => boolean;
  acceptMigration: () => Promise<void>;
  postponeMigration: () => void;
  declineMigration: () => void;
  reopenMigration: () => void;
  localCopyUploadable: () => boolean;
  localCopyJson: () => string | null;
  invalidLocalRawJson: () => string | null;
}

export type AssetSaveOutcome = { ok: true; id: string } | { ok: false; error: string; field: assetCmd.AssetField };

export type FintrackStore = StoreApi<Store>;

export interface FintrackStoreOptions {
  backend?: SyncBackend;
  persistenceOk?: boolean;
  syncStatus?: SyncStatus;
  migration?: MigrationOffer;
  migrationNotice?: string | null;
  invalidLocalRaw?: string | null;
  rereadInvalidLocalRaw?: () => string | null;
  month?: MonthKey;
  clock?: () => string;
  instant?: () => string;
  today?: string;
  firstRenderToday?: string;
}

const now = () => bangkokNowISO();
let toastSeq = 0;

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  return list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];
}

export function createFintrackStore(
  initial: AppState,
  makePersister: (setStatus: SetStatus, onSaved: () => void) => Persister,
  options: FintrackStoreOptions = {},
): FintrackStore {
  const clock = options.clock ?? (options.today !== undefined ? (() => options.today as string) : bangkokToday);
  const todayAtStart = options.firstRenderToday ?? clock();
  const instant = options.instant ?? (() => new Date().toISOString());
  let persister = null as Persister | null;
  let afterSave: () => void = () => {};
  const api = createStore<Store>()((set, get) => {
    const persisterNow = makePersister((status, message = null, restorable = false) =>
      set((st) => ({
        syncStatus: status,
        syncMessage: status === "saving" && message === null ? st.syncMessage : message,
        syncRestorable: status === "error" ? restorable : status === "saving" && message === null && st.syncRestorable,
        persistenceOk: st.backend === "local" ? status !== "error" : st.persistenceOk,
      })),
      () => afterSave(),
    );
    persister = persisterNow;
    const syncToday = () => {
      const live = clock();
      if (live !== get().today) set({ today: live });
    };
    const commit = (next: AppState, kind: SaveKind = "edit"): boolean => {
      syncToday();
      if (persisterNow.persist(next, kind) === false) {
        get().toast("error", REJECTED_EDIT_MESSAGE);
        return false;
      }
      set(kind === "import" ? (st) => ({ state: next, replaceEpoch: st.replaceEpoch + 1 }) : { state: next });
      return true;
    };
    const importAndFlush = async (next: AppState): Promise<"saved" | "unsaved" | "rejected"> => {
      if (!commit(next, "import")) return "rejected";
      return (await persisterNow.flush()) ? "saved" : "unsaved";
    };
    let uploadQueued = false;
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
      deleteTransactions: (ids) => {
        const doomed = new Set(ids);
        const current = get().state;
        const kept = current.transactions.filter((t) => !doomed.has(t.id));
        const removed = current.transactions.length - kept.length;
        if (removed === 0) return 0;
        return commit({ ...current, transactions: kept }) ? removed : 0;
      },
      upsertDebt: (d) =>
        mutate((s) => {
          const isNew = !s.debts.some((x) => x.id === d.id);
          const debts = upsert(s.debts, d);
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
      saveAsset: (input, id) => {
        syncToday();
        const at = instant();
        const month = bangkokMonth(new Date(at));
        const res = id === undefined
          ? assetCmd.addAsset(get().state, newId(), input, month, at)
          : assetCmd.updateAsset(get().state, id, input, month, at);
        if (!res.ok) return { ok: false, error: res.error, field: res.field };
        if (!commit(res.state)) return { ok: false, error: REJECTED_EDIT_MESSAGE, field: "general" };
        get().toast("success", id === undefined ? "เพิ่มสินทรัพย์แล้ว" : "แก้ไขสินทรัพย์แล้ว");
        return { ok: true, id: res.asset.id };
      },
      deleteAsset: (id) => {
        const res = assetCmd.removeAsset(get().state, id);
        if (!res.ok) return fail(res.error);
        if (!commit(res.state)) return false;
        get().toast("success", "ลบสินทรัพย์แล้ว");
        return true;
      },
      acceptMigration: async () => {
        const offer = options.migration;
        if (!offer || get().migration !== "prompt") return;
        set({ migration: "uploading" });
        const upload = uploadQueued ? null : get().backend === "cloud" ? remapIdsForImport(offer.state, get().state) : offer.state;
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

  let subscribers = 0;
  let detach: (() => void) | null = null;
  const subscribe: FintrackStore["subscribe"] = (listener) => {
    const unsubscribe = api.subscribe(listener);
    subscribers += 1;
    if (subscribers === 1 && persister?.watchExternal) {
      detach = persister.watchExternal((state) =>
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

export function useHydrated(): boolean {
  return useContext(StoreContext) !== null;
}
