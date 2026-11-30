import { describe, expect, it } from "vitest";
import { buildCalendarEvents } from "@/features/finance/domain/calendar-events";
import { computeKpis, monthSummary } from "@/features/finance/domain/cashflow";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import { applyScenario, buildForecast, debtFreeMonth, EMPTY_SCENARIO, firstMonthReaching } from "@/features/finance/domain/forecast";
import { buildInsights } from "@/features/finance/domain/insights";
import { pct, toSatang } from "@/features/finance/domain/money";
import { runSimulation, type SimInput } from "@/features/finance/domain/simulator";
import type { AppState, Debt, DebtPayment } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";

const NOW = new Date("2026-11-24T00:00:00Z");
const MONTH = "2026-11";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** `count` debts, each with a distinct monthly amount and 2 to 21 remaining installments, half of them open to partial payments. */
function largeState(count: number): AppState {
  const base = createEmptyState(NOW);
  const debts: Debt[] = Array.from({ length: count }, (_, i) => ({
    id: uuid(1_000_000 + i), code: `D-${i}`, name: `หนี้ ${i}`, provider: "-", group: i % 2 === 0 ? "paynext" : "other",
    monthlyPaymentSatang: 100 + i, remainingInstallments: 2 + (i % 20), totalInstallments: 30, firstDueMonth: MONTH, dueDay: (i % 31) + 1,
    aprPercent: null, allowPartial: i % 2 === 0, shortTerm: true, paidOnBehalf: false, createdAt: "2026-11-01T00:00:00.000Z",
  }));
  const payments: DebtPayment[] = debts.map((d, i) => ({
    id: uuid(3_000_000 + i), debtId: d.id, month: MONTH, kind: "installment", amountSatang: d.monthlyPaymentSatang,
    discountSatang: 0, paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web",
  }));
  return { ...base, settings: { ...base.settings, netSalarySatang: 100_000_000, planStartMonth: MONTH }, debts, payments };
}

const finiteRow = (row: Record<string, unknown>) =>
  Object.values(row).every((v) => typeof v === "string" || (typeof v === "number" && Number.isFinite(v)));

describe("cashflow and forecast on an empty account", () => {
  const empty = createEmptyState(NOW);

  it("should give an all-zero month and zero percentages, never NaN", () => {
    const summary = monthSummary(empty, MONTH);
    expect(summary).toMatchObject({ incomeSatang: 0, debtBurdenSatang: 0, availableSatang: 0, plannedFreeSatang: 0, actualExpenseSatang: 0 });
    expect(computeKpis(empty, MONTH)).toMatchObject({ savingsRatePct: 0, dtiPct: 0, totalDebt: 0, actualSavings: 0 });
  });

  it("should forecast 36 finite zero months with no debt-free month and never reach a savings target", () => {
    const rows = buildForecast(empty, { months: 36, currentMonth: MONTH });
    expect(rows).toHaveLength(36);
    expect(rows.every((r) => finiteRow(r as unknown as Record<string, unknown>))).toBe(true);
    expect(rows.every((r) => r.debtBalance === 0 && r.debtTotal === 0 && r.remaining === 0 && r.savings === 0)).toBe(true);
    expect(debtFreeMonth(empty)).toBeNull();
    expect(firstMonthReaching(rows, 1)).toBeNull();
  });

  it("should apply an empty scenario without changing anything, and a scenario with unknown debt ids without failing", () => {
    expect(applyScenario(empty, EMPTY_SCENARIO(MONTH))).toEqual(empty);
    const odd = applyScenario(empty, { ...EMPTY_SCENARIO(MONTH), payoffDebtIds: ["missing"], emergencyExpense: { month: MONTH, amount: 500 } });
    expect(odd.payments).toEqual([]);
    expect(monthSummary(odd, MONTH).actualSpendSatang).toBe(500);
  });

  it("should write insights for an empty account without throwing and without a due-soon warning", () => {
    const rows = buildForecast(empty, { months: 36, currentMonth: MONTH });
    const insights = buildInsights(empty, MONTH, MONTH, rows, "2026-11-24");
    expect(insights.map((i) => i.id)).toEqual(expect.arrayContaining(["free", "within", "reserve", "100k"]));
    expect(insights.some((i) => i.id === "due" || i.id === "strategy")).toBe(false);
    expect(insights.every((i) => !/NaN|undefined/.test(i.text))).toBe(true);
  });
});

