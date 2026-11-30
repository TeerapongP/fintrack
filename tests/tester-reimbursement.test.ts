import { describe, expect, it } from "vitest";
import { computeKpis, monthSummary } from "@/features/finance/domain/cashflow";
import { addMonths, type MonthKey } from "@/features/finance/domain/dates";
import { applyScenario, buildForecast, EMPTY_SCENARIO, hasReimbursement } from "@/features/finance/domain/forecast";
import { toSatang } from "@/features/finance/domain/money";
import { summarizeDebt, totalDebtOutflow } from "@/features/finance/domain/schedule";
import { runSimulation, type SimInput } from "@/features/finance/domain/simulator";
import type { AppState, Debt, DebtPayment } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";

/* Black-box tests for the "paid on behalf" reimbursement feature, written from the spec.
 * Scenario: net salary 45,000, two car loans of 5,908 x 44 (one paid for someone else), a student loan,
 * PayNext debts and one rent budget item. All figures are synthetic. */

const START: MonthKey = "2026-11";
const NET_SALARY = toSatang("45000");
const CAR = toSatang("5908");
const STUDENT = toSatang("698");
const CAR_MONTHS = 44;
const proto = createNov2026State(new Date("2026-11-24T00:00:00Z")).debts[0];

let seq = 0;
const debt = (over: Partial<Debt> & Pick<Debt, "code" | "monthlyPaymentSatang" | "remainingInstallments">): Debt => ({
  ...proto,
  id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
  name: over.code,
  provider: "",
  group: "other",
  totalInstallments: null,
  firstDueMonth: START,
  dueDay: null,
  aprPercent: null,
  allowPartial: false,
  shortTerm: true,
  paidOnBehalf: false,
  ...over,
});

interface Spec { code: string; monthly: number; count: number; flagged?: boolean }
const OWN_CAR: Spec = { code: "CAR-OWN", monthly: CAR, count: CAR_MONTHS };
const FLAGGED_CAR: Spec = { code: "CAR-FLAG", monthly: CAR, count: CAR_MONTHS, flagged: true };
const STUDENT_LOAN: Spec = { code: "STU", monthly: STUDENT, count: 333 };
const PAYNEXT: Spec[] = [
  { code: "PN-A", monthly: toSatang("1063"), count: 5 },
  { code: "PN-B", monthly: toSatang("526.31"), count: 4 },
  { code: "PN-C", monthly: toSatang("837"), count: 4 },
];
const SPECS: Spec[] = [OWN_CAR, FLAGGED_CAR, STUDENT_LOAN, ...PAYNEXT];

const toDebt = (s: Spec): Debt =>
  debt({
    code: s.code, monthlyPaymentSatang: s.monthly, remainingInstallments: s.count, paidOnBehalf: !!s.flagged,
    shortTerm: s.code.startsWith("PN"), group: s.code.startsWith("PN") ? "paynext" : "other",
  });

function stateOf(debts: Debt[], payments: DebtPayment[] = []): AppState {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  return {
    ...base,
    settings: { ...base.settings, netSalarySatang: NET_SALARY, extraIncomeMonthlySatang: 0, openingSavingsSatang: 0, planStartMonth: START },
    budgetItems: [{ id: "rent-item", name: "ค่าเช่าที่พัก", kind: "fixed", amountSatang: toSatang("6000"), categoryIds: ["rent"], dueDay: null }],
    debts,
    payments,
    transactions: [],
    goals: [],
  };
}
const scenarioState = (specs: Spec[] = SPECS) => stateOf(specs.map(toDebt));
const flagOff = (state: AppState): AppState => ({ ...state, debts: state.debts.map((d) => ({ ...d, paidOnBehalf: false })) });
const without = (state: AppState, code: string): AppState => ({ ...state, debts: state.debts.filter((d) => d.code !== code) });
const code = (state: AppState, c: string) => state.debts.find((d) => d.code === c)!;
const monthAt = (i: number): MonthKey => addMonths(START, i);

/** Expected cash due in month index `i` computed straight from the specs, never from the app. */
const owed = (specs: Spec[], i: number, only?: (s: Spec) => boolean) =>
  specs.filter((s) => (only ? only(s) : true)).reduce((sum, s) => sum + (i >= 0 && i < s.count ? s.monthly : 0), 0);

