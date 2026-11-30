import { describe, expect, it } from "vitest";
import { computeKpis, monthSummary } from "@/features/finance/domain/cashflow";
import { runSimulation, type SimInput } from "@/features/finance/domain/simulator";
import { applyScenario, buildForecast, EMPTY_SCENARIO, hasReimbursement } from "@/features/finance/domain/forecast";
import type { AppState, Debt, DebtPayment } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";

const MONTH = "2026-11";
const NEXT = "2026-12";
const OWN_BAHT = 1000;
const DAD_BAHT = 2000;
const seed = () => createNov2026State(new Date("2026-11-24T00:00:00Z"));

const debtOf = (id: string, monthlyBaht: number, paidOnBehalf: boolean, over: Partial<Debt> = {}): Debt => ({
  ...seed().debts[0], id, code: id.toUpperCase(), group: "other", monthlyPaymentSatang: monthlyBaht * 100,
  remainingInstallments: 6, totalInstallments: null, firstDueMonth: MONTH, paidOnBehalf, allowPartial: true, ...over,
});
const build = (debts: Debt[], payments: DebtPayment[] = []): AppState => ({ ...seed(), debts, payments, transactions: [], budgetItems: [] });
const payment = (debtId: string, kind: DebtPayment["kind"], amountSatang: number, month = MONTH): DebtPayment => ({
  id: `00000000-0000-4000-8000-0000000002${{ payoff: "01", partial: "02", installment: "03" }[kind]}`, debtId, month, kind, amountSatang, discountSatang: 0,
  paidAt: `${month}-10T10:00`, note: "", voidedAt: null, source: "web",
});
const unflag = (state: AppState): AppState => ({ ...state, debts: state.debts.map((d) => ({ ...d, paidOnBehalf: false })) });

describe("reimbursement for paidOnBehalf debts", () => {
  it("should equal the flagged debt outflow and raise available cash by that amount when one own and one flagged debt exist", () => {
    const flagged = build([debtOf("own", OWN_BAHT, false), debtOf("dad", DAD_BAHT, true)]);
    const unflagged = unflag(flagged);

    const a = monthSummary(flagged, MONTH);
    const b = monthSummary(unflagged, MONTH);

    expect(a.reimbursementSatang).toBe(DAD_BAHT * 100);
    expect(b.reimbursementSatang).toBe(0);
    expect(a.availableSatang - b.availableSatang).toBe(DAD_BAHT * 100);
    expect(a.plannedFreeSatang - b.plannedFreeSatang).toBe(DAD_BAHT * 100);
    expect(a.debtBurdenSatang).toBe(b.debtBurdenSatang);
    expect(a.projectedExpenseSatang).toBe(b.projectedExpenseSatang);
    expect(a.incomeSatang).toBe(b.incomeSatang);
    expect(a.salarySatang).toBe(b.salarySatang);
    expect(a.otherIncomeSatang).toBe(b.otherIncomeSatang);
    expect(a.ownDebtBurdenSatang).toBe(OWN_BAHT * 100);
    expect(computeKpis(flagged, MONTH).dtiPct).toBeLessThan(computeKpis(unflagged, MONTH).dtiPct);
    expect(computeKpis(flagged, MONTH).debtBurden).toBe(computeKpis(unflagged, MONTH).debtBurden);
  });

  it("should keep dtiPct and ownDebtBurdenSatang equal to the own-only state when a flagged debt is added", () => {
    const ownOnly = build([debtOf("own", OWN_BAHT, false)]);
    const both = build([debtOf("own", OWN_BAHT, false), debtOf("dad", DAD_BAHT, true)]);

    expect(computeKpis(both, MONTH).dtiPct).toBe(computeKpis(ownOnly, MONTH).dtiPct);
    expect(monthSummary(both, MONTH).ownDebtBurdenSatang).toBe(monthSummary(ownOnly, MONTH).ownDebtBurdenSatang);
    expect(computeKpis(both, MONTH).available).toBe(computeKpis(ownOnly, MONTH).available);
  });

  it("should reimburse the whole burden and give dtiPct 0 when only flagged debts exist", () => {
    const state = build([debtOf("dad", DAD_BAHT, true)]);
    const s = monthSummary(state, MONTH);
    expect(s.reimbursementSatang).toBe(s.debtBurdenSatang);
    expect(s.ownDebtBurdenSatang).toBe(0);
    expect(computeKpis(state, MONTH).dtiPct).toBe(0);
    expect(s.availableSatang).toBe(monthSummary(build([]), MONTH).availableSatang);
  });

  it("should give reimbursement 0 and unchanged fields when no debt is flagged", () => {
    const state = build([debtOf("own", OWN_BAHT, false), debtOf("own2", 500, false)]);
    const { reimbursementSatang, ...rest } = monthSummary(state, MONTH);
    expect(reimbursementSatang).toBe(0);
    expect(rest.availableSatang).toBe(rest.incomeSatang - rest.projectedExpenseSatang);
    expect(rest.plannedFreeSatang).toBe(rest.incomeSatang - rest.budgetedTotalSatang - rest.debtBurdenSatang);
    const rows = buildForecast(state, { months: 3, currentMonth: MONTH });
    expect(rows.every((r) => r.reimbursement === 0)).toBe(true);
    expect(rows.every((r) => r.remaining === r.income - r.totalExpense)).toBe(true);
  });

  it("should give reimbursement 0 when the flagged debt has not started yet", () => {
    const state = build([debtOf("dad", DAD_BAHT, true, { firstDueMonth: NEXT })]);
    expect(monthSummary(state, MONTH).reimbursementSatang).toBe(0);
    expect(monthSummary(state, NEXT).reimbursementSatang).toBe(DAD_BAHT * 100);
  });

  it("should stop reimbursing after the last instalment when the flagged debt ends", () => {
    const state = build([debtOf("dad", DAD_BAHT, true, { remainingInstallments: 1 })]);
    expect(monthSummary(state, MONTH).reimbursementSatang).toBe(DAD_BAHT * 100);
    expect(monthSummary(state, NEXT).reimbursementSatang).toBe(0);
  });

  it("should follow the debt outflow when the flagged debt gets a partial payment", () => {
    const dad = debtOf("dad", DAD_BAHT, true);
    const state = build([dad], [payment(dad.id, "partial", 50000)]);
    const s = monthSummary(state, MONTH);
    expect(s.reimbursementSatang).toBe(s.debtBurdenSatang);
    expect(s.reimbursementSatang).toBeGreaterThan(0);
    expect(s.ownDebtBurdenSatang).toBe(0);
  });

  it("should reimburse nothing after a payoff when the flagged debt is paid off in an earlier month", () => {
    const dad = debtOf("dad", DAD_BAHT, true, { remainingInstallments: 3 });
    const state = build([dad], [payment(dad.id, "payoff", 600000)]);
    expect(monthSummary(state, MONTH).reimbursementSatang).toBe(monthSummary(state, MONTH).debtBurdenSatang);
    expect(monthSummary(state, NEXT).reimbursementSatang).toBe(0);
    expect(monthSummary(state, NEXT).debtBurdenSatang).toBe(0);
  });
});

