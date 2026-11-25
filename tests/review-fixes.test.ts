import { describe, expect, it } from "vitest";

import { rowsToState, stateToRows } from "@/features/finance/data/mappers";
import { isSpend, monthSummary, occurrencesInMonth } from "@/features/finance/domain/cashflow";
import { payOffDebt } from "@/features/finance/domain/commands";
import { debtFreeMonth } from "@/features/finance/domain/forecast";
import { parseNonNegativeBahtInput } from "@/features/finance/domain/money";
import { createNov2026State } from "./fixtures/nov-2026";
import {
  branchAndBoundCashFlow, optimizeCashFlow, runSimulation, selectDebts, solveCashFlow, type SimInput, type SimItem,
} from "@/features/finance/domain/simulator";
import type { AppState, Debt, Transaction } from "@/features/finance/domain/types";
import { createFintrackStore } from "@/features/finance/store/store";
import { exportJson } from "@/features/finance/domain/serialization";
import { totalDebtBalance } from "@/features/finance/domain/schedule";
import { TODAY } from "./helpers/clock";

const NOW = new Date("2026-11-24T00:00:00Z");
const MONTH = "2026-11";
const USER_ID = "00000000-0000-4000-8000-000000000001";

const item = (id: string, cost: number, relief: number): SimItem => ({
  debt: { id } as Debt, balanceSatang: cost, discountSatang: 0, costSatang: cost, reliefSatang: relief,
});
const reliefOf = (items: SimItem[]) => items.reduce((a, i) => a + i.reliefSatang, 0);
const costOf = (items: SimItem[]) => items.reduce((a, i) => a + i.costSatang, 0);

const baseInput = (over: Partial<SimInput> = {}): SimInput => ({
  strategy: "cashflow", lumpSumSatang: 500000, extraMonthlySatang: 0, reserveSatang: 0,
  candidateIds: [], customIds: [], discounts: {}, currentMonth: MONTH, ...over,
});

const tx = (over: Partial<Transaction>): Transaction => ({
  id: "t", type: "expense", amountSatang: 100, occurredAt: "2026-11-02T09:00", categoryId: "food",
  paymentMethod: "cash", note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web", ...over,
});

describe("payOffDebt discount", () => {
  it("should reject the payoff when the discount equals the balance", () => {
    const s = createNov2026State(NOW);
    const d = s.debts[0];
    const balance = d.monthlyPaymentSatang * d.remainingInstallments;
    expect(payOffDebt(s, d.id, MONTH, "2026-11-24T10:00", balance).ok).toBe(false);
    expect(payOffDebt(s, d.id, MONTH, "2026-11-24T10:00", balance - 1).ok).toBe(true);
  });
});

describe("cash flow optimisation", () => {
  it("should pick both items when two 101 satang debts fit a 205 satang budget in the exact solver", () => {
    const picked = branchAndBoundCashFlow([item("a", 101, 10), item("b", 101, 10)], 205);
    expect(picked.map((i) => i.debt.id).sort()).toEqual(["a", "b"]);
  });

  it("should match the exhaustive optimum when random instances are solved by branch and bound", () => {
    let seed = 12345;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 40; round++) {
      const items = Array.from({ length: 12 }, (_, i) => item(`i${i}`, 50 + rand(900), 1 + rand(400)));
      const budget = 500 + rand(3000);
      const exact = optimizeCashFlow(items, budget);
      const bnb = branchAndBoundCashFlow(items.filter((i) => i.costSatang <= budget), budget);
      expect(costOf(bnb)).toBeLessThanOrEqual(budget);
      expect(reliefOf(bnb)).toBe(reliefOf(exact));
    }
  });

  it("should match the exhaustive optimum on the seed data when branch and bound is used", () => {
    const state = createNov2026State(NOW);
    const input = baseInput({ strategy: "custom", candidateIds: state.debts.map((d) => d.id), customIds: state.debts.map((d) => d.id) });
    const { items } = selectDebts(state, input, 0);
    for (const budget of [100000, 500000, 1234567]) {
      const usable = items.filter((i) => i.costSatang <= budget);
      expect(reliefOf(branchAndBoundCashFlow(usable, budget))).toBe(reliefOf(optimizeCashFlow(items, budget)));
    }
  });

  it("should reach the dynamic programming optimum on mixed sets above 20 candidates", () => {
    const optimumRelief = (items: SimItem[], budget: number) => {
      const best = new Array<number>(budget + 1).fill(0);
      for (const it of items) {
        for (let room = budget; room >= it.costSatang; room--) best[room] = Math.max(best[room], best[room - it.costSatang] + it.reliefSatang);
      }
      return best[budget];
    };
    let seed = 987654321;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 12; round++) {
      const count = 21 + rand(8);
      const items = Array.from({ length: count }, (_, i) => item(`m${round}-${i}`, 20 + rand(400), 1 + rand(300)));
      const total = costOf(items);
      const budget = Math.max(50, Math.floor(total * (0.2 + rand(6) / 10)));
      expect(new Set(items.map((i) => i.costSatang)).size).toBeGreaterThan(10);
      const solved = solveCashFlow(items, budget);
      expect(solved.approximate).toBe(false);
      expect(costOf(solved.items)).toBeLessThanOrEqual(budget);
      expect(reliefOf(solved.items)).toBe(optimumRelief(items.filter((i) => i.costSatang <= budget), budget));
    }
  });

  it("should leave out exactly the cheapest-relief item when the budget fits all but a satang of a mixed set above 20", () => {
    const items = Array.from({ length: 24 }, (_, i) => item(`i${i}`, 100 + (i % 5), 10 + i));
    const budget = costOf(items) - 1;
    const picked = optimizeCashFlow(items, budget);
    const dropped = items.filter((i) => !picked.includes(i));
    expect(dropped).toHaveLength(1);
    expect(reliefOf(picked)).toBe(reliefOf(items) - Math.min(...items.filter((i) => i.costSatang >= 100).map((i) => i.reliefSatang)));
  });
});