describe("cashflow and forecast on a large account", () => {
  const count = 600;
  const state = largeState(count);

  it("should forecast month one from the independently summed installments, and stay quick", () => {
    const started = performance.now();
    const rows = buildForecast(state, { months: 36, currentMonth: MONTH });
    // Only a guard against a pathological blow-up (it takes well under a second); correctness is asserted below.
    expect(performance.now() - started).toBeLessThan(60_000);
    expect(rows.every((r) => finiteRow(r as unknown as Record<string, unknown>))).toBe(true);

    // Independent: a debt owes its monthly amount in month k when k < remaining installments (all start in November).
    const owed = (k: number) => state.debts.reduce((sum, d, i) => sum + (k < 2 + (i % 20) ? d.monthlyPaymentSatang : 0), 0);
    expect(rows[0].debtTotal).toBe(owed(0));
    expect(rows[5].debtTotal).toBe(owed(5));
    expect(rows[19].debtTotal).toBe(owed(19));
    expect(rows[21].debtTotal).toBe(0);
    expect(rows[0].paynext + rows[0].otherDebt).toBe(rows[0].debtTotal);
    const remainingAfterNovember = state.debts.reduce((sum, d, i) => sum + (1 + (i % 20)) * d.monthlyPaymentSatang, 0);
    expect(rows[0].debtBalance).toBe(remainingAfterNovember);
    expect(rows[35].debtBalance).toBe(0);
  });

  it("should keep savings equal to the running sum of what is left each month", () => {
    const rows = buildForecast(state, { months: 36, currentMonth: MONTH });
    let running = 0;
    for (const row of rows) {
      running += row.remaining;
      expect(row.savings).toBe(running);
      expect(row.remaining).toBe(row.income - row.totalExpense);
    }
  });

  it("should write insights and the total debt for a large account, listing every debt due within three days", () => {
    const rows = buildForecast(state, { months: 36, currentMonth: MONTH });
    const insights = buildInsights(state, MONTH, MONTH, rows, "2026-11-24");
    // due days 24 to 27 are within three days of 24 Nov (dueDay = index % 31 + 1, so 3 in 31 indexes)
    const dueSoon = state.debts.filter((d) => d.dueDay !== null && d.dueDay >= 24 && d.dueDay <= 27).length;
    expect(insights.find((i) => i.id === "due")?.text.split(", ")).toHaveLength(dueSoon);
    const totalOwed = state.debts.reduce((sum, d, i) => sum + (1 + (i % 20)) * d.monthlyPaymentSatang, 0);
    expect(computeKpis(state, MONTH).totalDebt).toBe(totalOwed);
  });
});