let payId = 0;
const pay = (debtId: string, kind: DebtPayment["kind"], amountSatang: number, month: MonthKey, over: Partial<DebtPayment> = {}): DebtPayment => ({
  id: `00000000-0000-4000-9000-${String(++payId).padStart(12, "0")}`,
  debtId, month, kind, amountSatang, discountSatang: 0, paidAt: `${month}-10T10:00`, note: "", voidedAt: null, source: "web", ...over,
});

describe("tester: reimbursement amounts in the car scenario", () => {
  it("should reimburse 5,908 in each of the 44 months and 0 afterwards when one car is paid on behalf", () => {
    const state = scenarioState();
    for (let i = 0; i < CAR_MONTHS; i++) expect(monthSummary(state, monthAt(i)).reimbursementSatang, `month ${i}`).toBe(CAR);
    for (const i of [44, 45, 60, 100, 333]) expect(monthSummary(state, monthAt(i)).reimbursementSatang, `month ${i}`).toBe(0);
  });

  it("should reimburse nothing before the first due month when the plan looks at the past", () => {
    expect(monthSummary(scenarioState(), "2026-10").reimbursementSatang).toBe(0);
  });

  it("should raise available, planned free and debt-adjusted cash by exactly 5,908 against the same state with the flag off", () => {
    const on = scenarioState();
    const off = flagOff(on);
    for (const i of [0, 1, 5, 20, 43]) {
      const a = monthSummary(on, monthAt(i));
      const b = monthSummary(off, monthAt(i));
      expect(a.availableSatang - b.availableSatang, `available ${i}`).toBe(CAR);
      expect(a.plannedFreeSatang - b.plannedFreeSatang, `plannedFree ${i}`).toBe(CAR);
    }
    for (const i of [44, 45, 80]) {
      expect(monthSummary(on, monthAt(i)).availableSatang).toBe(monthSummary(off, monthAt(i)).availableSatang);
      expect(monthSummary(on, monthAt(i)).plannedFreeSatang).toBe(monthSummary(off, monthAt(i)).plannedFreeSatang);
    }
  });

  it("should match the hand-computed available cash when the first month is calculated from the specs", () => {
    const s = monthSummary(scenarioState(), START);
    const burden = owed(SPECS, 0);
    expect(s.debtBurdenSatang).toBe(burden);
    expect(s.availableSatang).toBe(NET_SALARY + CAR - toSatang("6000") - burden);
    expect(s.plannedFreeSatang).toBe(NET_SALARY + CAR - toSatang("6000") - burden);
  });

  it("should leave income, salary, other income, debt burden, cash out and balances untouched when the flag is toggled", () => {
    const on = scenarioState();
    const off = flagOff(on);
    for (const i of [0, 3, 10, 43, 44]) {
      const a = monthSummary(on, monthAt(i));
      const b = monthSummary(off, monthAt(i));
      expect(a.incomeSatang).toBe(b.incomeSatang);
      expect(a.incomeSatang).toBe(NET_SALARY);
      expect(a.salarySatang).toBe(NET_SALARY);
      expect(a.otherIncomeSatang).toBe(0);
      expect(a.debtBurdenSatang).toBe(b.debtBurdenSatang);
      expect(a.projectedExpenseSatang).toBe(b.projectedExpenseSatang);
      expect(a.actualExpenseSatang).toBe(b.actualExpenseSatang);
      expect(a.debtPaidSatang).toBe(b.debtPaidSatang);
      expect(a.savingTransfersSatang).toBe(b.savingTransfersSatang);
    }
    const ka = computeKpis(on, START);
    const kb = computeKpis(off, START);
    expect(ka.income).toBe(kb.income);
    expect(ka.debtBurden).toBe(kb.debtBurden);
    expect(ka.actualExpense).toBe(kb.actualExpense);
    expect(ka.actualSavings).toBe(kb.actualSavings);
    expect(ka.totalDebt).toBe(kb.totalDebt);
    expect(ka.shortTermDebt).toBe(kb.shortTermDebt);
  });

  it("should not touch debt balances or schedules when the flag is toggled", () => {
    const on = scenarioState();
    const off = flagOff(on);
    for (const d of on.debts) {
      const other = code(off, d.code);
      expect(summarizeDebt(d, on.payments)).toEqual(summarizeDebt(other, off.payments));
    }
    expect(summarizeDebt(code(on, "CAR-FLAG"), []).balance).toBe(CAR * CAR_MONTHS);
    expect(summarizeDebt(code(on, "CAR-FLAG"), []).payoffMonth).toBe(monthAt(CAR_MONTHS - 1));
  });

  it("should keep a tiny rent-only month exact when the reimbursement never enters the salary", () => {
    const on = scenarioState([FLAGGED_CAR]);
    const s = monthSummary(on, START);
    expect(s.salarySatang + s.otherIncomeSatang).toBe(s.incomeSatang);
    expect(s.incomeSatang).toBe(NET_SALARY);
    expect(s.reimbursementSatang).toBe(CAR);
  });
});

