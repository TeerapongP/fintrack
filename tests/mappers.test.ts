import { describe, expect, it } from "vitest";
import { rowsToState, stateToRows, type Rows } from "@/features/finance/data/mappers";
import { createNov2026State } from "./fixtures/nov-2026";
import { bangkokNowISO } from "@/features/finance/domain/bangkok-time";
import { voidRepayment } from "@/features/finance/domain/receivables";
import type { AppState } from "@/features/finance/domain/types";

const USER_ID = "00000000-0000-4000-8000-000000000001";

function fullState(): AppState {
  const state = createNov2026State();
  const debtId = state.debts[0].id;
  const receivableId = crypto.randomUUID();
  state.debts[0] = { ...state.debts[0], aprPercent: 12.5 };
  state.payments.push({
    id: crypto.randomUUID(), debtId, month: "2026-11", kind: "installment", amountSatang: 106300,
    discountSatang: 0, paidAt: "2026-11-25T10:00", note: "x", voidedAt: null, source: "web",
  });
  state.transactions.push({
    id: crypto.randomUUID(), type: "expense", amountSatang: 12345, occurredAt: "2026-11-24T09:30",
    categoryId: "food", paymentMethod: "cash", note: "lunch", tags: ["a"], recurrence: "monthly",
    recurrenceUntil: "2027-01-01", source: "line",
  });
  state.receivables.push({
    id: receivableId, person: "A", description: "", principalSatang: 500000, lentOn: "2026-11-01",
    dueDate: null, createdAt: "2026-11-01T00:00:00.000Z",
  });
  state.receivableRepayments.push({
    id: crypto.randomUUID(), receivableId, amountSatang: 100, receivedOn: "2026-11-10", note: "",
    voidedAt: "2026-11-11T07:00", source: "web",
  });
  return state;
}

describe("mappers", () => {
  it("should round-trip the seed state unchanged when converted to rows and back", () => {
    const seed = createNov2026State();
    expect(rowsToState(stateToRows(seed, USER_ID))).toEqual(seed);
  });

  it("should round-trip every collection when all tables are populated", () => {
    const state = fullState();
    expect(rowsToState(stateToRows(state, USER_ID))).toEqual(state);
  });

  it("should return null when the settings row is missing", () => {
    const rows: Rows = { ...stateToRows(createNov2026State(), USER_ID), settings: null };
    expect(rowsToState(rows)).toBeNull();
  });

  it("should keep money as integer satang and tag every row with the user id", () => {
    const rows = stateToRows(fullState(), USER_ID);
    expect(rows.debts.every((d) => Number.isInteger(d.monthly_payment_satang) && d.user_id === USER_ID)).toBe(true);
    expect(rows.settings?.net_salary_satang).toBe(3911575);
  });

  it("should parse numeric apr strings and server timestamps when reading rows", () => {
    const rows = stateToRows(fullState(), USER_ID);
    rows.debts[0] = { ...rows.debts[0], apr_percent: "12.500", created_at: "2026-11-24T10:00:00+00:00" };
    rows.transactions[0] = { ...rows.transactions[0], occurred_at: "2026-11-24T09:30:00" };
    const state = rowsToState(rows);
    expect(state?.debts[0].aprPercent).toBe(12.5);
    expect(state?.debts[0].createdAt).toBe("2026-11-24T10:00:00.000Z");
    expect(state?.transactions[0].occurredAt).toBe("2026-11-24T09:30");
  });

  it("should read voidedAt back in the shape the app writes it when a repayment was voided at Bangkok 00:30", () => {
    const state = fullState();
    const voidedAt = bangkokNowISO(new Date("2026-11-23T17:30:00Z"));
    expect(voidedAt).toBe("2026-11-24T00:30");
    const voided = voidRepayment(state, state.receivableRepayments[0].id, voidedAt);
    const rows = stateToRows(voided, USER_ID);
    expect(rows.receivable_repayments[0].voided_at).toBe("2026-11-24T00:30:00+07:00");
    expect(rowsToState(rows)).toEqual(voided);
  });

  it("should read a voided_at stored as a UTC instant back as Bangkok wall-clock", () => {
    const rows = stateToRows(fullState(), USER_ID);
    rows.receivable_repayments[0] = { ...rows.receivable_repayments[0], voided_at: "2026-11-23T17:30:00+00:00" };
    expect(rowsToState(rows)?.receivableRepayments[0].voidedAt).toBe("2026-11-24T00:30");
  });
});