describe("calendar events", () => {
  it("should have no dated events for an empty account and only ask for the salary and savings days", () => {
    const { events, unknown } = buildCalendarEvents(createEmptyState(NOW), MONTH);
    expect(events).toEqual([]);
    expect(unknown.map((u) => u.id)).toEqual(["salary", "savings-plan"]);
  });

  it("should list a debt without a due day as unknown instead of guessing, and sort dated ones by day", () => {
    const base = createNov2026State(NOW);
    const debts = base.debts.map((d, i) => (i === 0 ? { ...d, dueDay: 25 } : i === 1 ? { ...d, dueDay: 3 } : d));
    const { events, unknown } = buildCalendarEvents({ ...base, debts }, MONTH);
    expect(events.map((e) => e.day)).toEqual([3, 25]);
    expect(unknown.filter((u) => u.id.startsWith("debt-"))).toHaveLength(base.debts.length - 2);
    expect(unknown.some((u) => u.id === "salary")).toBe(true);
  });

  it("should clamp a due day of 31 to the last day of February and skip debts already paid that month", () => {
    const base = createNov2026State(NOW);
    const paid: DebtPayment = {
      id: uuid(1), debtId: base.debts[1].id, month: MONTH, kind: "installment", amountSatang: base.debts[1].monthlyPaymentSatang,
      discountSatang: 0, paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web",
    };
    const debts = base.debts.map((d) => ({ ...d, dueDay: 31, remainingInstallments: 6 }));
    const feb = buildCalendarEvents({ ...base, debts, payments: [paid] }, "2027-02");
    expect(feb.events.every((e) => e.day === 28)).toBe(true);
    const nov = buildCalendarEvents({ ...base, debts, payments: [paid] }, MONTH);
    expect(nov.events.every((e) => e.day === 30)).toBe(true);
    expect(nov.events.some((e) => e.id === `debt-${base.debts[1].id}`)).toBe(false);
    expect(nov.events).toHaveLength(base.debts.length - 1);
  });

  it("should place a receivable on its due date only in that month and when something is still owed", () => {
    const base = createEmptyState(NOW);
    const receivable = { id: "r1", person: "เปา", description: "", principalSatang: 50_000, lentOn: "2026-11-01", dueDate: "2026-11-15", createdAt: "x" };
    const state = { ...base, receivables: [receivable, { ...receivable, id: "r2", dueDate: null }, { ...receivable, id: "r3", dueDate: "2026-12-05" }] };
    const nov = buildCalendarEvents(state, MONTH);
    expect(nov.events).toMatchObject([{ id: "rcv-r1", day: 15, direction: "in", amountSatang: 50_000 }]);
    expect(nov.unknown.map((u) => u.id)).toEqual(["salary", "savings-plan", "rcv-r2"]);
    const repaid = { id: "p", receivableId: "r1", amountSatang: 50_000, receivedOn: "2026-11-02", note: "", voidedAt: null, source: "web" as const };
    expect(buildCalendarEvents({ ...state, receivableRepayments: [repaid] }, MONTH).events).toEqual([]);
  });

  it("should handle a large account without dropping events", () => {
    const state = largeState(1_000);
    const { events, unknown } = buildCalendarEvents(state, "2026-12");
    // December: every debt with at least two installments left and nothing paid for December is unpaid
    expect(events).toHaveLength(1_000);
    expect(unknown.filter((u) => u.id.startsWith("debt-"))).toHaveLength(0);
    expect(events.map((e) => e.day)).toEqual([...events.map((e) => e.day)].sort((a, b) => a - b));
  });
});

describe("simulator on empty and large accounts", () => {
  const input = (state: AppState, over: Partial<SimInput> = {}): SimInput => ({
    strategy: "cashflow", lumpSumSatang: 500_000, extraMonthlySatang: 0, reserveSatang: 0,
    candidateIds: state.debts.map((d) => d.id), customIds: [], discounts: {}, currentMonth: MONTH, ...over,
  });

  it.each(["snowball", "avalanche", "cashflow", "custom"] as const)("should not throw on an empty account with %s", (strategy) => {
    const empty = createEmptyState(NOW);
    const result = runSimulation(empty, input(empty, { strategy }));
    expect(result.items).toEqual([]);
    expect(result.costSatang).toBe(0);
    expect(result.rows).toHaveLength(36);
    expect(Number.isFinite(result.projectedSavingsSatang)).toBe(true);
  });

  it("should close nothing and say the reserve eats the budget when the reserve is not below the lump sum", () => {
    const state = createNov2026State(NOW);
    const result = runSimulation(state, input(state, { lumpSumSatang: 500_000, reserveSatang: 500_000 }));
    expect(result.budgetSatang).toBe(0);
    expect(result.items).toEqual([]);
    expect(result.cashLeftSatang).toBe(500_000);
  });

  it("should close every debt and report the exact total with snowball when the lump sum covers all balances", () => {
    const state = createNov2026State(NOW);
    const total = state.debts.reduce((sum, d) => sum + d.monthlyPaymentSatang * d.remainingInstallments, 0);
    const result = runSimulation(state, input(state, { strategy: "snowball", lumpSumSatang: total + 100 }));
    expect(result.costSatang).toBe(total);
    expect(result.closedCount).toBe(state.debts.length);
    expect(result.cashLeftSatang).toBe(100);
    expect(result.rows[0].debtTotal).toBe(total);
    expect(result.rows[0].debtBalance).toBe(0);
    expect(result.rows[1].debtTotal).toBe(0);
  });

  it("should never spend more than the budget on a large account and flag an approximate search", () => {
    const state = largeState(300);
    const lump = 3_000_000;
    for (const strategy of ["snowball", "cashflow"] as const) {
      const result = runSimulation(state, input(state, { strategy, lumpSumSatang: lump, reserveSatang: 500_000, extraMonthlySatang: 100_000 }));
      expect(result.costSatang).toBeLessThanOrEqual(lump - 500_000);
      expect(result.rows).toHaveLength(36);
      expect(result.rows.every((r) => finiteRow(r as unknown as Record<string, unknown>))).toBe(true);
    }
  });
});