describe("tester: DTI uses the own debt burden only", () => {
  it("should equal the DTI of a state without the flagged car when the car is paid on behalf", () => {
    const on = scenarioState();
    const absent = without(on, "CAR-FLAG");
    for (const i of [0, 7, 43, 44]) {
      expect(computeKpis(on, monthAt(i)).dtiPct, `dti ${i}`).toBe(computeKpis(absent, monthAt(i)).dtiPct);
      expect(monthSummary(on, monthAt(i)).ownDebtBurdenSatang).toBe(monthSummary(absent, monthAt(i)).debtBurdenSatang);
    }
  });

  it("should divide the own burden by salary only when the DTI is computed", () => {
    const on = scenarioState();
    const own = owed(SPECS, 0, (s) => !s.flagged);
    expect(monthSummary(on, START).ownDebtBurdenSatang).toBe(own);
    expect(computeKpis(on, START).dtiPct).toBe(Math.round((own / NET_SALARY) * 1000) / 10);
  });

  it("should be lower than the all-own DTI when the flag is on and identical to it when no car is flagged", () => {
    const on = scenarioState();
    const off = flagOff(on);
    expect(computeKpis(on, START).dtiPct).toBeLessThan(computeKpis(off, START).dtiPct);
    const noFlags = scenarioState(SPECS.map((s) => ({ ...s, flagged: false })));
    expect(computeKpis(noFlags, START).dtiPct).toBe(computeKpis(off, START).dtiPct);
  });

  it("should not let the reimbursement change dtiPct when extra income is added", () => {
    const on = scenarioState();
    const withExtra = { ...on, settings: { ...on.settings, extraIncomeMonthlySatang: toSatang("5000") } };
    const own = owed(SPECS, 0, (s) => !s.flagged);
    expect(computeKpis(withExtra, START).dtiPct).toBe(Math.round((own / (NET_SALARY + toSatang("5000"))) * 1000) / 10);
  });

  it("should split totalDebtOutflow into own plus reimbursed amounts when excludeOnBehalf is used", () => {
    const on = scenarioState();
    for (const i of [0, 4, 44]) {
      const all = totalDebtOutflow(on, monthAt(i));
      const ownOnly = totalDebtOutflow(on, monthAt(i), { excludeOnBehalf: true });
      expect(all - ownOnly).toBe(monthSummary(on, monthAt(i)).reimbursementSatang);
    }
  });
});

