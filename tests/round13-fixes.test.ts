import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCloudPersister, IMPORT_UNFINISHED_MESSAGE, LOCAL_KEY, serializeLocalState } from "@/features/finance/data/persist-storage";
import {
  CHILD_ELSEWHERE, dispositionOf, SESSION_EXPIRED_MESSAGE, HTTP_AUTH, HTTP_REFUSED, RepositoryError, saveState, SaveFailedError,
} from "@/features/finance/data/repository";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import { remapIdsForImport } from "@/features/finance/domain/import-ids";
import { isSessionExpiredMessage } from "@/features/finance/data/sync";
import { validateState } from "@/features/finance/domain/serialization";
import type { AppState, DebtPayment, Goal, ReceivableRepayment } from "@/features/finance/domain/types";
import { createCloudStore, type BrowserDeps } from "@/features/finance/store/create-stores";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeSupabase } from "./helpers/fake-supabase";
import { TODAY } from "./helpers/clock";

const NOW = new Date("2026-11-24T00:00:00Z");
const USER = "00000000-0000-4000-8000-000000000001";
const RETRY_MS = 10_000;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const linePayment = (debtId: string): DebtPayment => ({
  id: uuid(7001), debtId, month: "2026-11", kind: "partial", amountSatang: 10_000, discountSatang: 0,
  paidAt: "2026-11-24T10:00", note: "จาก LINE", voidedAt: null, source: "line",
});

const lineRepayment = (receivableId: string): ReceivableRepayment => ({
  id: uuid(7002), receivableId, amountSatang: 50, receivedOn: "2026-11-24", note: "จาก LINE", voidedAt: null, source: "line",
});

function browser(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const storage = {
    getItem: vi.fn((k: string) => files.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void files.set(k, v)),
    removeItem: vi.fn((k: string) => void files.delete(k)),
  };
  const deps: BrowserDeps = { storage: () => storage, subscribeStorage: () => () => {} };
  return { files, deps };
}

/** `cloud` is what the account holds, `loaded` is the part the tab loaded. */
async function openTab(cloud: AppState, loaded: AppState, options: Parameters<typeof fakeSupabase>[0] = {}, local?: AppState) {
  const db = fakeSupabase(options);
  await saveState(db.client, USER, null, cloud);
  const b = browser(local ? { [LOCAL_KEY]: serializeLocalState(local) } : {});
  const store = createCloudStore({ kind: "ready", userId: USER, state: loaded }, b.deps, { getClient: () => db.client }, TODAY);
  return { db, store, b };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the session-expired notice", () => {
  it("should say the pending edits are not saved and point to Export JSON, not promise they stay on the page", () => {
    expect(SESSION_EXPIRED_MESSAGE).toContain("ยังไม่ได้บันทึกขึ้นบัญชี");
    expect(SESSION_EXPIRED_MESSAGE).toContain("การรีโหลดหรือเข้าสู่ระบบใหม่จะทำให้การแก้ไขที่ยังไม่บันทึกหายไป");
    expect(SESSION_EXPIRED_MESSAGE).toContain("ส่งออก JSON");
    expect(SESSION_EXPIRED_MESSAGE).not.toContain("ยังอยู่บนหน้านี้");
  });

  it("should offer the export action only for the expired-session message", () => {
    expect(isSessionExpiredMessage(SESSION_EXPIRED_MESSAGE)).toBe(true);
    expect(isSessionExpiredMessage(null)).toBe(false);
    expect(isSessionExpiredMessage("บันทึกข้อมูลไม่สำเร็จ ระบบจะลองใหม่อัตโนมัติ")).toBe(false);
  });
});

describe("remapIdsForImport with upper-case ids", () => {
  it("should resolve a payment whose debtId is upper case to the renamed debt", () => {
    const file = createNov2026State(NOW);
    const debt = file.debts[0];
    file.payments = [{ ...linePayment(debt.id.toUpperCase()), source: "web" }];
    const out = remapIdsForImport(file, createEmptyState(NOW));
    expect(out.payments[0].debtId).toBe(out.debts[0].id);
    expect(out.payments[0].debtId.toLowerCase()).not.toBe(debt.id.toLowerCase());
    expect(validateState(out).ok).toBe(true);
  });

  it("should keep the id the current state owns when the file spells it in upper case", () => {
    const current = createNov2026State(NOW);
    const file: AppState = { ...createEmptyState(NOW), debts: [{ ...current.debts[0], id: current.debts[0].id.toUpperCase() }] };
    expect(remapIdsForImport(file, current).debts[0].id).toBe(current.debts[0].id);
  });
});