describe("simulation inputs", () => {
  it("should not inflate the budget when the reserve is negative", () => {
    const s = createNov2026State(NOW);
    const r = runSimulation(s, baseInput({ lumpSumSatang: 500000, reserveSatang: -300000, candidateIds: s.debts.map((d) => d.id) }));
    expect(r.budgetSatang).toBe(500000);
  });

  it("should clamp a negative lump sum to a zero budget", () => {
    const s = createNov2026State(NOW);
    expect(runSimulation(s, baseInput({ lumpSumSatang: -100 })).budgetSatang).toBe(0);
  });

  it("should reject negative amounts when parsing non-negative baht input", () => {
    expect(parseNonNegativeBahtInput("-5")).toBeNull();
    expect(parseNonNegativeBahtInput("5.50")).toBe(550);
  });

  it("should apply monthly extra only to debts that allow partial payment", () => {
    const s = createNov2026State(NOW);
    const extra = baseInput({ strategy: "custom", extraMonthlySatang: 100000 });
    const closed: AppState = { ...s, debts: s.debts.map((d) => ({ ...d, allowPartial: false })) };
    const open: AppState = { ...s, debts: s.debts.map((d) => ({ ...d, allowPartial: d.code === "PN-002" })) };
    const noPartial = runSimulation(closed, extra);
    expect(noPartial.rows.map((x) => x.debtBalance)).toEqual(noPartial.baselineRows.map((x) => x.debtBalance));
    const withPartial = runSimulation(open, extra);
    expect(withPartial.rows.map((x) => x.debtBalance)).not.toEqual(withPartial.baselineRows.map((x) => x.debtBalance));
  });
});