describe("tester: forecast with reimbursement", () => {
  const opts = { startMonth: START, months: 48, currentMonth: START };

  it("should raise remaining by 5,908 for 44 months and not afterwards when compared with the flag off", () => {
    const a = buildForecast(scenarioState(), opts);
    const b = buildForecast(flagOff(scenarioState()), opts);
    a.forEach((row, i) => {
      const diff = i < CAR_MONTHS ? CAR : 0;
      expect(row.reimbursement, `reimb ${i}`).toBe(diff);
      expect(row.remaining - b[i].remaining, `remaining ${i}`).toBe(diff);
    });
  });

  it("should make cumulative savings differ by n x 5,908 and then freeze at 44 x 5,908 when months pass", () => {
    const a = buildForecast(scenarioState(), opts);
    const b = buildForecast(flagOff(scenarioState()), opts);
    a.forEach((row, i) => {
      expect(row.savings - b[i].savings, `savings ${i}`).toBe(Math.min(i + 1, CAR_MONTHS) * CAR);
    });
  });

  it("should keep income, expense, debt totals and debt balance unchanged when the flag is toggled", () => {
    const a = buildForecast(scenarioState(), opts);
    const b = buildForecast(flagOff(scenarioState()), opts);
    a.forEach((row, i) => {
      expect(row.income).toBe(b[i].income);
      expect(row.totalExpense).toBe(b[i].totalExpense);
      expect(row.debtTotal).toBe(b[i].debtTotal);
      expect(row.fixedLiving).toBe(b[i].fixedLiving);
      expect(row.debtBalance).toBe(b[i].debtBalance);
      expect(row.otherDebt).toBe(b[i].otherDebt);
    });
  });

  it("should define remaining as income plus reimbursement minus total expense when every row is checked", () => {
    for (const row of buildForecast(scenarioState(), opts)) expect(row.remaining).toBe(row.income + row.reimbursement - row.totalExpense);
  });

  it("should produce output with zero reimbursement everywhere when no debt is flagged", () => {
    const noFlags = scenarioState(SPECS.map((s) => ({ ...s, flagged: false })));
    const rows = buildForecast(noFlags, opts);
    expect(rows.every((r) => r.reimbursement === 0)).toBe(true);
    expect(rows.every((r) => r.remaining === r.income - r.totalExpense)).toBe(true);
    let savings = 0;
    for (const r of rows) {
      savings += r.remaining;
      expect(r.savings).toBe(savings);
    }
  });

  it("should deep-equal the same state built a second time when the flag is off everywhere", () => {
    const first = flagOff(scenarioState());
    const second = stateOf(SPECS.map((s) => ({ ...toDebt({ ...s, flagged: false }), id: code(first, s.code).id })));
    expect(buildForecast(second, opts)).toEqual(buildForecast(first, opts));
    for (const i of [0, 10, 44]) {
      expect(monthSummary(second, monthAt(i))).toEqual(monthSummary(first, monthAt(i)));
      expect(monthSummary(first, monthAt(i)).reimbursementSatang).toBe(0);
    }
  });

  it("should give the same monthSummary values as the pre-feature formulas when no debt is flagged", () => {
    const state = flagOff(scenarioState());
    for (let i = 0; i < 12; i++) {
      const s = monthSummary(state, monthAt(i));
      expect(s.availableSatang).toBe(s.incomeSatang - s.projectedExpenseSatang);
      expect(s.plannedFreeSatang).toBe(s.incomeSatang - s.budgetedTotalSatang - s.debtBurdenSatang);
      expect(s.debtBurdenSatang).toBe(owed(SPECS, i));
    }
  });
});

describe("tester: hasReimbursement decides the UI column and caption", () => {
  it("should be true when a flagged debt is active in the forecast window", () => {
    expect(hasReimbursement(buildForecast(scenarioState(), { months: 36, currentMonth: START }))).toBe(true);
  });

  it("should be false when no debt is flagged", () => {
    expect(hasReimbursement(buildForecast(flagOff(scenarioState()), { months: 36, currentMonth: START }))).toBe(false);
  });

  it("should be false when the only flagged debt starts after the forecast window", () => {
    const late = stateOf([debt({ code: "LATE", monthlyPaymentSatang: CAR, remainingInstallments: 12, paidOnBehalf: true, firstDueMonth: "2030-01" })]);
    expect(hasReimbursement(buildForecast(late, { months: 24, currentMonth: START }))).toBe(false);
    expect(hasReimbursement(buildForecast(late, { months: 60, currentMonth: START }))).toBe(true);
  });

  it("should be false when the flagged debt was already paid off before the window", () => {
    const dead = debt({ code: "DEAD", monthlyPaymentSatang: CAR, remainingInstallments: 3, paidOnBehalf: true, firstDueMonth: "2026-09" });
    const state = stateOf([dead]);
    expect(hasReimbursement(buildForecast(state, { startMonth: "2026-12", months: 12, currentMonth: "2026-12" }))).toBe(false);
  });

  it("should be false for an empty forecast and for a state with no debts at all", () => {
    expect(hasReimbursement([])).toBe(false);
    expect(hasReimbursement(buildForecast(stateOf([]), { months: 12, currentMonth: START }))).toBe(false);
  });

  it("should stay true for the base rows when a scenario pays the flagged car off in the start month", () => {
    const state = scenarioState();
    const payoff = { ...EMPTY_SCENARIO(START), payoffDebtIds: [code(state, "CAR-FLAG").id] };
    const base = buildForecast(state, { months: 36, currentMonth: START });
    const scenarioRows = buildForecast(applyScenario(state, payoff), { months: 36, currentMonth: START });
    expect(hasReimbursement(base)).toBe(true);
    // Payoff month reimburses the payoff cash, afterwards nothing is reimbursed.
    expect(scenarioRows[0].reimbursement).toBe(CAR * CAR_MONTHS);
    expect(scenarioRows.slice(1).every((r) => r.reimbursement === 0)).toBe(true);
  });

  it("should show the column only because of the base when the scenario removes every reimbursement after month one", () => {
    const state = scenarioState([FLAGGED_CAR]);
    const payoff = { ...EMPTY_SCENARIO(monthAt(1)), payoffDebtIds: [code(state, "CAR-FLAG").id] };
    const scenarioRows = buildForecast(applyScenario(state, payoff), { startMonth: monthAt(2), months: 6, currentMonth: START });
    expect(hasReimbursement(scenarioRows)).toBe(false);
    expect(hasReimbursement(buildForecast(state, { startMonth: monthAt(2), months: 6, currentMonth: START }))).toBe(true);
  });
});