describe("forecast with reimbursement", () => {
  it("should accumulate the reimbursement in remaining and savings when months pass", () => {
    const flagged = build([debtOf("own", OWN_BAHT, false), debtOf("dad", DAD_BAHT, true)]);
    const a = buildForecast(flagged, { months: 4, currentMonth: MONTH });
    const b = buildForecast(unflag(flagged), { months: 4, currentMonth: MONTH });

    a.forEach((row, i) => {
      expect(row.reimbursement).toBe(DAD_BAHT * 100);
      expect(row.remaining - b[i].remaining).toBe(DAD_BAHT * 100);
      expect(row.savings - b[i].savings).toBe(DAD_BAHT * 100 * (i + 1));
      expect(row.income).toBe(b[i].income);
      expect(row.totalExpense).toBe(b[i].totalExpense);
      expect(row.debtTotal).toBe(b[i].debtTotal);
      expect(row.debtBalance).toBe(b[i].debtBalance);
    });
  });

  it("should stop the reimbursement from the payoff month on when a scenario pays off the flagged debt", () => {
    const dad = debtOf("dad", DAD_BAHT, true);
    const state = build([dad]);
    const scenario = { ...EMPTY_SCENARIO(MONTH), payoffDebtIds: [dad.id] };
    const rows = buildForecast(applyScenario(state, scenario), { startMonth: MONTH, months: 4, currentMonth: MONTH });
    const base = buildForecast(state, { startMonth: MONTH, months: 4, currentMonth: MONTH });

    expect(rows[0].reimbursement).toBe(rows[0].debtTotal);
    expect(rows[1].reimbursement).toBe(0);
    expect(rows[2].reimbursement).toBe(0);
    expect(rows[3].reimbursement).toBe(0);
    expect(base[3].reimbursement).toBe(DAD_BAHT * 100);
  });

  it("should decide to show the reimbursement column only when some month has a reimbursement", () => {
    const flagged = build([debtOf("dad", DAD_BAHT, true)]);
    expect(hasReimbursement(buildForecast(flagged, { months: 3, currentMonth: MONTH }))).toBe(true);
    expect(hasReimbursement(buildForecast(unflag(flagged), { months: 3, currentMonth: MONTH }))).toBe(false);
    expect(hasReimbursement([])).toBe(false);
  });
});

