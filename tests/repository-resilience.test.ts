import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stateToRows } from "@/features/finance/data/mappers";
import { createCloudPersister, RETRY_MS, SAVE_DEBOUNCE_MS } from "@/features/finance/data/persist-storage";
import {
  dispositionOf, isPermanentCode, loadState, PARENT_REFUSED, RepositoryError, SaveFailedError, saveState,
  stateAfterPartialSave, userMessageOf,
} from "@/features/finance/data/repository";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import { INT4_MAX } from "@/features/finance/domain/limits";
import type { AppState, Debt } from "@/features/finance/domain/types";
import { newId } from "@/lib/uuid";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeSupabase, schemaUniqueKeys, type Row } from "./helpers/fake-supabase";

const USER = "00000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-11-24T00:00:00Z");
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function bigState(count: number): AppState {
  const base = createEmptyState(NOW);
  const debts: Debt[] = Array.from({ length: count }, (_, i) => ({
    id: uuid(1_000_000 + i), code: `D-${i}`, name: `หนี้ ${i}`, provider: "-", group: "other", monthlyPaymentSatang: 100,
    remainingInstallments: 2, totalInstallments: 2, firstDueMonth: "2026-11", dueDay: null, aprPercent: null,
    allowPartial: false, shortTerm: true, paidOnBehalf: false, createdAt: "2026-11-01T00:00:00.000Z",
  }));
  return {
    ...base,
    budgetItems: Array.from({ length: count }, (_, i) => ({
      id: uuid(2_000_000 + i), name: `b${i}`, kind: "fixed" as const, amountSatang: 1, categoryIds: [], dueDay: null,
    })),
    debts,
    payments: debts.map((d, i) => ({
      id: uuid(3_000_000 + i), debtId: d.id, month: "2026-11", kind: "installment" as const, amountSatang: 100,
      discountSatang: 0, paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web" as const,
    })),
    transactions: Array.from({ length: count }, (_, i) => ({
      id: uuid(4_000_000 + i), type: "expense" as const, amountSatang: 100 + i, occurredAt: "2026-11-24T09:30",
      categoryId: "food", paymentMethod: "cash", note: "", tags: [], recurrence: "none" as const,
      recurrenceUntil: null, source: "web" as const,
    })),
    goals: Array.from({ length: count }, (_, i) => ({
      id: uuid(5_000_000 + i), name: `g${i}`, kind: "custom" as const, targetSatang: 1, sortOrder: i,
    })),
    receivables: Array.from({ length: count }, (_, i) => ({
      id: uuid(6_000_000 + i), person: `p${i}`, description: "", principalSatang: 100, lentOn: "2026-11-01",
      dueDate: null, createdAt: "2026-11-01T00:00:00.000Z",
    })),
    receivableRepayments: Array.from({ length: count }, (_, i) => ({
      id: uuid(7_000_000 + i), receivableId: uuid(6_000_000 + i), amountSatang: 10, receivedOn: "2026-11-02",
      note: "", voidedAt: null, source: "web" as const,
    })),
  };
}

const newTransaction = (note: string): AppState["transactions"][number] => ({
  id: newId(), type: "expense", amountSatang: 100, occurredAt: "2026-11-24T09:30", categoryId: "food", paymentMethod: "cash",
  note, tags: [], recurrence: "none", recurrenceUntil: null, source: "web",
});

function seedAll(db: ReturnType<typeof fakeSupabase>, state: AppState) {
  const rows = stateToRows(state, USER);
  if (rows.settings) db.seed("user_settings", [rows.settings as unknown as Row]);
  for (const name of [
    "budget_items", "debts", "receivables", "goals", "transactions", "debt_payments", "receivable_repayments",
  ] as const) db.seed(name, rows[name] as unknown as Row[]);
}

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

describe("loadState paging", () => {
  it("should return all 2,500 rows of every table when the server caps a response at 1,000 rows", async () => {
    const db = fakeSupabase({ maxRows: 1000 });
    seedAll(db, bigState(2500));
    const loaded = await loadState(db.client, USER);
    expect(loaded?.debts).toHaveLength(2500);
    expect(loaded?.payments).toHaveLength(2500);
    expect(loaded?.transactions).toHaveLength(2500);
    expect(loaded?.budgetItems).toHaveLength(2500);
    expect(loaded?.goals).toHaveLength(2500);
    expect(loaded?.receivables).toHaveLength(2500);
    expect(loaded?.receivableRepayments).toHaveLength(2500);
    expect(new Set(loaded?.transactions.map((t) => t.id)).size).toBe(2500);
  });

  it("should still return everything when the server caps responses below the requested page size", async () => {
    const db = fakeSupabase({ maxRows: 400 });
    seedAll(db, bigState(1300));
    expect((await loadState(db.client, USER))?.transactions).toHaveLength(1300);
  });

  it("should request every page with a stable order that ends in id", async () => {
    const db = fakeSupabase({ maxRows: 1000 });
    seedAll(db, bigState(1001));
    await loadState(db.client, USER);
    const transactionPages = db.calls.filter((c) => c.op === "select" && c.table === "transactions");
    expect(transactionPages.map((c) => c.from)).toEqual([0, 1000, 1001]);
    expect(transactionPages.map((c) => c.rows)).toEqual([1000, 1, 0]);
  });

  it("should return null for an account with no settings row", async () => {
    expect(await loadState(fakeSupabase().client, USER)).toBeNull();
  });
});

describe("saveState with a row the database refuses for good", () => {
  const tooMany = (table: string, row: Row): { message: string; code: string } | null =>
    table === "debts" && Number(row.remaining_installments) > INT4_MAX
      ? { message: 'value "9999999999" is out of range for type integer (debts_remaining)', code: "22003" }
      : null;

  const loaded = () => createNov2026State(NOW);

  it("should save every other table and then throw an error that names the refused debt", async () => {
    const db = fakeSupabase({ refuse: tooMany });
    const before = loaded();
    seedAll(db, before);
    const after: AppState = {
      ...before,
      debts: before.debts.map((d, i) => (i === 0 ? { ...d, remainingInstallments: INT4_MAX + 1 } : d)),
      transactions: [...before.transactions, newTransaction("ใหม่")],
      goals: [...before.goals, { id: newId(), name: "เป้าใหม่", kind: "custom", targetSatang: 5, sortOrder: 99 }],
    };
    const error = await saveState(db.client, USER, before, after).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaveFailedError);
    const failed = error as SaveFailedError;
    expect(failed.failures).toHaveLength(1);
    expect(failed.failures[0]).toMatchObject({ table: "debts", op: "upsert", id: before.debts[0].id });
    expect(failed.userMessage).toContain(`หนี้ "${before.debts[0].code}"`);
    expect(failed.userMessage).not.toMatch(/debts_remaining|out of range|integer/);
    expect(failed.detail).toContain("22003");
    expect(failed.detail).not.toContain("out of range");
    expect(db.ids("transactions")).toHaveLength(after.transactions.length);
    expect(db.ids("goals")).toHaveLength(after.goals.length);
  });

  it("should isolate the one bad row so the other rows of the same chunk are saved", async () => {
    const db = fakeSupabase({ refuse: tooMany });
    const before = loaded();
    seedAll(db, before);
    const after: AppState = {
      ...before,
      debts: before.debts.map((d, i) => ({ ...d, monthlyPaymentSatang: d.monthlyPaymentSatang + 1, ...(i === 2 ? { remainingInstallments: INT4_MAX + 1 } : {}) })),
    };
    await expect(saveState(db.client, USER, before, after)).rejects.toBeInstanceOf(SaveFailedError);
    const stored = [...db.table("debts").values()];
    const byId = new Map(stored.map((r) => [r.id, r]));
    expect(byId.get(before.debts[0].id)?.monthly_payment_satang).toBe(before.debts[0].monthlyPaymentSatang + 1);
    expect(byId.get(before.debts[2].id)?.monthly_payment_satang).toBe(before.debts[2].monthlyPaymentSatang);
  });

  it("should report what the cloud holds so a retry sends only the refused row", () => {
    const before = loaded();
    const bad = { ...before.debts[0], remainingInstallments: INT4_MAX + 1 };
    const added = { ...before.debts[1], id: newId(), code: "NEW-1" };
    const after: AppState = { ...before, debts: [bad, ...before.debts.slice(1), added] };
    const saved = stateAfterPartialSave(before, after, [
      { table: "debts", op: "upsert", id: bad.id, label: "x", detail: "" },
      { table: "debts", op: "upsert", id: added.id, label: "y", detail: "" },
    ]);
    expect(saved.debts.find((d) => d.id === bad.id)).toEqual(before.debts[0]);
    expect(saved.debts.some((d) => d.id === added.id)).toBe(false);
    expect(saved.debts).toHaveLength(before.debts.length);
  });

  it("should abort without per-row retries on a network error and expose no raw text", async () => {
    const db = fakeSupabase({ networkDown: (t) => t === "goals" });
    const before = loaded();
    seedAll(db, before);
    const after: AppState = {
      ...before,
      goals: [...before.goals, { id: newId(), name: "เป้าใหม่", kind: "custom", targetSatang: 5, sortOrder: 99 }],
    };
    const error = await saveState(db.client, USER, before, after).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RepositoryError);
    expect(error).not.toBeInstanceOf(SaveFailedError);
    expect((error as RepositoryError).userMessage).toBe("บันทึกข้อมูลไม่สำเร็จ ระบบจะลองใหม่อัตโนมัติ");
    expect((error as RepositoryError).userMessage).not.toContain("fetch");
    expect(db.calls.filter((c) => c.op === "upsert" && c.table === "goals")).toHaveLength(1);
  });

  it("should never turn an unknown thrown value into user text", () => {
    expect(userMessageOf(new Error('violates check constraint "debts_x"'), "ทั่วไป")).toBe("ทั่วไป");
  });
});