describe("tester: reimbursement boundaries", () => {
  it("should start reimbursing in the first due month when the flagged debt begins next month", () => {
    const state = stateOf([debt({ code: "NEXT", monthlyPaymentSatang: CAR, remainingInstallments: 6, paidOnBehalf: true, firstDueMonth: monthAt(1) })]);
    expect(monthSummary(state, START).reimbursementSatang).toBe(0);
    expect(monthSummary(state, monthAt(1)).reimbursementSatang).toBe(CAR);
    expect(monthSummary(state, monthAt(6)).reimbursementSatang).toBe(CAR);
    expect(monthSummary(state, monthAt(7)).reimbursementSatang).toBe(0);
  });

  it("should reimburse the last instalment and nothing the month after when the debt has one installment left", () => {
    const state = stateOf([debt({ code: "LAST", monthlyPaymentSatang: CAR, remainingInstallments: 1, paidOnBehalf: true })]);
    expect(monthSummary(state, START).reimbursementSatang).toBe(CAR);
    expect(monthSummary(state, monthAt(1)).reimbursementSatang).toBe(0);
  });

  it("should reimburse nothing when the flagged debt has no installments left", () => {
    const state = stateOf([debt({ code: "ZERO", monthlyPaymentSatang: CAR, remainingInstallments: 0, paidOnBehalf: true })]);
    expect(monthSummary(state, START).reimbursementSatang).toBe(0);
    expect(hasReimbursement(buildForecast(state, { months: 12, currentMonth: START }))).toBe(false);
  });

  it("should reimburse the full payoff cash in the payoff month and nothing after when the debt is paid off", () => {
    const d = debt({ code: "PAYOFF", monthlyPaymentSatang: toSatang("1000"), remainingInstallments: 5, paidOnBehalf: true });
    const state = stateOf([d], [pay(d.id, "payoff", toSatang("5000"), START)]);
    const s = monthSummary(state, START);
    expect(s.debtBurdenSatang).toBe(toSatang("5000"));
    expect(s.reimbursementSatang).toBe(toSatang("5000"));
    expect(s.ownDebtBurdenSatang).toBe(0);
    for (let i = 1; i < 6; i++) expect(monthSummary(state, monthAt(i)).reimbursementSatang).toBe(0);
    expect(summarizeDebt(d, state.payments).balance).toBe(0);
  });

  it("should reimburse exactly the debt outflow in every month when a payoff settles the whole schedule from its month", () => {
    const d = debt({ code: "MID", monthlyPaymentSatang: toSatang("1000"), remainingInstallments: 5, paidOnBehalf: true });
    const state = stateOf([d], [pay(d.id, "payoff", toSatang("3000"), monthAt(2))]);
    for (let i = 0; i < 7; i++) {
      const s = monthSummary(state, monthAt(i));
      expect(s.reimbursementSatang, `month ${i}`).toBe(s.debtBurdenSatang);
    }
    // A payoff settles every still-unpaid slot, so the payoff month carries the payoff cash and later months nothing.
    expect(monthSummary(state, monthAt(2)).reimbursementSatang).toBe(toSatang("3000"));
    expect(monthSummary(state, monthAt(3)).reimbursementSatang).toBe(0);
    expect(monthSummary(state, monthAt(4)).reimbursementSatang).toBe(0);
  });

  it("should add the partial payment to the reimbursement when a partial payment is made in the month", () => {
    const d = debt({ code: "PART", monthlyPaymentSatang: toSatang("1000"), remainingInstallments: 5, paidOnBehalf: true, allowPartial: true });
    const state = stateOf([d], [pay(d.id, "partial", toSatang("300"), START)]);
    const s = monthSummary(state, START);
    expect(s.reimbursementSatang).toBe(s.debtBurdenSatang);
    expect(s.reimbursementSatang).toBe(toSatang("1300"));
    expect(s.ownDebtBurdenSatang).toBe(0);
    expect(s.incomeSatang).toBe(NET_SALARY);
    // The partial cuts the LAST slot, so the final month shrinks and the reimbursement follows it.
    expect(monthSummary(state, monthAt(4)).reimbursementSatang).toBe(toSatang("700"));
  });

  it("should follow the cash actually paid when an installment is paid ahead of its due month", () => {
    const d = debt({ code: "EARLY", monthlyPaymentSatang: toSatang("1000"), remainingInstallments: 4, paidOnBehalf: true });
    const early = pay(d.id, "installment", toSatang("1000"), monthAt(1), { paidAt: `${START}-05T10:00` });
    const state = stateOf([d], [early]);
    expect(monthSummary(state, START).reimbursementSatang).toBe(toSatang("1000"));
    expect(monthSummary(state, monthAt(1)).reimbursementSatang).toBe(toSatang("1000"));
    expect(monthSummary(state, monthAt(1)).debtPaidSatang).toBe(toSatang("1000"));
    expect(monthSummary(state, monthAt(4)).reimbursementSatang).toBe(0);
  });

  it("should use the amount really paid when an installment was paid for a different amount than scheduled", () => {
    const d = debt({ code: "ODD", monthlyPaymentSatang: toSatang("1000"), remainingInstallments: 3, paidOnBehalf: true });
    const state = stateOf([d], [pay(d.id, "installment", toSatang("1100"), START)]);
    expect(monthSummary(state, START).reimbursementSatang).toBe(toSatang("1100"));
    expect(monthSummary(state, START).debtBurdenSatang).toBe(toSatang("1100"));
  });

  it("should ignore a voided payment when the reimbursement is calculated", () => {
    const d = debt({ code: "VOID", monthlyPaymentSatang: toSatang("1000"), remainingInstallments: 3, paidOnBehalf: true });
    const voided = pay(d.id, "payoff", toSatang("3000"), START, { voidedAt: `${START}-11T00:00` });
    const state = stateOf([d], [voided]);
    expect(monthSummary(state, START).reimbursementSatang).toBe(toSatang("1000"));
    expect(monthSummary(state, monthAt(2)).reimbursementSatang).toBe(toSatang("1000"));
  });

  it("should reimburse each flagged debt separately when several are flagged", () => {
    const state = stateOf([
      debt({ code: "F1", monthlyPaymentSatang: toSatang("500"), remainingInstallments: 2, paidOnBehalf: true }),
      debt({ code: "F2", monthlyPaymentSatang: toSatang("700"), remainingInstallments: 4, paidOnBehalf: true }),
      debt({ code: "OWN", monthlyPaymentSatang: toSatang("900"), remainingInstallments: 4 }),
    ]);
    expect(monthSummary(state, START).reimbursementSatang).toBe(toSatang("1200"));
    expect(monthSummary(state, monthAt(2)).reimbursementSatang).toBe(toSatang("700"));
    expect(monthSummary(state, monthAt(2)).ownDebtBurdenSatang).toBe(toSatang("900"));
  });

  it("should keep the reimbursement out of salary income when a recorded salary transaction exists", () => {
    const base = scenarioState([FLAGGED_CAR]);
    const state: AppState = {
      ...base,
      transactions: [{
        id: "salary-tx", type: "income", amountSatang: toSatang("46000"), occurredAt: `${START}-25T09:00`, categoryId: "salary",
        paymentMethod: "", note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web",
      }],
    };
    const s = monthSummary(state, START);
    expect(s.salarySatang).toBe(toSatang("46000"));
    expect(s.incomeSatang).toBe(toSatang("46000"));
    expect(s.availableSatang).toBe(toSatang("46000") + CAR - toSatang("6000") - CAR);
  });
});