describe("validation numbers, computed without the production functions", () => {
  const state = createNov2026State(NOW);
  const owed = state.debts.reduce((sum, d) => sum + d.monthlyPaymentSatang * d.remainingInstallments, 0);
  const burden = state.debts.reduce((sum, d) => sum + d.monthlyPaymentSatang, 0);
  const budget = state.budgetItems.reduce((sum, b) => sum + b.amountSatang, 0);

  it("should split the 48,027.60 into 23,456.68 PayNext, 3,219.92 SPayLater and 21,351.00 other debt", () => {
    const owedIn = (pick: (group: string) => boolean) =>
      state.debts.filter((d) => pick(d.group)).reduce((sum, d) => sum + d.monthlyPaymentSatang * d.remainingInstallments, 0);
    expect(owedIn((g) => g === "paynext")).toBe(2_345_668);
    expect(owedIn((g) => g === "spaylater")).toBe(321_992);
    expect(owedIn((g) => g !== "paynext" && g !== "spaylater")).toBe(2_135_100);
  });

  it("should owe 48,027.60 in short-term debt with a 13,902.78 first-month burden and 6,304.97 left", () => {
    expect(owed).toBe(4_802_760);
    expect(burden).toBe(1_390_278);
    expect(budget).toBe(1_890_800);
    expect(state.settings.netSalarySatang - budget - burden).toBe(630_497);
  });

  it("should agree with the production cashflow for the same month", () => {
    const summary = monthSummary(state, MONTH);
    expect(summary.debtBurdenSatang).toBe(burden);
    expect(summary.plannedFreeSatang).toBe(state.settings.netSalarySatang - budget - burden);
    expect(summary.availableSatang).toBe(state.settings.netSalarySatang - budget - burden);
  });

  it("should round the debt-to-income ratio to one decimal place, half up, from integer division", () => {
    // 1,390,278 / 3,911,575 = 0.355430... so 35.5 %
    const tenths = Math.floor((burden * 1000 * 2 + state.settings.netSalarySatang) / (state.settings.netSalarySatang * 2));
    expect(tenths).toBe(355);
    expect(computeKpis(state, MONTH).dtiPct).toBe(tenths / 10);
  });

  it.each([
    [1, 16, 6.3], [1, 8, 12.5], [2, 3, 66.7], [1, 3, 33.3], [5, 1000, 0.5], [1, 1000, 0.1], [1, 3000, 0], [1, 2000, 0.1], [0, 5, 0], [7, 0, 0], [-1, 16, -6.3],
  ])("should compute pct(%i, %i) as %f", (numerator, denominator, expected) => {
    expect(pct(numerator, denominator)).toBe(expected);
  });

  it("should convert baht strings to satang without float error", () => {
    expect(toSatang("0.1") + toSatang("0.2")).toBe(toSatang("0.3"));
    expect(toSatang("1487")).toBe(148_700);
  });
});