describe("a newer edit made while a save is in flight and a refused row exists", () => {
  it("should save the newer edit by itself after the in-flight save succeeds", async () => {
    const base = createNov2026State(NOW);
    const bad: Goal = { ...base.goals[0], id: uuid(600), name: "BAD" };
    const withBad: AppState = { ...base, goals: [...base.goals, bad] };
    const edit = (minReserveSatang: number): AppState => ({ ...withBad, settings: { ...withBad.settings, minReserveSatang } });
    let release: () => void = () => undefined;
    const afters: AppState[] = [];
    const save = vi.fn(async (_client: unknown, _user: string, _before: AppState | null, after: AppState) => {
      afters.push(after);
      if (afters.length === 1) {
        throw new SaveFailedError([{ table: "goals", op: "upsert", id: bad.id, label: 'เป้าหมาย "BAD"', detail: "range", code: "22003" }], base, 0);
      }
      if (afters.length === 2) await new Promise<void>((resolve) => { release = resolve; });
    });
    const persister = createCloudPersister("user-1", base, { getClient: () => ({}) as never, save, createSettings: async () => true, setStatus: vi.fn() });

    persister.persist(withBad, "edit");
    await vi.advanceTimersByTimeAsync(800);
    expect(save).toHaveBeenCalledTimes(1);

    persister.persist(edit(1), "edit");
    await vi.advanceTimersByTimeAsync(800);
    expect(save).toHaveBeenCalledTimes(2);
    persister.persist(edit(2), "edit");
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(2);

    release();
    await vi.advanceTimersByTimeAsync(800);
    expect(save).toHaveBeenCalledTimes(3);
    expect(afters[2].settings.minReserveSatang).toBe(2);
    expect(afters[2].goals.some((g) => g.id === bad.id)).toBe(false);
  });
});