describe("tester: simulator with flagged debts", () => {
  const MONTHLY = toSatang("1000");
  const input = (over: Partial<SimInput>): SimInput => ({
    strategy: "custom", lumpSumSatang: toSatang("100000"), extraMonthlySatang: 0, reserveSatang: 0,
    candidateIds: [], customIds: [], discounts: {}, currentMonth: START, horizonMonths: 6, ...over,
  });
  const flagged = (c = "F") => debt({ code: c, monthlyPaymentSatang: MONTHLY, remainingInstallments: 6, paidOnBehalf: true, allowPartial: true });
  const own = (c = "O", monthly = MONTHLY) => debt({ code: c, monthlyPaymentSatang: monthly, remainingInstallments: 6, allowPartial: true });
  const gain = (r: ReturnType<typeof runSimulation>) => r.projectedSavingsSatang - r.baselineSavingsSatang;
  const ids = (...ds: Debt[]) => ds.map((d) => d.id);

  it("should give gain 0 and relief 0 when only a flagged debt is closed", () => {
    const f = flagged();
    const r = runSimulation(stateOf([f]), input({ candidateIds: ids(f), customIds: ids(f) }));
    expect(r.closedCount).toBe(1);
    expect(r.costSatang).toBe(MONTHLY * 6);
    expect(r.monthlyReliefSatang).toBe(0);
    expect(r.items[0].reliefSatang).toBe(0);
    expect(gain(r)).toBe(0);
  });

  it("should give the full relief and gain when only an own debt is closed", () => {
    const o = own();
    const r = runSimulation(stateOf([o]), input({ candidateIds: ids(o), customIds: ids(o) }));
    expect(r.monthlyReliefSatang).toBe(MONTHLY);
    expect(gain(r)).toBe(MONTHLY * 6);
  });

  it("should count only the own debt in relief and gain when a flagged and an own debt are closed together", () => {
    const f = flagged();
    const o = own("O", toSatang("400"));
    const r = runSimulation(stateOf([f, o]), input({ candidateIds: ids(f, o), customIds: ids(f, o) }));
    expect(r.closedCount).toBe(2);
    expect(r.costSatang).toBe(MONTHLY * 6 + toSatang("400") * 6);
    expect(r.monthlyReliefSatang).toBe(toSatang("400"));
    expect(gain(r)).toBe(toSatang("400") * 6);
  });

  it("should still show gain 0 for a flagged debt when the horizon is shorter than its payoff month", () => {
    const f = flagged();
    const r = runSimulation(stateOf([f]), input({ candidateIds: ids(f), customIds: ids(f), horizonMonths: 3 }));
    expect(r.rows).toHaveLength(3);
    expect(gain(r)).toBe(0);
  });

  it("should add back only the part of the cost that the horizon did not repay when an own debt is closed in a short horizon", () => {
    const o = own();
    const r = runSimulation(stateOf([o]), input({ candidateIds: ids(o), customIds: ids(o), horizonMonths: 3 }));
    // Paid 6,000 in month one instead of 1,000, then saved 1,000 in each of the next two months: 3,000 short, plus 6,000 added back.
    expect(gain(r)).toBe(MONTHLY * 3);
  });

  it("should give gain 0 for a flagged debt when the snowball strategy picks it", () => {
    const f = flagged();
    const r = runSimulation(stateOf([f]), input({ strategy: "snowball", candidateIds: ids(f) }));
    expect(r.closedCount).toBe(1);
    expect(gain(r)).toBe(0);
    expect(r.monthlyReliefSatang).toBe(0);
  });

  it("should never pick a flagged debt when the cash flow strategy has a flagged and an own candidate", () => {
    const f = flagged();
    const o = own("O", toSatang("300"));
    const r = runSimulation(stateOf([f, o]), input({ strategy: "cashflow", candidateIds: ids(f, o) }));
    expect(r.items.map((i) => i.debt.id)).toEqual([o.id]);
  });

  it("should close nothing and warn when the cash flow strategy only has flagged candidates", () => {
    const f = flagged();
    const r = runSimulation(stateOf([f]), input({ strategy: "cashflow", candidateIds: ids(f) }));
    expect(r.items).toEqual([]);
    expect(r.closedCount).toBe(0);
    expect(r.warnings).toContain("ไม่มีชุดหนี้ที่ปิดได้ภายใต้งบนี้");
    expect(gain(r)).toBe(0);
  });

  it("should not pick a flagged debt even when it is far cheaper than any own debt under cash flow", () => {
    const cheap = debt({ code: "CHEAP", monthlyPaymentSatang: toSatang("10"), remainingInstallments: 2, paidOnBehalf: true });
    const o = own("O", toSatang("900"));
    const r = runSimulation(stateOf([cheap, o]), input({ strategy: "cashflow", lumpSumSatang: toSatang("6000"), candidateIds: ids(cheap, o) }));
    expect(r.items.map((i) => i.debt.code)).toEqual(["O"]);
  });

  it("should report no interest saved when only a flagged debt carries a discount", () => {
    const f = flagged();
    const r = runSimulation(stateOf([f]), input({ candidateIds: ids(f), customIds: ids(f), discounts: { [f.id]: toSatang("200") } }));
    expect(r.interestSavedSatang).toBeNull();
    expect(gain(r)).toBe(0);
  });

  it("should count only the own discount in interest saved when both debts carry one", () => {
    const f = flagged();
    const o = own("O", toSatang("400"));
    const r = runSimulation(stateOf([f, o]), input({
      candidateIds: ids(f, o), customIds: ids(f, o), discounts: { [f.id]: toSatang("200"), [o.id]: toSatang("50") },
    }));
    expect(r.interestSavedSatang).toBe(toSatang("50"));
    expect(r.costSatang).toBe(MONTHLY * 6 - toSatang("200") + toSatang("400") * 6 - toSatang("50"));
  });

  it("should report the own discount as interest saved when an own debt is closed with one", () => {
    const o = own();
    const r = runSimulation(stateOf([o]), input({ candidateIds: ids(o), customIds: ids(o), discounts: { [o.id]: toSatang("120") } }));
    expect(r.interestSavedSatang).toBe(toSatang("120"));
    expect(gain(r)).toBe(MONTHLY * 6);
  });

  it("should return an empty result identical to the baseline when the candidate set is empty", () => {
    const f = flagged();
    const o = own();
    const r = runSimulation(stateOf([f, o]), input({ candidateIds: [], customIds: [] }));
    expect(r.items).toEqual([]);
    expect(r.closedCount).toBe(0);
    expect(r.costSatang).toBe(0);
    expect(r.monthlyReliefSatang).toBe(0);
    expect(r.interestSavedSatang).toBeNull();
    expect(gain(r)).toBe(0);
    expect(r.rows).toEqual(r.baselineRows);
  });

  it("should leave a flagged debt alone when the extra monthly payment is spread over debts", () => {
    const f = flagged();
    const o = own("O", toSatang("300"));
    const r = runSimulation(stateOf([f, o]), input({ strategy: "custom", extraMonthlySatang: toSatang("500"), candidateIds: [], horizonMonths: 6 }));
    r.rows.forEach((row, i) => {
      expect(row.reimbursement, `reimb ${i}`).toBe(r.baselineRows[i].reimbursement);
    });
    // The flagged debt keeps its own schedule: the gap to an own-only run is exactly the flagged balance.
    const ownOnly = runSimulation(stateOf([o]), input({ strategy: "custom", extraMonthlySatang: toSatang("500"), candidateIds: [], horizonMonths: 6 }));
    r.rows.forEach((row, i) => {
      expect(row.debtBalance - ownOnly.rows[i].debtBalance, `flagged balance ${i}`).toBe(Math.max(0, 5 - i) * MONTHLY);
    });
    expect(r.rows[0].debtBalance).toBeLessThan(r.baselineRows[0].debtBalance);
  });

  it("should change nothing when the extra monthly payment is given and the only debt is flagged", () => {
    const f = flagged();
    const r = runSimulation(stateOf([f]), input({ extraMonthlySatang: toSatang("500"), candidateIds: [] }));
    expect(r.rows).toEqual(r.baselineRows);
    expect(gain(r)).toBe(0);
  });

  it("should list a flagged debt among the closed items when it is chosen explicitly, so the UI note can show", () => {
    const f = flagged();
    const o = own();
    const withFlag = runSimulation(stateOf([f, o]), input({ candidateIds: ids(f, o), customIds: ids(f) }));
    const withoutFlag = runSimulation(stateOf([f, o]), input({ candidateIds: ids(f, o), customIds: ids(o) }));
    expect(withFlag.items.some((i) => i.debt.paidOnBehalf)).toBe(true);
    expect(withoutFlag.items.some((i) => i.debt.paidOnBehalf)).toBe(false);
  });

  it("should reject a flagged discount that equals the balance and leave the debt out when the discount is too large", () => {
    const f = flagged();
    const r = runSimulation(stateOf([f]), input({ candidateIds: ids(f), customIds: ids(f), discounts: { [f.id]: MONTHLY * 6 } }));
    expect(r.items).toEqual([]);
    expect(r.errors).toHaveLength(1);
    expect(r.interestSavedSatang).toBeNull();
  });

  it("should treat a paid-off flagged debt as not closable when its balance is zero", () => {
    const f = flagged();
    const state = stateOf([f], [pay(f.id, "payoff", MONTHLY * 6, START)]);
    const r = runSimulation(state, input({ candidateIds: ids(f), customIds: ids(f) }));
    expect(r.items).toEqual([]);
    expect(gain(r)).toBe(0);
  });
});