describe("weekly recurrence", () => {
  const weekly = tx({ id: "w", recurrence: "weekly", occurredAt: "2026-10-30T08:00" });

  it("should return five occurrences when the month has five matching weekdays", () => {
    expect(occurrencesInMonth(weekly, "2026-11").map((o) => o.occurredAt.slice(0, 10))).toEqual([
      "2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27",
    ]);
    const fiveFridays = tx({ recurrence: "weekly", occurredAt: "2026-10-02T08:00" });
    expect(occurrencesInMonth(fiveFridays, "2026-10").map((o) => o.occurredAt.slice(0, 10))).toEqual([
      "2026-10-02", "2026-10-09", "2026-10-16", "2026-10-23", "2026-10-30",
    ]);
  });

  it("should return five Mondays when November 2026 contains five of them", () => {
    const mondays = tx({ recurrence: "weekly", occurredAt: "2026-10-26T08:00" });
    const dates = occurrencesInMonth(mondays, "2026-11").map((o) => o.occurredAt.slice(0, 10));
    expect(dates).toHaveLength(5);
    expect(dates).toEqual(["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
  });

  it("should return nothing when the month is before the start", () => {
    expect(occurrencesInMonth(weekly, "2026-09")).toEqual([]);
  });

  it("should keep the original transaction when the month contains the start date", () => {
    const o = occurrencesInMonth(weekly, "2026-10");
    expect(o).toHaveLength(1);
    expect(o[0]).toBe(weekly);
  });

  it("should stop at recurrenceUntil when it falls inside the month", () => {
    const limited = { ...weekly, recurrenceUntil: "2026-11-15" };
    expect(occurrencesInMonth(limited, "2026-11").map((o) => o.occurredAt.slice(0, 10))).toEqual(["2026-11-06", "2026-11-13"]);
    expect(occurrencesInMonth(limited, "2026-12")).toEqual([]);
  });

  it("should not drop or shift occurrences when the start is years in the past", () => {
    const oldMonday = tx({ recurrence: "weekly", occurredAt: "2000-01-03T08:00" });
    expect(occurrencesInMonth(oldMonday, "2026-11").map((o) => o.occurredAt)).toEqual([
      "2026-11-02T08:00", "2026-11-09T08:00", "2026-11-16T08:00", "2026-11-23T08:00", "2026-11-30T08:00",
    ]);
    const oldFriday = tx({ recurrence: "weekly", occurredAt: "2000-01-07T21:30" });
    expect(occurrencesInMonth(oldFriday, "2026-11").map((o) => o.occurredAt)).toEqual([
      "2026-11-06T21:30", "2026-11-13T21:30", "2026-11-20T21:30", "2026-11-27T21:30",
    ]);
  });
});

describe("debt payment spend handling", () => {
  it("should exclude debt_payment from every spend figure when a transaction uses that category", () => {
    const s = createNov2026State(NOW);
    const debtTx = tx({ categoryId: "debt_payment", amountSatang: 500000, source: "line" });
    expect(isSpend(debtTx)).toBe(false);
    const withTx = { ...s, transactions: [debtTx] };
    const a = monthSummary(s, MONTH);
    const b = monthSummary(withTx, MONTH);
    expect(b.actualSpendSatang).toBe(a.actualSpendSatang);
    expect(b.unbudgetedSatang).toBe(a.unbudgetedSatang);
    expect(b.budgetLines.map((l) => l.actualSatang)).toEqual(a.budgetLines.map((l) => l.actualSatang));
  });
});

describe("debtFreeMonth", () => {
  it("should be null once the only debt is paid off and follow its last unpaid slot before that", () => {
    const s = createNov2026State(NOW);
    const target = s.debts.find((d) => d.code === "PN-002")!;
    const before = debtFreeMonth(s);
    const only: AppState = { ...s, debts: [target] };
    const r = payOffDebt(only, target.id, MONTH, "2026-11-24T10:00");
    if (!r.ok) throw new Error(r.error);
    expect(debtFreeMonth(only)).toBe("2027-03");
    expect(debtFreeMonth(r.state)).toBeNull();
    expect(before).toBe("2027-06");
  });
});

describe("store baseline", () => {
  const newStore = () => createFintrackStore(createNov2026State(NOW), () => ({
    persist: () => true, flush: async () => true,
  }), { today: TODAY });
  const shortTermTotal = (s: AppState) => totalDebtBalance({ debts: s.debts, payments: [] }, { shortTermOnly: true });

  it("should keep the baseline when an edit lowers an existing debt", () => {
    const store = newStore();
    const baseline = store.getState().state.settings.baselineDebtSatang;
    const first = store.getState().state.debts[0];
    store.getState().upsertDebt({ ...first, remainingInstallments: 1 });
    expect(store.getState().state.settings.baselineDebtSatang).toBe(baseline);
    expect(shortTermTotal(store.getState().state)).toBeLessThan(baseline);
  });

  it("should recompute the baseline from the current debts when a new debt is added", () => {
    const store = newStore();
    const baseline = store.getState().state.settings.baselineDebtSatang;
    const first = store.getState().state.debts[0];
    store.getState().upsertDebt({ ...first, id: crypto.randomUUID(), code: "NEW-1", remainingInstallments: 2, monthlyPaymentSatang: 10000 });
    const after = store.getState().state;
    expect(after.settings.baselineDebtSatang).toBe(shortTermTotal(after));
    expect(after.settings.baselineDebtSatang).not.toBe(baseline);
  });
});

describe("paid_at round trip", () => {
  it("should write an explicit +07:00 offset and read the same Bangkok wall-clock back", () => {
    const s = createNov2026State(NOW);
    s.payments.push({
      id: "p1", debtId: s.debts[0].id, month: MONTH, kind: "installment", amountSatang: 100, discountSatang: 0,
      paidAt: "2026-11-24T23:30", note: "", voidedAt: null, source: "web",
    });
    const rows = stateToRows(s, USER_ID);
    expect(rows.debt_payments[0].paid_at).toBe("2026-11-24T23:30:00+07:00");
    rows.debt_payments[0] = { ...rows.debt_payments[0], paid_at: "2026-11-24T16:30:00+00:00" };
    expect(rowsToState(rows)?.payments[0].paidAt).toBe("2026-11-24T23:30");
  });

  it("should not expose the LINE link code in the client state or the exported JSON when the row has one", () => {
    const rows = stateToRows(createNov2026State(NOW), USER_ID);
    rows.settings = { ...rows.settings!, line_link_code: "ABC123", line_user_id: "U-line" };
    const state = rowsToState(rows)!;
    expect(Object.keys(state.settings).sort()).toEqual([
      "baselineDebtSatang", "carFullPaymentSatang", "customCategories", "extraIncomeMonthlySatang", "grossSalarySatang",
      "minReserveSatang", "netSalarySatang", "openingSavingsSatang", "planStartMonth", "pvdMonthlySatang",
      "salaryDay", "savingsPlanDay",
    ]);
    const json = exportJson(state);
    expect(json).not.toContain("ABC123");
    expect(json).not.toContain("U-line");
  });
});