describe("reimbursement amounts in edge months", () => {
  it("should reimburse exactly the payoff amount when the payoff happens in the month of an unpaid slot", () => {
    const dad = debtOf("dad", DAD_BAHT, true, { remainingInstallments: 3 });
    const state = build([dad], [payment(dad.id, "payoff", 600000)]);
    const s = monthSummary(state, MONTH);
    expect(s.debtBurdenSatang).toBe(600000);
    expect(s.reimbursementSatang).toBe(600000);
  });

  it("should attribute a paid-early instalment to its due month when it is paid ahead of time", () => {
    const dad = debtOf("dad", DAD_BAHT, true);
    const early = { ...payment(dad.id, "installment", DAD_BAHT * 100, NEXT), paidAt: `${MONTH}-05T10:00` };
    const state = build([dad], [early]);
    expect(monthSummary(state, MONTH).reimbursementSatang).toBe(DAD_BAHT * 100);
    expect(monthSummary(state, NEXT).reimbursementSatang).toBe(DAD_BAHT * 100);
    expect(monthSummary(state, NEXT).debtPaidSatang).toBe(DAD_BAHT * 100);
  });

  it("should reimburse the instalment plus the partial amount when a partial payment is made in the month", () => {
    const dad = debtOf("dad", DAD_BAHT, true);
    const state = build([dad], [payment(dad.id, "partial", 50000)]);
    expect(monthSummary(state, MONTH).reimbursementSatang).toBe(250000);
  });
});

describe("simulator with paidOnBehalf debts", () => {
  const input = (over: Partial<SimInput>): SimInput => ({
    strategy: "custom", lumpSumSatang: 2000000, extraMonthlySatang: 0, reserveSatang: 0, candidateIds: [], customIds: [],
    discounts: {}, currentMonth: MONTH, horizonMonths: 6, ...over,
  });
  const gain = (r: ReturnType<typeof runSimulation>) => r.projectedSavingsSatang - r.baselineSavingsSatang;

  it("should give gain 0 and relief 0 when the closed debt is paid on behalf", () => {
    const dad = debtOf("dad", DAD_BAHT, true);
    const r = runSimulation(build([dad]), input({ candidateIds: [dad.id], customIds: [dad.id] }));
    expect(r.closedCount).toBe(1);
    expect(r.monthlyReliefSatang).toBe(0);
    expect(r.items[0].reliefSatang).toBe(0);
    expect(gain(r)).toBe(0);
  });

  it("should keep the full gain and relief when the closed debt is not flagged", () => {
    const own = debtOf("own", DAD_BAHT, false);
    const r = runSimulation(build([own]), input({ candidateIds: [own.id], customIds: [own.id] }));
    expect(r.monthlyReliefSatang).toBe(DAD_BAHT * 100);
    expect(gain(r)).toBe(DAD_BAHT * 6 * 100);
  });

  it("should count only the own debt in gain and relief when a mixed set is closed", () => {
    const own = debtOf("own", OWN_BAHT, false);
    const dad = debtOf("dad", DAD_BAHT, true);
    const r = runSimulation(build([own, dad]), input({ candidateIds: [own.id, dad.id], customIds: [own.id, dad.id] }));
    expect(r.closedCount).toBe(2);
    expect(r.monthlyReliefSatang).toBe(OWN_BAHT * 100);
    expect(gain(r)).toBe(OWN_BAHT * 6 * 100);
  });

  it("should not pick a flagged debt when the cash flow strategy looks for the best relief", () => {
    const own = debtOf("own", OWN_BAHT, false);
    const dad = debtOf("dad", DAD_BAHT, true);
    const r = runSimulation(build([own, dad]), input({ strategy: "cashflow", candidateIds: [own.id, dad.id] }));
    expect(r.items.map((i) => i.debt.id)).toEqual([own.id]);
  });

  it("should show interest saved 0 when only a flagged debt has a discount", () => {
    const dad = debtOf("dad", DAD_BAHT, true);
    const r = runSimulation(build([dad]), input({ candidateIds: [dad.id], customIds: [dad.id], discounts: { [dad.id]: 100000 } }));
    expect(r.closedCount).toBe(1);
    expect(r.interestSavedSatang).toBeNull();
  });

  it("should count only the own discount in interest saved when a mixed set is closed", () => {
    const own = debtOf("own", OWN_BAHT, false);
    const dad = debtOf("dad", DAD_BAHT, true);
    const r = runSimulation(build([own, dad]), input({
      candidateIds: [own.id, dad.id], customIds: [own.id, dad.id], discounts: { [own.id]: 30000, [dad.id]: 100000 },
    }));
    expect(r.interestSavedSatang).toBe(30000);
  });
});
