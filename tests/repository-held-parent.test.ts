import { describe, expect, it } from "vitest";
import { CHILD_ELSEWHERE, saveState, SaveFailedError } from "@/features/finance/data/repository";
import type { AppState } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeSupabase } from "./helpers/fake-supabase";

const USER = "00000000-0000-4000-8000-000000000001";
const R1 = "00000000-0000-4000-8000-0000000000a1";
const P1 = "00000000-0000-4000-8000-0000000000b1";
const P2 = "00000000-0000-4000-8000-0000000000b2";

const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
const before: AppState = {
  ...base,
  receivables: [{ id: R1, person: "เปา", description: "", principalSatang: 650000, lentOn: "2026-01-01", dueDate: null, createdAt: "2026-01-01T00:00:00Z" }],
  receivableRepayments: [{ id: P1, receivableId: R1, amountSatang: 50000, receivedOn: "2026-02-01", note: "", voidedAt: null, source: "web" }],
};

describe("saveState deleting a parent that has a child created elsewhere", () => {
  it("should delete nothing, not even the known repayment, and raise CHILD_ELSEWHERE", async () => {
    const db = fakeSupabase();
    await saveState(db.client, USER, null, before);
    db.seed("receivable_repayments", [
      { id: P2, user_id: USER, receivable_id: R1, amount_satang: 10000, received_on: "2026-03-01", note: "", voided_at: null, source: "line", line_message_id: null },
    ]);
    const callsBefore = db.calls.length;

    const error = await saveState(db.client, USER, before, { ...before, receivables: [], receivableRepayments: [] }).then(() => null, (e: unknown) => e);

    expect(error).toBeInstanceOf(SaveFailedError);
    const failed = error as SaveFailedError;
    expect(failed.written).toBe(0);
    expect(failed.failures.map((f) => f.code)).toEqual([CHILD_ELSEWHERE]);
    expect(db.calls.slice(callsBefore).filter((c) => c.op === "delete")).toEqual([]);
    expect(db.ids("receivables")).toEqual([R1]);
    expect(db.ids("receivable_repayments").sort()).toEqual([P1, P2]);
  });

  it("should compare child ids case-insensitively, so a repayment the tab knows under upper-case ids does not hold its parent", async () => {
    const upperR = R1.toUpperCase();
    const tab: AppState = {
      ...before,
      receivables: [{ ...before.receivables[0], id: upperR }],
      receivableRepayments: [{ ...before.receivableRepayments[0], id: P1.toUpperCase(), receivableId: upperR }],
    };
    const db = fakeSupabase();
    // The database holds the repayment under its lower-case id; the test client matches the parent column as typed.
    db.seed("receivables", [{ id: upperR, user_id: USER, person: "เปา", description: "", principal_satang: 650000, lent_on: "2026-01-01", due_date: null, created_at: "2026-01-01T00:00:00Z" }]);
    db.seed("receivable_repayments", [
      { id: P1, user_id: USER, receivable_id: upperR, amount_satang: 50000, received_on: "2026-02-01", note: "", voided_at: null, source: "web", line_message_id: null },
    ]);

    await saveState(db.client, USER, tab, { ...tab, receivables: [], receivableRepayments: [] });

    expect(db.calls.filter((c) => c.op === "delete").map((c) => c.table)).toEqual(["receivable_repayments", "receivables"]);
  });

  it("should hold only the parent with a child elsewhere and still delete the other parent with its repayments", async () => {
    const R3 = "00000000-0000-4000-8000-0000000000a3";
    const P3 = "00000000-0000-4000-8000-0000000000b3";
    const two: AppState = {
      ...before,
      receivables: [...before.receivables, { ...before.receivables[0], id: R3, person: "บอย" }],
      receivableRepayments: [...before.receivableRepayments, { ...before.receivableRepayments[0], id: P3, receivableId: R3 }],
    };
    const db = fakeSupabase();
    await saveState(db.client, USER, null, two);
    db.seed("receivable_repayments", [
      { id: P2, user_id: USER, receivable_id: R1, amount_satang: 10000, received_on: "2026-03-01", note: "", voided_at: null, source: "line", line_message_id: null },
    ]);

    const error = await saveState(db.client, USER, two, { ...two, receivables: [], receivableRepayments: [] }).then(() => null, (e: unknown) => e);

    expect(error).toBeInstanceOf(SaveFailedError);
    const failed = error as SaveFailedError;
    expect(failed.failures.map((f) => [f.id, f.code])).toEqual([[R1, CHILD_ELSEWHERE]]);
    expect(failed.written).toBe(2);
    expect(db.ids("receivables")).toEqual([R1]);
    expect(db.ids("receivable_repayments").sort()).toEqual([P1, P2]);
  });

  it("should delete the receivable and its repayments when nothing hangs on it elsewhere", async () => {
    const db = fakeSupabase();
    await saveState(db.client, USER, null, before);
    await saveState(db.client, USER, before, { ...before, receivables: [], receivableRepayments: [] });
    expect(db.ids("receivables")).toEqual([]);
    expect(db.ids("receivable_repayments")).toEqual([]);
  });

  it("should keep a debt's known payments when a payment created elsewhere holds the debt", async () => {
    const debt = base.debts[0];
    const knownPayment = { id: "00000000-0000-4000-8000-0000000000c1", debtId: debt.id, month: "2026-11", kind: "installment" as const, amountSatang: 100000, discountSatang: 0, paidAt: "2026-11-05T10:00:00Z", note: "", voidedAt: null, source: "web" as const };
    const withPayment: AppState = { ...base, payments: [knownPayment] };
    const known = [knownPayment];
    const db = fakeSupabase();
    await saveState(db.client, USER, null, withPayment);
    const cloudPayment = db.table("debt_payments").get(known[0].id)!;
    db.seed("debt_payments", [{ ...cloudPayment, id: "00000000-0000-4000-8000-0000000000c9", month: "2031-01", line_message_id: null }]);
    const callsBefore = db.calls.length;

    const error = await saveState(db.client, USER, withPayment, {
      ...withPayment,
      debts: base.debts.filter((d) => d.id !== debt.id),
      payments: [],
    }).then(() => null, (e: unknown) => e);

    expect(error).toBeInstanceOf(SaveFailedError);
    expect((error as SaveFailedError).failures.map((f) => f.code)).toEqual([CHILD_ELSEWHERE]);
    expect(db.calls.slice(callsBefore).filter((c) => c.op === "delete" && c.table === "debt_payments")).toEqual([]);
    expect(db.table("debt_payments").has(known[0].id)).toBe(true);
    expect(db.table("debts").has(debt.id)).toBe(true);
  });
});