describe("HTTP statuses without a database code", () => {
  const goalsAnswer = (status: number) => ({ http: (table: string) => (table === "goals" ? { status, message: '{"message":"Invalid JWT"}' } : null) });

  it.each([401, 403])("should keep %s transient, name the expired session and refuse no row", async (status) => {
    const db = fakeSupabase(goalsAnswer(status));
    const error = await saveState(db.client, USER, null, createNov2026State(NOW)).then(() => null, (e: unknown) => e);
    expect(error).not.toBeInstanceOf(SaveFailedError);
    expect(error).toBeInstanceOf(RepositoryError);
    expect((error as RepositoryError).code).toBe(HTTP_AUTH);
    expect((error as RepositoryError).userMessage).toBe(SESSION_EXPIRED_MESSAGE);
    expect(dispositionOf({ message: "", code: HTTP_AUTH })).toBe("transient");
  });

  it("should keep a code-less 404 transient with the usual retry text", async () => {
    const db = fakeSupabase(goalsAnswer(404));
    const error = await saveState(db.client, USER, null, createNov2026State(NOW)).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(RepositoryError);
    expect(error).not.toBeInstanceOf(SaveFailedError);
    expect((error as RepositoryError).userMessage).not.toContain("เซสชัน");
  });

  it.each([400, 413, 414, 431])("should refuse the rows for good on a code-less %s", async (status) => {
    const db = fakeSupabase(goalsAnswer(status));
    const error = await saveState(db.client, USER, null, createNov2026State(NOW)).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(new Set((error as SaveFailedError).failures.map((f) => f.code))).toEqual(new Set([HTTP_REFUSED]));
  });

  it("should show the session notice, refuse nothing and save by itself once the token works again", async () => {
    const loaded = createNov2026State(NOW);
    const answer = { on: false };
    const { db, store, b } = await openTab(loaded, loaded, {
      http: (table) => (answer.on && table === "goals" ? { status: 401, message: '{"message":"Invalid JWT"}' } : null),
    });
    const goal = loaded.goals[0];
    answer.on = true;
    store.getState().upsertGoal({ ...goal, name: "renamed" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().syncMessage).toBe(SESSION_EXPIRED_MESSAGE);
    expect(store.getState().syncRestorable).toBe(false);
    expect(isSessionExpiredMessage(store.getState().syncMessage)).toBe(true);
    expect(b.files.size).toBe(0);

    answer.on = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(store.getState().syncStatus).toBe("saved");
    expect(db.table("goals").get(goal.id)?.name).toBe("renamed");
  });
});

describe("deleting a parent that has children created elsewhere", () => {
  it("should keep a debt whose payment LINE recorded, keep the payment, save the other edits and restore the debt on request", async () => {
    const loaded = createNov2026State(NOW);
    const debt = loaded.debts[0];
    const ownPayment: DebtPayment = { ...linePayment(debt.id), id: uuid(7100), source: "web", month: "2026-10", note: "mine" };
    const known: AppState = { ...loaded, payments: [ownPayment] };
    const cloud: AppState = { ...known, payments: [ownPayment, linePayment(debt.id)] };
    const { db, store } = await openTab(cloud, known);

    store.getState().deleteDebt(debt.id);
    store.getState().updateSettings({ minReserveSatang: 4242 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(db.table("debts").has(debt.id)).toBe(true);
    expect(db.table("debt_payments").has(uuid(7001))).toBe(true);
    // A held parent keeps the payments this tab knew about too; deleting them would leave the debt with a changed balance.
    expect(db.table("debt_payments").has(ownPayment.id)).toBe(true);
    expect(db.table("user_settings").get(USER)?.min_reserve_satang).toBe(4242);
    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().syncMessage).toContain(`ข้ามการลบ หนี้ "${debt.code}" เพราะมีรายการชำระที่ไม่ได้มาจากหน้านี้ผูกอยู่ (เช่น LINE หรืออุปกรณ์อื่น) หรือบันทึกก่อนหน้ายังไม่ยืนยัน — โหลดหน้าใหม่แล้วลองอีกครั้ง`);
    expect(store.getState().syncRestorable).toBe(true);
    expect(dispositionOf({ message: "", code: CHILD_ELSEWHERE })).toBe("row");
    const deletesAfter = db.calls.filter((c) => c.op === "delete" && c.table === "debts").length;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(db.calls.filter((c) => c.op === "delete" && c.table === "debts")).toHaveLength(deletesAfter);

    store.getState().restoreRefusedRows();
    const screen = store.getState().state;
    expect(screen.debts.some((d) => d.id === debt.id)).toBe(true);
    expect(screen.payments.map((p) => p.id)).toEqual([ownPayment.id]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getState().syncStatus).toBe("saved");
    expect(db.table("debt_payments").has(ownPayment.id)).toBe(true);
    expect(db.table("debt_payments").has(uuid(7001))).toBe(true);
  });

  it("should delete the debt with its payments when nothing was added elsewhere", async () => {
    const loaded = createNov2026State(NOW);
    const debt = loaded.debts[0];
    const ownPayment: DebtPayment = { ...linePayment(debt.id), id: uuid(7100), source: "web", month: "2026-10" };
    const known: AppState = { ...loaded, payments: [ownPayment] };
    const { db, store } = await openTab(known, known);

    store.getState().deleteDebt(debt.id);
    await vi.advanceTimersByTimeAsync(1000);

    expect(store.getState().syncStatus).toBe("saved");
    expect(db.table("debts").has(debt.id)).toBe(false);
    expect(db.ids("debt_payments")).toEqual([]);
    const checks = db.calls.filter((c) => c.op === "select" && c.table === "debt_payments");
    expect(checks.map((c) => c.from)).toEqual([0, 1]);
    expect(checks.map((c) => c.rows)).toEqual([1, 0]);
  });

  it("should keep the debt when the server caps a page below the page size and the LINE payment sits after the cap", async () => {
    const loaded = createNov2026State(NOW);
    const debt = loaded.debts[0];
    const own = (n: number): DebtPayment => ({ ...linePayment(debt.id), id: uuid(8000 + n), source: "web", month: "2026-10", note: `own ${n}` });
    const ownPayments = Array.from({ length: 450 }, (_, n) => own(n));
    const known: AppState = { ...loaded, payments: ownPayments };
    const cloud: AppState = { ...known, payments: [...ownPayments, linePayment(debt.id)] };
    const { db, store } = await openTab(cloud, known, { maxRows: 400 });

    store.getState().deleteDebt(debt.id);
    await vi.advanceTimersByTimeAsync(1000);

    expect(db.table("debts").has(debt.id)).toBe(true);
    expect(db.table("debt_payments").has(uuid(7001))).toBe(true);
    expect(store.getState().syncMessage).toContain(`ข้ามการลบ หนี้ "${debt.code}"`);
  });

  it("should keep a receivable whose repayment LINE recorded and say so with the repayment wording", async () => {
    const loaded: AppState = {
      ...createEmptyState(NOW),
      receivables: [{
        id: uuid(7200), person: "สมชาย", description: "", principalSatang: 100_000, lentOn: "2026-11-01", dueDate: null,
        createdAt: "2026-11-01T00:00:00.000Z",
      }],
    };
    const cloud: AppState = { ...loaded, receivableRepayments: [lineRepayment(uuid(7200))] };
    const { db, store } = await openTab(cloud, loaded);

    store.getState().removeReceivable(uuid(7200), true);
    await vi.advanceTimersByTimeAsync(1000);

    expect(db.table("receivables").has(uuid(7200))).toBe(true);
    expect(db.table("receivable_repayments").has(uuid(7002))).toBe(true);
    expect(store.getState().syncMessage).toContain("ข้ามการลบ");
    expect(store.getState().syncMessage).toContain("รายการรับคืนที่ไม่ได้มาจากหน้านี้ผูกอยู่");
  });
});

describe("the unfinished import text", () => {
  it("should say that importing the same file again saves the account to match the file", () => {
    expect(IMPORT_UNFINISHED_MESSAGE).toContain("ระบบจะบันทึกให้ตรงกับไฟล์");
    expect(IMPORT_UNFINISHED_MESSAGE).not.toContain("เติมให้ครบ");
  });
});