describe("cloud persister with a permanently refused row", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const refusingBigDebts = (isRefusing: () => boolean) =>
    fakeSupabase({
      refuse: (table, row) =>
        isRefusing() && table === "debts" && Number(row.remaining_installments) > INT4_MAX ? { message: "out of range", code: "22003" } : null,
    });
  const upsertCalls = (db: ReturnType<typeof fakeSupabase>) => db.calls.filter((c) => c.op === "upsert");

  it("should keep the rest of the account saved and not retry the refused row until the user changes it", async () => {
    let refuseBad = true;
    const db = refusingBigDebts(() => refuseBad);
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const setStatus = vi.fn();
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus });
    const bad = { ...loaded.debts[0], remainingInstallments: INT4_MAX + 1 };
    const edited: AppState = {
      ...loaded,
      debts: [bad, ...loaded.debts.slice(1)],
      transactions: [...loaded.transactions, newTransaction("ยังบันทึกได้")],
    };
    persister.persist(edited, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    expect(db.ids("transactions")).toHaveLength(edited.transactions.length);
    const status = setStatus.mock.calls.at(-1);
    expect(status?.[0]).toBe("error");
    expect(status?.[1]).toContain(`หนี้ "${loaded.debts[0].code}"`);

    const writesBefore = upsertCalls(db).length;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(upsertCalls(db)).toHaveLength(writesBefore);
    expect(setStatus.mock.calls.at(-1)?.[0]).toBe("error");
    expect(await persister.flush()).toBe(false);
    expect(upsertCalls(db)).toHaveLength(writesBefore);

    const stillBad = { ...bad, remainingInstallments: INT4_MAX + 2 };
    persister.persist({ ...edited, debts: [stillBad, ...loaded.debts.slice(1)] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(upsertCalls(db).slice(writesBefore)).toEqual([{ op: "upsert", table: "debts", rows: 1 }]);
    expect(setStatus.mock.calls.at(-1)?.[0]).toBe("error");

    refuseBad = false;
    persister.persist({ ...edited, debts: [{ ...bad, remainingInstallments: 5 }, ...loaded.debts.slice(1)] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("debts").get(bad.id)?.remaining_installments).toBe(5);
    expect(await persister.flush()).toBe(true);
  });

  it("should delete a refused row from the retry set when the user deletes it, and delete it in the cloud", async () => {
    const db = refusingBigDebts(() => true);
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const setStatus = vi.fn();
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus });
    const bad = { ...loaded.debts[0], remainingInstallments: INT4_MAX + 1 };
    persister.persist({ ...loaded, debts: [bad, ...loaded.debts.slice(1)] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus.mock.calls.at(-1)?.[0]).toBe("error");

    persister.persist({ ...loaded, debts: loaded.debts.slice(1), payments: loaded.payments.filter((p) => p.debtId !== bad.id) }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(db.table("debts").has(bad.id)).toBe(false);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
  });

  it("should send a child again once its refused parent is fixed, not freeze it with the parent", async () => {
    let refuseNew = true;
    const db = fakeSupabase({
      refuse: (table, row) => (refuseNew && table === "debts" && row.code === "NEW-1" ? { message: "check", code: "23514" } : null),
    });
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const setStatus = vi.fn();
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus });
    const parent = { ...loaded.debts[0], id: newId(), code: "NEW-1" };
    const child = {
      id: newId(), debtId: parent.id, month: "2026-11", kind: "installment" as const, amountSatang: 100, discountSatang: 0,
      paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web" as const,
    };
    const withBoth: AppState = { ...loaded, debts: [...loaded.debts, parent], payments: [...loaded.payments, child] };
    persister.persist(withBoth, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(db.table("debt_payments").has(child.id)).toBe(false);
    expect(setStatus.mock.calls.at(-1)?.[1]).toContain("ข้ามรายการ เพราะรายการหลักถูกปฏิเสธ");

    refuseNew = false;
    persister.persist({ ...withBoth, debts: [...loaded.debts, { ...parent, name: "แก้แล้ว" }] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("debts").has(parent.id)).toBe(true);
  });
});

describe("classifying database errors", () => {
  it.each([
    ["22003", "row"], ["22P02", "row"], ["23502", "row"], ["23503", "row"], ["23505", "row"], ["23514", "row"],
    ["42501", "row"], ["P0001", "row"], ["P0002", "row"], ["P0004", "row"], ["21000", "row"], ["21001", "row"],
    ["42703", "table"], ["42P01", "table"], ["42883", "table"], ["PGRST204", "table"], ["PGRST100", "table"],
    ["PGRST102", "table"], ["PGRST200", "table"], ["PGRST205", "table"],
    ["40001", "transient"], ["40P01", "transient"], ["53300", "transient"], ["57014", "transient"], ["08006", "transient"],
    ["PGRST301", "transient"], ["PGRST000", "transient"], ["XX000", "transient"], ["", "transient"],
  ] as const)("should classify %s as %s", (code, expected) => {
    expect(dispositionOf({ message: "x", code })).toBe(expected);
    expect(isPermanentCode(code)).toBe(expected !== "transient");
  });

  it.each([
    ['permission denied for column "line_user_id" of relation "user_settings"', "table"],
    ["permission denied for table debts", "table"],
    ['new row violates row-level security policy for table "debts"', "row"],
    ["x", "row"],
  ] as const)("should classify 42501 with the message %s as %s", (message, expected) => {
    expect(dispositionOf({ message, code: "42501" })).toBe(expected);
  });

  it("should treat an error with no code (network failure) as transient", () => {
    expect(dispositionOf({ message: "TypeError: fetch failed" })).toBe("transient");
    expect(isPermanentCode(undefined)).toBe(false);
  });
});

describe("saveState with permission and schema errors", () => {
  const loaded = () => createNov2026State(NOW);
  const withNewGoalAndTransaction = (before: AppState): AppState => ({
    ...before,
    goals: [...before.goals, { id: newId(), name: "เป้าใหม่", kind: "custom", targetSatang: 5, sortOrder: 99 }],
    transactions: [...before.transactions, { ...(before.transactions[0] ?? {
      id: "", type: "expense" as const, amountSatang: 100, occurredAt: "2026-11-24T09:30", categoryId: "food", paymentMethod: "cash",
      note: "", tags: [], recurrence: "none" as const, recurrenceUntil: null, source: "web" as const,
    }), id: newId(), note: "ใหม่" }],
  });

  it("should refuse only the row RLS rejects (42501) and still write the debts after it and the later tables", async () => {
    const before = loaded();
    const foreignId = before.debts[0].id;
    const db = fakeSupabase({
      refuse: (table, row) =>
        table === "budget_items" && row.name === "ของคนอื่น"
          ? { message: 'new row violates row-level security policy for table "budget_items"', code: "42501" }
          : null,
    });
    seedAll(db, before);
    const after: AppState = {
      ...withNewGoalAndTransaction(before),
      budgetItems: [
        ...before.budgetItems,
        { id: newId(), name: "ของคนอื่น", kind: "fixed", amountSatang: 1, categoryIds: [], dueDay: null },
        { id: newId(), name: "ของฉัน", kind: "fixed", amountSatang: 1, categoryIds: [], dueDay: null },
      ],
      debts: before.debts.map((d) => (d.id === foreignId ? { ...d, monthlyPaymentSatang: d.monthlyPaymentSatang + 1 } : d)),
    };
    const error = (await saveState(db.client, USER, before, after).catch((e: unknown) => e)) as SaveFailedError;
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(error.failures).toHaveLength(1);
    expect(error.failures[0]).toMatchObject({ table: "budget_items", op: "upsert", code: "42501" });
    expect(error.userMessage).toContain('งบประมาณ "ของคนอื่น"');
    expect(error.userMessage).toContain("ไม่มีสิทธิ์");
    expect(error.userMessage).not.toMatch(/row-level|policy/);
    expect([...db.table("budget_items").values()].some((r) => r.name === "ของฉัน")).toBe(true);
    expect(db.table("debts").get(foreignId)?.monthly_payment_satang).toBe(before.debts[0].monthlyPaymentSatang + 1);
    expect(db.ids("goals")).toHaveLength(after.goals.length);
    expect(db.ids("transactions")).toHaveLength(after.transactions.length);
    expect(error.written).toBeGreaterThan(0);
  });

  it.each(["PGRST204", "42703"])("should refuse the whole table at once on %s without per-row retries and write the others", async (code) => {
    const before = loaded();
    const db = fakeSupabase({ refuse: (table) => (table === "debts" ? { message: 'column "new_col" does not exist', code } : null) });
    seedAll(db, before);
    const after: AppState = {
      ...withNewGoalAndTransaction(before),
      debts: before.debts.map((d) => ({ ...d, monthlyPaymentSatang: d.monthlyPaymentSatang + 1 })),
    };
    const error = (await saveState(db.client, USER, before, after).catch((e: unknown) => e)) as SaveFailedError;
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(error.failures).toHaveLength(before.debts.length);
    expect(error.failures.every((f) => f.table === "debts" && f.code === code)).toBe(true);
    expect(db.calls.filter((c) => c.op === "upsert" && c.table === "debts")).toEqual([{ op: "upsert", table: "debts", rows: before.debts.length }]);
    expect(error.userMessage).toContain("โครงสร้างฐานข้อมูล");
    expect(error.userMessage).not.toContain("กรุณาแก้ไขหรือลบรายการนี้");
    expect(db.ids("goals")).toHaveLength(after.goals.length);
    expect(db.ids("transactions")).toHaveLength(after.transactions.length);
  });

  it.each(["40001", "40P01", "53300", "57014", "08006", "PGRST301"])(
    "should abort the save on transient code %s so it retries, without per-row calls",
    async (code) => {
      const before = loaded();
      const db = fakeSupabase({ refuse: (table) => (table === "goals" ? { message: "transient", code } : null) });
      seedAll(db, before);
      const after = withNewGoalAndTransaction(before);
      const error = await saveState(db.client, USER, before, after).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RepositoryError);
      expect(error).not.toBeInstanceOf(SaveFailedError);
      expect((error as RepositoryError).userMessage).toContain("ระบบจะลองใหม่อัตโนมัติ");
      expect(db.calls.filter((c) => c.op === "upsert" && c.table === "goals")).toHaveLength(1);
    },
  );

  it("should keep a persister that hit a permission refusal from retrying the refused row on a timer", async () => {
    vi.useFakeTimers();
    try {
      const before = loaded();
      const db = fakeSupabase({
        refuse: (table, row) => (table === "goals" && row.name === "เป้าใหม่" ? { message: "rls", code: "42501" } : null),
      });
      seedAll(db, before);
      const setStatus = vi.fn();
      const persister = createCloudPersister(USER, before, { getClient: () => db.client, setStatus });
      const edited = withNewGoalAndTransaction(before);
      persister.persist(edited, "edit");
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
      expect(db.ids("transactions")).toHaveLength(before.transactions.length + 1);
      expect(setStatus.mock.calls.at(-1)?.[1]).toContain('เป้าหมาย "เป้าใหม่"');
      const writes = db.calls.filter((c) => c.op === "upsert").length;
      await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
      expect(db.calls.filter((c) => c.op === "upsert")).toHaveLength(writes);

      const refusedGoal = edited.goals.at(-1)!;
      persister.persist({ ...edited, goals: [...before.goals, { ...refusedGoal, targetSatang: 6 }] }, "edit");
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
      expect(db.calls.filter((c) => c.op === "upsert").slice(writes)).toEqual([{ op: "upsert", table: "goals", rows: 1 }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("saveState write order around unique keys", () => {
  const debtState = (): AppState => {
    const base = createEmptyState(NOW);
    const mk = (n: number, code: string): Debt => ({
      id: uuid(100 + n), code, name: code, provider: "-", group: "other", monthlyPaymentSatang: 100, remainingInstallments: 3,
      totalInstallments: 3, firstDueMonth: "2026-11", dueDay: null, aprPercent: null, allowPartial: false, shortTerm: true, paidOnBehalf: false,
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    return { ...base, debts: [mk(1, "A"), mk(2, "B"), mk(3, "C")] };
  };
  const codes = (db: ReturnType<typeof fakeSupabase>) =>
    Object.fromEntries([...db.table("debts").values()].map((r) => [String(r.id), r.code]));
  const payment = (id: number, debtId: string, over: Partial<AppState["payments"][number]> = {}): AppState["payments"][number] => ({
    id: uuid(id), debtId, month: "2026-11", kind: "installment", amountSatang: 100, discountSatang: 0,
    paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web", ...over,
  });

  it("should void a payment and add another for the same month in one save without a false refusal", async () => {
    const db = fakeSupabase({ uniqueKeys: schemaUniqueKeys });
    const before: AppState = { ...debtState() };
    before.payments = [payment(1, before.debts[0].id)];
    seedAll(db, before);
    const after: AppState = {
      ...before,
      payments: [payment(2, before.debts[0].id), { ...before.payments[0], voidedAt: "2026-11-24T11:00" }],
    };
    await saveState(db.client, USER, before, after);
    const stored = [...db.table("debt_payments").values()];
    expect(stored).toHaveLength(2);
    expect(stored.find((r) => r.id === uuid(1))?.voided_at).toBeTruthy();
    expect(stored.find((r) => r.id === uuid(2))?.voided_at).toBeFalsy();
  });

  it("should swap the codes of two debts through temporary codes and end with the final codes", async () => {
    const db = fakeSupabase({ uniqueKeys: schemaUniqueKeys });
    const before = debtState();
    seedAll(db, before);
    const after: AppState = {
      ...before,
      debts: [{ ...before.debts[0], code: "B" }, { ...before.debts[1], code: "A" }, before.debts[2]],
    };
    await saveState(db.client, USER, before, after);
    expect(codes(db)).toEqual({ [uuid(101)]: "B", [uuid(102)]: "A", [uuid(103)]: "C" });
  });

  it("should swap codes on a retry with an unknown base by reading what the cloud holds", async () => {
    const db = fakeSupabase({ uniqueKeys: schemaUniqueKeys });
    const before = debtState();
    seedAll(db, before);
    const after: AppState = {
      ...before,
      debts: [{ ...before.debts[0], code: "B" }, { ...before.debts[1], code: "A" }, before.debts[2]],
    };
    await saveState(db.client, USER, null, after);
    expect(codes(db)).toEqual({ [uuid(101)]: "B", [uuid(102)]: "A", [uuid(103)]: "C" });
  });

  it("should write a rename chain (A to B, B to D) in dependency order", async () => {
    const db = fakeSupabase({ uniqueKeys: schemaUniqueKeys });
    const before = debtState();
    seedAll(db, before);
    const after: AppState = {
      ...before,
      debts: [{ ...before.debts[0], code: "B" }, { ...before.debts[1], code: "D" }, before.debts[2]],
    };
    await saveState(db.client, USER, before, after);
    expect(codes(db)).toEqual({ [uuid(101)]: "B", [uuid(102)]: "D", [uuid(103)]: "C" });
    expect([...db.table("debts").values()].some((r) => String(r.code).includes("~"))).toBe(false);
  });

  it("should call a code clash with an untouched debt permanent only after the other rows were written, and leave no temporary code behind", async () => {
    const db = fakeSupabase({ uniqueKeys: schemaUniqueKeys });
    const before = debtState();
    seedAll(db, before);
    const after: AppState = {
      ...before,
      debts: [
        { ...before.debts[0], code: "C" },
        { ...before.debts[1], monthlyPaymentSatang: 999 },
        before.debts[2],
        { ...before.debts[2], id: uuid(104), code: "Z" },
      ],
    };
    const error = (await saveState(db.client, USER, before, after).catch((e: unknown) => e)) as SaveFailedError;
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(error.failures).toHaveLength(1);
    expect(error.failures[0]).toMatchObject({ table: "debts", id: uuid(101), code: "23505" });
    expect(error.userMessage).toContain("ซ้ำกับรายการที่มีอยู่แล้ว");
    expect(db.table("debts").get(uuid(102))?.monthly_payment_satang).toBe(999);
    expect(db.table("debts").get(uuid(104))?.code).toBe("Z");
    expect(codes(db)[uuid(101)]).toBe("A");
  });

  it("should refuse a genuinely duplicate active installment but write the rest of the table first", async () => {
    const db = fakeSupabase({ uniqueKeys: schemaUniqueKeys });
    const before = debtState();
    before.payments = [payment(1, before.debts[0].id)];
    seedAll(db, before);
    const after: AppState = {
      ...before,
      payments: [...before.payments, payment(2, before.debts[0].id), payment(3, before.debts[1].id)],
    };
    const error = (await saveState(db.client, USER, before, after).catch((e: unknown) => e)) as SaveFailedError;
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(error.failures.map((f) => f.id)).toEqual([uuid(2)]);
    expect(db.table("debt_payments").has(uuid(3))).toBe(true);
    expect(db.table("debt_payments").has(uuid(2))).toBe(false);
  });
});

describe("saveState with trigger errors, duplicate ids and orphaned children", () => {
  const loaded = () => createNov2026State(NOW);
  const newDebt = (base: Debt, code: string): Debt => ({ ...base, id: newId(), code });
  const paymentFor = (debtId: string, month = "2026-11"): AppState["payments"][number] => ({
    id: newId(), debtId, month, kind: "installment", amountSatang: 100, discountSatang: 0,
    paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web",
  });
  const payloadRows = (db: ReturnType<typeof fakeSupabase>, table: string) =>
    db.calls.filter((c) => c.op === "upsert" && c.table === table);

  it.each(["P0001", "P0002", "21000"])(
    "should treat %s on one row as a refused row, save the other tables and throw SaveFailedError",
    async (code) => {
      const before = loaded();
      const db = fakeSupabase({
        refuse: (table, row) => (table === "budget_items" && row.name === "เสีย" ? { message: "raised by a trigger", code } : null),
      });
      seedAll(db, before);
      const after: AppState = {
        ...before,
        budgetItems: [...before.budgetItems, { id: newId(), name: "เสีย", kind: "fixed", amountSatang: 1, categoryIds: [], dueDay: null }],
        goals: [...before.goals, { id: newId(), name: "เป้าใหม่", kind: "custom", targetSatang: 5, sortOrder: 99 }],
        transactions: [...before.transactions, newTransaction("หลังตารางที่เสีย")],
      };
      const error = await saveState(db.client, USER, before, after).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SaveFailedError);
      expect((error as SaveFailedError).failures).toHaveLength(1);
      expect((error as SaveFailedError).failures[0]).toMatchObject({ table: "budget_items", code });
      expect(db.ids("goals")).toHaveLength(after.goals.length);
      expect(db.ids("transactions")).toHaveLength(1);
    },
  );

  it("should send one row per id when a table holds the same id twice, so ON CONFLICT never hits a row twice", async () => {
    const before = loaded();
    const db = fakeSupabase();
    seedAll(db, before);
    const goal = { id: newId(), name: "ซ้ำ", kind: "custom" as const, targetSatang: 5, sortOrder: 99 };
    await saveState(db.client, USER, before, { ...before, goals: [...before.goals, goal, { ...goal, targetSatang: 7 }] });
    expect(payloadRows(db, "goals")).toEqual([{ op: "upsert", table: "goals", rows: 1 }]);
    expect(db.table("goals").get(goal.id)?.target_satang).toBe(7);
  });

  it("should isolate a 21000 that the database still reports for a chunk by retrying row by row", async () => {
    const before = loaded();
    let first = true;
    const db = fakeSupabase({
      refuse: (table) => {
        if (table !== "goals" || !first) return null;
        first = false;
        return { message: "ON CONFLICT DO UPDATE command cannot affect row a second time", code: "21000" };
      },
    });
    seedAll(db, before);
    const goals = [1, 2].map((n) => ({ id: newId(), name: `g${n}`, kind: "custom" as const, targetSatang: n, sortOrder: 90 + n }));
    await saveState(db.client, USER, before, { ...before, goals: [...before.goals, ...goals] });
    expect(goals.every((g) => db.table("goals").has(g.id))).toBe(true);
  });

  it("should skip children of a new debt the database refused, say why, and write the rest", async () => {
    const before = loaded();
    const db = fakeSupabase({ uniqueKeys: schemaUniqueKeys });
    seedAll(db, before);
    const clash = newDebt(before.debts[0], before.debts[1].code);
    const orphan = paymentFor(clash.id);
    const fine = paymentFor(before.debts[2].id, "2026-12");
    const after: AppState = {
      ...before,
      debts: [...before.debts, clash],
      payments: [...before.payments, orphan, fine],
      goals: [...before.goals, { id: newId(), name: "เป้าใหม่", kind: "custom", targetSatang: 5, sortOrder: 99 }],
    };
    const error = (await saveState(db.client, USER, before, after).catch((e: unknown) => e)) as SaveFailedError;
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(error.failures.map((f) => [f.table, f.id, f.code])).toEqual([
      ["debts", clash.id, "23505"], ["debt_payments", orphan.id, PARENT_REFUSED],
    ]);
    expect(error.userMessage).toContain("ข้ามรายการ เพราะรายการหลักถูกปฏิเสธ");
    expect(db.table("debt_payments").has(orphan.id)).toBe(false);
    expect(db.table("debt_payments").has(fine.id)).toBe(true);
    const sentPayments = db.calls.filter((c) => c.op === "upsert" && c.table === "debt_payments");
    expect(sentPayments).toEqual([{ op: "upsert", table: "debt_payments", rows: 1 }]);
    expect(db.ids("goals")).toHaveLength(after.goals.length);
    const saved = error.saved!;
    expect(saved.debts.some((d) => d.id === clash.id)).toBe(false);
    expect(saved.payments.some((p) => p.id === orphan.id)).toBe(false);
    expect(saved.payments.some((p) => p.id === fine.id)).toBe(true);
  });

  it("should still write the children of a debt whose edit was refused, because the cloud holds the older debt", async () => {
    const before = loaded();
    const db = fakeSupabase({
      refuse: (table, row) => (table === "debts" && Number(row.remaining_installments) > INT4_MAX ? { message: "range", code: "22003" } : null),
    });
    seedAll(db, before);
    const edited = { ...before.debts[0], remainingInstallments: INT4_MAX + 1 };
    const child = paymentFor(edited.id, "2026-12");
    const error = (await saveState(db.client, USER, before, {
      ...before, debts: [edited, ...before.debts.slice(1)], payments: [...before.payments, child],
    }).catch((e: unknown) => e)) as SaveFailedError;
    expect(error.failures.map((f) => f.table)).toEqual(["debts"]);
    expect(db.table("debt_payments").has(child.id)).toBe(true);
  });

  it("should refuse a payment whose debt was deleted elsewhere as a row, with either trigger code, and keep saving", async () => {
    for (const parentMissingCode of ["P0001", "23503"]) {
      const before = loaded();
      const db = fakeSupabase({ parentMissingCode });
      seedAll(db, before);
      db.table("debts").delete(before.debts[0].id);
      const orphan = paymentFor(before.debts[0].id, "2027-01");
      const after: AppState = {
        ...before,
        payments: [...before.payments, orphan],
        goals: [...before.goals, { id: newId(), name: "เป้าใหม่", kind: "custom", targetSatang: 5, sortOrder: 99 }],
        transactions: [newTransaction("ต่อท้าย")],
      };
      const error = await saveState(db.client, USER, before, after).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SaveFailedError);
      expect((error as SaveFailedError).failures).toMatchObject([{ table: "debt_payments", id: orphan.id, code: parentMissingCode }]);
      expect(db.ids("goals")).toHaveLength(after.goals.length);
      expect(db.ids("transactions")).toHaveLength(1);
    }
  });

  it("should collect failures from several tables into one error instead of losing the earlier ones", async () => {
    const before = loaded();
    const db = fakeSupabase({
      refuse: (table, row) => {
        if (table === "debts" && Number(row.remaining_installments) > INT4_MAX) return { message: "range", code: "22003" };
        if (table === "goals" && row.name === "เสีย") return { message: "check", code: "23514" };
        if (table === "transactions" && row.note === "เสีย") return { message: "trigger", code: "P0001" };
        return null;
      },
    });
    seedAll(db, before);
    const after: AppState = {
      ...before,
      debts: [{ ...before.debts[0], remainingInstallments: INT4_MAX + 1 }, ...before.debts.slice(1)],
      goals: [...before.goals, { id: newId(), name: "เสีย", kind: "custom", targetSatang: 5, sortOrder: 99 }],
      transactions: [newTransaction("เสีย"), newTransaction("ดี")],
      receivables: [{ id: newId(), person: "ท้ายสุด", description: "", principalSatang: 100, lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00.000Z" }],
    };
    const error = (await saveState(db.client, USER, before, after).catch((e: unknown) => e)) as SaveFailedError;
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(error.failures.map((f) => [f.table, f.code])).toEqual([["debts", "22003"], ["goals", "23514"], ["transactions", "P0001"]]);
    expect(db.ids("receivables")).toHaveLength(1);
    expect([...db.table("transactions").values()].map((r) => r.note)).toEqual(["ดี"]);
  });

  it("should roll the user settings back to the previous ones when the settings row is refused, and still save everything else", async () => {
    const before = loaded();
    const db = fakeSupabase({
      refuse: (table) => (table === "user_settings" ? { message: "check", code: "23514" } : null),
    });
    seedAll(db, before);
    const after: AppState = {
      ...before,
      settings: { ...before.settings, netSalarySatang: before.settings.netSalarySatang + 1 },
      goals: [...before.goals, { id: newId(), name: "เป้าใหม่", kind: "custom", targetSatang: 5, sortOrder: 99 }],
    };
    const error = (await saveState(db.client, USER, before, after).catch((e: unknown) => e)) as SaveFailedError;
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(error.failures).toMatchObject([{ table: "user_settings", op: "upsert", id: null }]);
    expect(error.userMessage).toContain("การตั้งค่าหลัก");
    expect(error.saved?.settings).toEqual(before.settings);
    expect(error.saved?.goals).toHaveLength(after.goals.length);
    expect(db.ids("goals")).toHaveLength(after.goals.length);
  });

  it("should restore the settings of the previous state in stateAfterPartialSave", () => {
    const before = loaded();
    const after: AppState = { ...before, settings: { ...before.settings, netSalarySatang: 1 } };
    expect(stateAfterPartialSave(before, after, [{ table: "user_settings", op: "upsert", id: null, label: "x", detail: "" }]).settings)
      .toEqual(before.settings);
  });
});

describe("rename cycles and temporary debt codes", () => {
  const debtOf = (n: number, code: string): Debt => ({
    id: uuid(100 + n), code, name: code, provider: "-", group: "other", monthlyPaymentSatang: 100, remainingInstallments: 3,
    totalInstallments: 3, firstDueMonth: "2026-11", dueDay: null, aprPercent: null, allowPartial: false, shortTerm: true, paidOnBehalf: false,
    createdAt: `2026-11-01T00:00:${String(n % 60).padStart(2, "0")}.000Z`,
  });
  const stateOf = (debts: Debt[]): AppState => ({ ...createEmptyState(NOW), debts });
  const codeMap = (db: ReturnType<typeof fakeSupabase>) =>
    Object.fromEntries([...db.table("debts").values()].map((r) => [String(r.id), String(r.code)]));
  const noTemp = (db: ReturnType<typeof fakeSupabase>) =>
    [...db.table("debts").values()].every((r) => !String(r.code).includes("~"));

  it("should put every temporarily coded debt back to its original code when a later chunk of the cycle is refused", async () => {
    const count = 501;
    const before = stateOf(Array.from({ length: count }, (_, i) => debtOf(i, `C-${i}`)));
    const after = stateOf(before.debts.map((d, i) => ({ ...d, code: `C-${(i + 1) % count}` })));
    const lastId = before.debts[count - 1].id;
    const db = fakeSupabase({
      refuse: (table, row) =>
        table === "debts" && row.id === lastId && String(row.code).includes("~") ? { message: "range", code: "22003" } : null,
    });
    seedAll(db, before);
    const error = await saveState(db.client, USER, before, after).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(codeMap(db)).toEqual(Object.fromEntries(before.debts.map((d) => [d.id, d.code])));
    expect(noTemp(db)).toBe(true);
  });

  it("should restore the original codes in finally when a transient error aborts the save after the temporary write", async () => {
    const before = stateOf([debtOf(1, "A"), debtOf(2, "B")]);
    const after = stateOf([{ ...before.debts[0], code: "B" }, { ...before.debts[1], code: "A" }]);
    let sawTemp = false;
    const db = fakeSupabase({
      refuse: (table, row) => {
        if (table !== "debts") return null;
        const code = String(row.code);
        if (code.includes("~")) {
          sawTemp = true;
          return null;
        }
        const original = before.debts.find((d) => d.id === row.id)!.code;
        return sawTemp && code !== original ? { message: "deadlock detected", code: "40P01" } : null;
      },
    });
    seedAll(db, before);
    const error = await saveState(db.client, USER, before, after).catch((e: unknown) => e);
    expect(sawTemp).toBe(true);
    expect(error).toBeInstanceOf(RepositoryError);
    expect(error).not.toBeInstanceOf(SaveFailedError);
    expect(codeMap(db)).toEqual({ [uuid(101)]: "A", [uuid(102)]: "B" });
    expect(noTemp(db)).toBe(true);
  });

  it("should leave nothing but a repairable temporary code when even the restore fails, and repair it on the next load", async () => {
    const before = stateOf([debtOf(1, "A"), debtOf(2, "B")]);
    const after = stateOf([{ ...before.debts[0], code: "B" }, { ...before.debts[1], code: "A" }]);
    let sawTemp = false;
    let databaseUp = true;
    const db = fakeSupabase({
      refuse: (table, row) => {
        if (table !== "debts") return null;
        if (String(row.code).includes("~")) {
          sawTemp = true;
          return null;
        }
        return sawTemp && !databaseUp ? { message: "connection reset", code: "08006" } : null;
      },
    });
    seedAll(db, before);
    const original = db.table("debts").get(uuid(101))!;
    expect(original.code).toBe("A");
    // the database "goes down" the moment the temporary codes are in place
    const realUpsert = db.client.from.bind(db.client);
    (db.client as unknown as { from: unknown }).from = (name: string) => {
      const table = realUpsert(name as never) as unknown as { upsert: (rows: Row[], opts?: object) => unknown };
      const upsert = table.upsert.bind(table);
      table.upsert = (rows, opts) => {
        const result = upsert(rows, opts);
        if (name === "debts" && rows.some((r) => String(r.code).includes("~"))) databaseUp = false;
        return result;
      };
      return table;
    };
    const error = await saveState(db.client, USER, before, after).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RepositoryError);
    expect([...db.table("debts").values()].map((r) => String(r.code)).sort()).toEqual([`A~${uuid(102)}`, `B~${uuid(101)}`].sort());

    databaseUp = true;
    const notes: string[] = [];
    const healed = await loadState(db.client, USER, notes);
    expect(notes).toEqual([]);
    expect(healed?.debts.map((d) => d.code).sort()).toEqual(["A", "B"]);
    expect(noTemp(db)).toBe(true);
    expect(codeMap(db)).toEqual({ [uuid(101)]: "B", [uuid(102)]: "A" });
  });

  it("should keep the suffix and warn when the final code is now used by another debt", async () => {
    const db = fakeSupabase();
    const state = stateOf([debtOf(1, "A"), debtOf(2, "B")]);
    seedAll(db, state);
    db.table("debts").get(uuid(101))!.code = `B~${uuid(101)}`;
    const notes: string[] = [];
    const loadedState = await loadState(db.client, USER, notes);
    expect(loadedState?.debts.find((d) => d.id === uuid(101))?.code).toBe(`B~${uuid(101)}`);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('"B"');
    expect(db.table("debts").get(uuid(101))?.code).toBe(`B~${uuid(101)}`);
  });

  it("should not touch a code that merely contains a tilde", async () => {
    const db = fakeSupabase();
    seedAll(db, stateOf([debtOf(1, "PN~1")]));
    const notes: string[] = [];
    const loadedState = await loadState(db.client, USER, notes);
    expect(loadedState?.debts[0].code).toBe("PN~1");
    expect(notes).toEqual([]);
    expect(db.calls.filter((c) => c.op === "upsert")).toEqual([]);
  });

  it("should never show a temporary code after a successful swap, in the cloud or on the next load", async () => {
    const before = stateOf([debtOf(1, "A"), debtOf(2, "B"), debtOf(3, "C")]);
    const after = stateOf([{ ...before.debts[0], code: "B" }, { ...before.debts[1], code: "C" }, { ...before.debts[2], code: "A" }]);
    const db = fakeSupabase();
    seedAll(db, before);
    await saveState(db.client, USER, before, after);
    expect(codeMap(db)).toEqual({ [uuid(101)]: "B", [uuid(102)]: "C", [uuid(103)]: "A" });
    expect(noTemp(db)).toBe(true);
    const notes: string[] = [];
    expect((await loadState(db.client, USER, notes))?.debts.every((d) => !d.code.includes("~"))).toBe(true);
    expect(notes).toEqual([]);
  });
});

describe("a cloud copy that changed while this tab was open", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("should keep a row created elsewhere and still delete a row the user deleted when a retry follows a failed save", async () => {
    let down = false;
    const db = fakeSupabase({ networkDown: (table) => down && table === "user_settings" });
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const setStatus = vi.fn();
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus });

    down = true;
    const deleted = loaded.debts[0];
    const edited: AppState = {
      ...loaded,
      settings: { ...loaded.settings, netSalarySatang: loaded.settings.netSalarySatang + 100 },
      debts: loaded.debts.slice(1),
      goals: [...loaded.goals, { id: newId(), name: "เป้าใหม่", kind: "custom", targetSatang: 5, sortOrder: 99 }],
    };
    persister.persist(edited, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus.mock.calls.at(-1)?.[0]).toBe("error");
    expect(db.table("debts").has(deleted.id)).toBe(true);

    // LINE records a repayment and a debt payment after this tab loaded
    const lineRepaymentId = uuid(9_000_001);
    const lineDebtId = uuid(9_000_002);
    // Complete rows, because the retry now reads the cloud copy through the real loader.
    const lineRows = stateToRows(
      {
        ...loaded,
        debts: [{ ...loaded.debts[0], id: lineDebtId, code: "LINE-1" }],
        transactions: [{ ...newTransaction("LINE"), id: lineRepaymentId }],
      },
      USER,
    );
    db.table("debts").set(lineDebtId, lineRows.debts[0] as unknown as Row);
    db.table("transactions").set(lineRepaymentId, lineRows.transactions[0] as unknown as Row);

    down = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("debts").has(lineDebtId)).toBe(true);
    expect(db.table("transactions").has(lineRepaymentId)).toBe(true);
    expect(db.table("debts").has(deleted.id)).toBe(false);
    expect(db.ids("goals")).toHaveLength(edited.goals.length);
  });

  it("should still delete a row the user created and deleted in a save that failed before it was confirmed", async () => {
    let down = true;
    const db = fakeSupabase({ networkDown: (table) => down && table === "goals" });
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus: vi.fn() });
    const temp = { id: newId(), name: "ชั่วคราว", kind: "custom" as const, targetSatang: 5, sortOrder: 98 };
    persister.persist({ ...loaded, debts: [...loaded.debts, { ...loaded.debts[0], id: newId(), code: "TEMP-1" }], goals: [...loaded.goals, temp] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect([...db.table("debts").values()].some((r) => r.code === "TEMP-1")).toBe(true);

    down = false;
    persister.persist(loaded, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect([...db.table("debts").values()].some((r) => r.code === "TEMP-1")).toBe(false);
    expect(db.table("goals").has(temp.id)).toBe(false);
  });
});

describe("two writers on one receivable", () => {
  it("should refuse the second repayment that would push the total over the amount lent, even though its own check passed", async () => {
    const base = createNov2026State(NOW);
    const receivable = { id: uuid(500), person: "เปา", description: "", principalSatang: 50_000, lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00.000Z" };
    const loaded: AppState = { ...base, receivables: [receivable] };
    const db = fakeSupabase();
    seedAll(db, loaded);
    const repayment = (n: number, amount: number): AppState["receivableRepayments"][number] => ({
      id: uuid(600 + n), receivableId: receivable.id, amountSatang: amount, receivedOn: "2026-11-24", note: "", voidedAt: null, source: "line",
    });
    await saveState(db.client, USER, loaded, { ...loaded, receivableRepayments: [repayment(1, 30_000)] });
    const error = (await saveState(db.client, USER, loaded, { ...loaded, receivableRepayments: [repayment(2, 30_000)] })
      .catch((e: unknown) => e)) as SaveFailedError;
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(error.failures).toMatchObject([{ table: "receivable_repayments", code: "23514" }]);
    expect(error.userMessage).toContain("ยอดรับคืนรวมเกิน");
    expect([...db.table("receivable_repayments").values()].reduce((sum, r) => sum + Number(r.amount_satang), 0)).toBe(30_000);
  });

  it("should write the void and the replacement in one save without a false cap refusal", async () => {
    const base = createNov2026State(NOW);
    const receivable = { id: uuid(500), person: "เปา", description: "", principalSatang: 50_000, lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00.000Z" };
    const old = { id: uuid(601), receivableId: receivable.id, amountSatang: 40_000, receivedOn: "2026-11-24", note: "", voidedAt: null, source: "web" as const };
    const loaded: AppState = { ...base, receivables: [receivable], receivableRepayments: [old] };
    const db = fakeSupabase();
    seedAll(db, loaded);
    await saveState(db.client, USER, loaded, {
      ...loaded,
      receivableRepayments: [{ ...old, id: uuid(602), amountSatang: 45_000 }, { ...old, voidedAt: "2026-11-24T10:00" }],
    });
    expect(db.table("receivable_repayments").get(uuid(602))?.amount_satang).toBe(45_000);
  });
});

describe("the fake database models the schema the suite relies on", () => {
  it("should only return the rows of the user in the filter, and order numeric strings by value", async () => {
    const db = fakeSupabase();
    db.seed("goals", [
      { id: "a", user_id: "u1", sort_order: "10" }, { id: "b", user_id: "u1", sort_order: "9" }, { id: "c", user_id: "u2", sort_order: "1" },
    ]);
    const rows = await (db.client.from("goals") as unknown as {
      select: (c: string) => { eq: (c: string, v: string) => { order: (c: string) => { range: (a: number, b: number) => Promise<{ data: Row[] }> } } };
    }).select("*").eq("user_id", "u1").order("sort_order").range(0, 9);
    expect(rows.data.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("should enforce the payoff and line_message_id unique indexes", async () => {
    const db = fakeSupabase();
    const state = { ...createEmptyState(NOW), debts: [{ ...createNov2026State(NOW).debts[0], id: uuid(1) }] };
    seedAll(db, state);
    const payoff = (id: number) => ({ id: uuid(id), user_id: USER, debt_id: uuid(1), month: "2026-11", kind: "payoff", amount_satang: 1, paid_at: "2026-11-24T10:00:00" });
    const table = () => db.client.from("debt_payments") as unknown as { upsert: (rows: Row[], o?: object) => Promise<{ error: { code?: string } | null }> };
    expect((await table().upsert([payoff(10)], { onConflict: "id" })).error).toBeNull();
    expect((await table().upsert([payoff(11)], { onConflict: "id" })).error?.code).toBe("23505");
    const line = (id: number, month: string) => ({ ...payoff(id), kind: "partial", month, line_message_id: "m1" });
    expect((await table().upsert([line(12, "2026-11")], { onConflict: "id" })).error).toBeNull();
    expect((await table().upsert([line(13, "2026-12")], { onConflict: "id" })).error?.code).toBe("23505");
  });

  it("should honour onConflict, refuse a missing NOT NULL value and report 21000 for a repeated id", async () => {
    const db = fakeSupabase();
    const goals = () => db.client.from("goals") as unknown as { upsert: (rows: Row[], o?: object) => Promise<{ error: { code?: string } | null }> };
    expect((await goals().upsert([{ id: "a", user_id: USER, name: "x", kind: "custom", target_satang: 1 }], { onConflict: "name" })).error?.code).toBe("42P10");
    expect((await goals().upsert([{ id: "a", user_id: USER, kind: "custom", target_satang: 1 }], { onConflict: "id" })).error?.code).toBe("23502");
    const row = { id: "a", user_id: USER, name: "x", kind: "custom", target_satang: 1 };
    expect((await goals().upsert([row, row], { onConflict: "id" })).error?.code).toBe("21000");
  });

  it("should cascade a debt delete to its payments", async () => {
    const db = fakeSupabase();
    const state = createNov2026State(NOW);
    const debt = state.debts[0];
    seedAll(db, { ...state, payments: [{ id: uuid(5), debtId: debt.id, month: "2026-11", kind: "installment", amountSatang: 1, discountSatang: 0, paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web" }] });
    await (db.client.from("debts") as unknown as { delete: () => { eq: (c: string, v: string) => { in: (c: string, v: string[]) => Promise<unknown> } } })
      .delete().eq("user_id", USER).in("id", [debt.id]);
    expect(db.table("debt_payments").size).toBe(0);
  });
});


describe("a child whose parent stays refused", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const paymentFor = (debtId: string, month: string): AppState["payments"][number] => ({
    id: newId(), debtId, month, kind: "installment", amountSatang: 100, discountSatang: 0, paidAt: "2026-11-24T10:00",
    note: "", voidedAt: null, source: "web",
  });
  const writes = (db: ReturnType<typeof fakeSupabase>, table: string) => db.calls.filter((c) => c.op === "upsert" && c.table === table).length;

  it("should keep the payment of a debt with a clashing code skipped across unrelated saves and send it once the code is fixed", async () => {
    const db = fakeSupabase();
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const setStatus = vi.fn();
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus });
    const debt = { ...loaded.debts[1], id: newId(), code: loaded.debts[0].code };
    const payment = paymentFor(debt.id, "2026-11");
    const withBoth: AppState = { ...loaded, debts: [...loaded.debts, debt], payments: [...loaded.payments, payment] };

    persister.persist(withBoth, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(db.table("debts").has(debt.id)).toBe(false);
    expect(db.table("debt_payments").has(payment.id)).toBe(false);
    expect(setStatus.mock.calls.at(-1)?.[1]).toContain("ข้ามรายการ เพราะรายการหลักถูกปฏิเสธ");

    const paymentWrites = writes(db, "debt_payments");
    const edited = { ...withBoth, transactions: [...withBoth.transactions, newTransaction("แก้เรื่องอื่น")] };
    persister.persist(edited, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(db.ids("transactions")).toHaveLength(edited.transactions.length);
    expect(writes(db, "debt_payments")).toBe(paymentWrites);
    expect(setStatus.mock.calls.at(-1)?.[0]).toBe("error");
    expect(setStatus.mock.calls.at(-1)?.[1]).toContain("ข้ามรายการ เพราะรายการหลักถูกปฏิเสธ");
    expect(await persister.flush()).toBe(false);

    persister.persist({ ...edited, debts: [...loaded.debts, { ...debt, code: "FIXED-1" }] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("debts").has(debt.id)).toBe(true);
    expect(db.table("debt_payments").has(payment.id)).toBe(true);
    expect(await persister.flush()).toBe(true);
  });

  it("should treat a payment added later for a still refused debt as skipped, not refused on its own, and send both after the fix", async () => {
    const db = fakeSupabase();
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const setStatus = vi.fn();
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus });
    const debt = { ...loaded.debts[1], id: newId(), code: loaded.debts[0].code };
    const first = paymentFor(debt.id, "2026-11");
    const second = paymentFor(debt.id, "2026-12");
    persister.persist({ ...loaded, debts: [...loaded.debts, debt], payments: [first] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    persister.persist({ ...loaded, debts: [...loaded.debts, debt], payments: [first, second] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus.mock.calls.at(-1)?.[1]).toContain("ข้ามรายการ เพราะรายการหลักถูกปฏิเสธ");
    expect(setStatus.mock.calls.at(-1)?.[1]).not.toContain("อ้างอิงรายการที่ไม่มีอยู่");

    persister.persist({ ...loaded, debts: [...loaded.debts, { ...debt, code: "FIXED-2" }], payments: [first, second] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("debt_payments").has(first.id)).toBe(true);
    expect(db.table("debt_payments").has(second.id)).toBe(true);
  });

  it("should send the payment again as its own row when the user deletes the refused debt but keeps the payment", async () => {
    const db = fakeSupabase();
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus: vi.fn() });
    const debt = { ...loaded.debts[1], id: newId(), code: loaded.debts[0].code };
    const payment = paymentFor(debt.id, "2026-11");
    persister.persist({ ...loaded, debts: [...loaded.debts, debt], payments: [payment] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    persister.persist({ ...loaded, payments: [payment] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(writes(db, "debt_payments")).toBeGreaterThan(0);
    expect(db.table("debt_payments").has(payment.id)).toBe(false);
  });
});

describe("an unknown base is merged with the cloud rows, not written over them", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const withTransactions = (): AppState => ({
    ...createNov2026State(NOW),
    transactions: [newTransaction("หนึ่ง"), newTransaction("สอง"), newTransaction("สาม")],
  });
  const withPayment = (): AppState => {
    const state = createNov2026State(NOW);
    return {
      ...state,
      payments: [{
        id: newId(), debtId: state.debts[0].id, month: "2026-11", kind: "installment", amountSatang: 100, discountSatang: 0,
        paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web",
      }],
    };
  };

  /** A tab whose first save failed before it reached the transactions table, so its base is unknown. */
  async function tabWithUnknownBase(loaded: AppState, firstEdit: AppState, downTable = "goals") {
    let down = true;
    const db = fakeSupabase({ networkDown: (table) => down && table === downTable });
    seedAll(db, loaded);
    const setStatus = vi.fn();
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus });
    persister.persist(firstEdit, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus.mock.calls.at(-1)?.[0]).toBe("error");
    return { db, persister, setStatus, recover: () => { down = false; } };
  }
  const withNewGoal = (state: AppState): AppState => ({
    ...state, goals: [...state.goals, { id: newId(), name: "เป้าใหม่", kind: "custom", targetSatang: 5, sortOrder: 99 }],
  });

  it("should keep a payment voided on another device voided, while saving what this tab changed", async () => {
    const loaded = withPayment();
    const edit = withNewGoal(loaded);
    const { db, setStatus, recover } = await tabWithUnknownBase(loaded, edit);
    const paymentId = loaded.payments[0].id;
    db.table("debt_payments").set(paymentId, { ...db.table("debt_payments").get(paymentId)!, voided_at: "2026-11-24T11:00:00+07:00" });
    recover();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("debt_payments").get(paymentId)?.voided_at).toBe("2026-11-24T11:00:00+07:00");
    expect(db.table("goals").has(edit.goals.at(-1)!.id)).toBe(true);
  });

  it("should keep an amount edited on another device", async () => {
    const loaded = withTransactions();
    const { db, setStatus, recover } = await tabWithUnknownBase(loaded, withNewGoal(loaded));
    const tx = loaded.transactions[0];
    db.table("transactions").set(tx.id, { ...db.table("transactions").get(tx.id)!, amount_satang: 99_999 });
    recover();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("transactions").get(tx.id)?.amount_satang).toBe(99_999);
  });

  it("should not bring back a row deleted on another device that this tab never touched", async () => {
    const loaded = withTransactions();
    const { db, setStatus, recover } = await tabWithUnknownBase(loaded, withNewGoal(loaded));
    const tx = loaded.transactions[0];
    db.table("transactions").delete(tx.id);
    recover();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("transactions").has(tx.id)).toBe(false);
    expect(db.ids("transactions")).toHaveLength(loaded.transactions.length - 1);
  });

  it("should let this tab's own edit win over another device's edit of the same row, and keep the other rows the other device changed", async () => {
    const loaded = withTransactions();
    const mine = loaded.transactions[0];
    const theirs = loaded.transactions[1];
    const edit: AppState = {
      ...withNewGoal(loaded),
      transactions: loaded.transactions.map((t) => (t.id === mine.id ? { ...t, amountSatang: 12_300 } : t)),
    };
    const { db, setStatus, recover } = await tabWithUnknownBase(loaded, edit);
    db.table("transactions").set(mine.id, { ...db.table("transactions").get(mine.id)!, amount_satang: 99_999 });
    db.table("transactions").set(theirs.id, { ...db.table("transactions").get(theirs.id)!, amount_satang: 77_777 });
    recover();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("transactions").get(mine.id)?.amount_satang).toBe(12_300);
    expect(db.table("transactions").get(theirs.id)?.amount_satang).toBe(77_777);
  });

  it("should still delete a row this tab deleted when the cloud row was edited elsewhere", async () => {
    const loaded = withTransactions();
    const gone = loaded.transactions[0];
    const edit: AppState = { ...withNewGoal(loaded), transactions: loaded.transactions.slice(1) };
    const { db, setStatus, recover } = await tabWithUnknownBase(loaded, edit, "transactions");
    db.table("transactions").set(gone.id, { ...db.table("transactions").get(gone.id)!, amount_satang: 99_999 });
    recover();
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(db.table("transactions").has(gone.id)).toBe(false);
  });

  it("should write every row of a first save that never got confirmed when the cloud lacks them", async () => {
    let down = true;
    const db = fakeSupabase({ networkDown: (table) => down && table === "user_settings" });
    const empty = createEmptyState(NOW);
    const persister = createCloudPersister(USER, null, { getClient: () => db.client, setStatus: vi.fn(), createSettings: async () => true });
    const edit: AppState = { ...empty, goals: [{ id: newId(), name: "แรก", kind: "custom", targetSatang: 5, sortOrder: 0 }] };
    persister.persist(edit, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    down = false;
    seedAll(db, empty);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(db.table("goals").has(edit.goals[0].id)).toBe(true);
  });
});

describe("refused deletes and settings with an unknown base", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("should not retry a refused delete on a timer or on unrelated saves, and drop the refusal once the user keeps the row", async () => {
    const db = fakeSupabase({ refuseDelete: (table) => (table === "goals" ? { message: "rls", code: "42501" } : null) });
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const setStatus = vi.fn();
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus });
    const goal = loaded.goals[0];
    const without: AppState = { ...loaded, goals: loaded.goals.slice(1) };
    persister.persist(without, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus.mock.calls.at(-1)?.[0]).toBe("error");
    expect(db.table("goals").has(goal.id)).toBe(true);

    const deletes = db.calls.filter((c) => c.op === "delete" && c.table === "goals").length;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    persister.persist({ ...without, transactions: [...without.transactions, newTransaction("อื่น")] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(db.calls.filter((c) => c.op === "delete" && c.table === "goals")).toHaveLength(deletes);
    expect(await persister.flush()).toBe(false);

    persister.persist({ ...loaded, transactions: without.transactions }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus).toHaveBeenLastCalledWith("saved");
    expect(await persister.flush()).toBe(true);
  });

  it("should not retry a permanently refused settings row every ten seconds", async () => {
    let refuseSettings = false;
    let down = true;
    const db = fakeSupabase({
      networkDown: (table) => down && table === "goals",
      refuse: (table) => (refuseSettings && table === "user_settings" ? { message: "rls", code: "42501" } : null),
    });
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const setStatus = vi.fn();
    const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus });
    persister.persist({ ...loaded, goals: [...loaded.goals, { id: newId(), name: "x", kind: "custom", targetSatang: 1, sortOrder: 9 }] }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    down = false;
    refuseSettings = true;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    persister.persist({ ...loaded, settings: { ...loaded.settings, minReserveSatang: 1234 } }, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(setStatus.mock.calls.at(-1)?.[1]).toContain("การตั้งค่าหลัก");
    const writesNow = db.calls.filter((c) => c.op === "upsert").length;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(db.calls.filter((c) => c.op === "upsert")).toHaveLength(writesNow);
  });
});

describe("repairs and logs", () => {
  it("should put a temporary code back by updating only the code column", async () => {
    const db = fakeSupabase();
    const loaded = createNov2026State(NOW);
    seedAll(db, loaded);
    const debt = loaded.debts[0];
    db.table("debts").set(debt.id, { ...db.table("debts").get(debt.id)!, code: `${debt.code}~${debt.id}` });
    const loadedAgain = await loadState(db.client, USER);
    expect(loadedAgain?.debts.find((d) => d.id === debt.id)?.code).toBe(debt.code);
    expect(db.table("debts").get(debt.id)?.code).toBe(debt.code);
    expect(db.calls.some((c) => c.op === "update" && c.table === "debts")).toBe(true);
    expect(db.calls.some((c) => c.op === "upsert" && c.table === "debts")).toBe(false);
  });

  it("should log only codes and counts, never a raw database message or a row id", async () => {
    vi.useFakeTimers();
    try {
      const db = fakeSupabase({
        refuse: (table, row) => (table === "debts" && Number(row.remaining_installments) > INT4_MAX ? { message: "SECRET-RAW-TEXT out of range", code: "22003" } : null),
      });
      const loaded = createNov2026State(NOW);
      seedAll(db, loaded);
      const persister = createCloudPersister(USER, loaded, { getClient: () => db.client, setStatus: vi.fn() });
      const bad = { ...loaded.debts[0], remainingInstallments: INT4_MAX + 1 };
      persister.persist({ ...loaded, debts: [bad, ...loaded.debts.slice(1)] }, "edit");
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
      const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
      expect(logged).toContain("22003");
      expect(logged).not.toContain("SECRET-RAW-TEXT");
      expect(logged).not.toContain(bad.id);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the fake database models more of the schema", () => {
  const row = (extra: Row): Row => ({ id: newId(), user_id: USER, ...extra });

  it("should refuse a non-positive amount (check constraint 23514)", async () => {
    const db = fakeSupabase();
    const res = await db.client.from("transactions").upsert([
      row({ type: "expense", amount_satang: 0, occurred_at: "2026-11-24T00:00:00Z", category_id: "food" }),
    ] as never);
    expect(res.error?.code).toBe("23514");
  });

  it("should refuse the server-owned LINE columns of user_settings for the signed-in role (42501)", async () => {
    const db = fakeSupabase();
    const res = await db.client.from("user_settings").upsert([{ user_id: USER, plan_start_month: "2026-11", line_user_id: "x" }] as never, { onConflict: "user_id" });
    expect(res.error?.code).toBe("42501");
    const ok = await db.client.from("user_settings").upsert([{ user_id: USER, plan_start_month: "2026-11" }] as never, { onConflict: "user_id" });
    expect(ok.error).toBeNull();
  });

  it("should not let one user overwrite a row whose id belongs to another user", async () => {
    const db = fakeSupabase();
    const id = newId();
    const mine = { id, user_id: USER, name: "a", kind: "custom", target_satang: 1 };
    expect((await db.client.from("goals").upsert([mine] as never, { onConflict: "id" })).error).toBeNull();
    const other = { ...mine, user_id: "00000000-0000-4000-8000-0000000000bb" };
    expect((await db.client.from("goals").upsert([other] as never, { onConflict: "id" })).error?.code).toBe("42501");
    expect(db.table("goals").get(id)?.user_id).toBe(USER);
  });

  it("should delete only rows that match every filter column, not whichever column the call names", async () => {
    const db = fakeSupabase();
    const id = newId();
    db.seed("goals", [{ id, user_id: USER, name: "a", kind: "custom", target_satang: 1 }]);
    await db.client.from("goals").delete().eq("user_id", "00000000-0000-4000-8000-0000000000bb").in("id", [id]);
    expect(db.table("goals").has(id)).toBe(true);
    await db.client.from("goals").delete().eq("user_id", USER).in("id", [id]);
    expect(db.table("goals").has(id)).toBe(false);
  });
});
