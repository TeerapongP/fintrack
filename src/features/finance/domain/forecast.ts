import { actualSavings, monthSummary } from "./cashflow";
import { addMonths, monthRange, type MonthKey } from "./dates";
import { formatTHB, sumSatang, type Satang } from "./money";
import { debtBalanceAfter, debtBalance, paymentsByDebt, summarizeDebt, totalDebtOutflow } from "./schedule";
import type { AppState, DebtGroup, DebtPayment } from "./types";

export interface ForecastRow {
  month: MonthKey;
  income: Satang;
  fixedLiving: Satang;
  paynext: Satang;
  spaylater: Satang;
  phone: Satang;
  headphones: Satang;
  trip: Satang;
  otherDebt: Satang;
  debtTotal: Satang;
  totalExpense: Satang;
  /** Money transferred back for debts flagged `paidOnBehalf`; part of `remaining`, not of `income` or `totalExpense`. */
  reimbursement: Satang;
  /** income + reimbursement − totalExpense. */
  remaining: Satang;
  /** Projected savings pool at the end of the month (actual + projected). */
  savings: Satang;
  /** Debt still owed after the month, assuming scheduled payments are met. */
  debtBalance: Satang;
}

/**
 * Month-by-month projection. Rows before `currentMonth` use recorded savings transfers,
 * rows from `currentMonth` on assume the whole leftover is saved (projection, not fact).
 */
export function buildForecast(
  state: AppState,
  opts: { startMonth?: MonthKey; months?: number; currentMonth: MonthKey },
): ForecastRow[] {
  const start = opts.startMonth ?? state.settings.planStartMonth;
  const months = monthRange(start, opts.months ?? 24);
  let savings = actualSavings(state, addMonths(start, -1));
  const shortTerm = state.debts.filter((d) => d.shortTerm);
  const grouped = paymentsByDebt(state.payments);

  return months.map((month) => {
    const s = monthSummary(state, month);
    const g = (group: DebtGroup) => totalDebtOutflow(state, month, { group });
    const paynext = g("paynext");
    const spaylater = g("spaylater");
    const phone = g("phone");
    const headphones = g("headphones");
    const trip = g("trip");
    const otherDebt = g("other");
    const debtTotal = s.debtBurdenSatang;
    const fixedLiving = sumSatang(s.budgetLines.map((l) => l.effectiveSatang)) + s.unbudgetedSatang;
    const totalExpense = fixedLiving + debtTotal;
    const remaining = s.incomeSatang + s.reimbursementSatang - totalExpense;
    savings += month < opts.currentMonth ? s.savingTransfersSatang : remaining;
    return {
      month,
      income: s.incomeSatang,
      fixedLiving,
      paynext,
      spaylater,
      phone,
      headphones,
      trip,
      otherDebt,
      debtTotal,
      totalExpense,
      reimbursement: s.reimbursementSatang,
      remaining,
      savings,
      debtBalance: sumSatang(shortTerm.map((d) => debtBalanceAfter(d, grouped.get(d.id) ?? [], month))),
    };
  });
}

/** Whether any month receives a reimbursement, so views only show the column when it matters. */
export function hasReimbursement(rows: ForecastRow[]): boolean {
  return rows.some((r) => r.reimbursement !== 0);
}

/** First month in which the debt balance (short-term) reaches zero, null if none unpaid. */
export function debtFreeMonth(state: AppState): MonthKey | null {
  let last: MonthKey | null = null;
  for (const d of state.debts) {
    if (!d.shortTerm) continue;
    if (debtBalance(d, state.payments) === 0) continue;
    const end = summarizeDebt(d, state.payments).payoffMonth;
    if (end !== null && (last === null || end > last)) last = end;
  }
  return last;
}

export function firstMonthReaching(rows: ForecastRow[], target: Satang): MonthKey | null {
  return rows.find((r) => r.savings >= target)?.month ?? null;
}

/* ---------------- Scenario planning ---------------- */

export interface Scenario {
  salaryDelta: Satang;
  rentDelta: Satang;
  /** Monthly fuel cost when the car is used again (replaces the fuel budget). null = unchanged. */
  fuelMonthly: Satang | null;
  carFullPayment: boolean;
  extraIncomeMonthly: Satang;
  payoffDebtIds: string[];
  /** User-confirmed early payoff discounts (satang) per debt id. */
  payoffDiscounts?: Record<string, Satang>;
  payoffMonth: MonthKey;
  emergencyExpense: { month: MonthKey; amount: Satang } | null;
}

export const EMPTY_SCENARIO = (payoffMonth: MonthKey): Scenario => ({
  salaryDelta: 0,
  rentDelta: 0,
  fuelMonthly: null,
  carFullPayment: false,
  extraIncomeMonthly: 0,
  payoffDebtIds: [],
  payoffMonth,
  emergencyExpense: null,
});

export function isScenarioEmpty(sc: Scenario): boolean {
  return (
    sc.salaryDelta === 0 &&
    sc.rentDelta === 0 &&
    sc.fuelMonthly === null &&
    !sc.carFullPayment &&
    sc.extraIncomeMonthly === 0 &&
    sc.payoffDebtIds.length === 0 &&
    sc.emergencyExpense === null
  );
}

/** Payoff discounts that equal or exceed the balance would make a debt free to close, so the debt is left out. */
export function scenarioErrors(state: AppState, sc: Scenario): string[] {
  return sc.payoffDebtIds.flatMap((id) => {
    const debt = state.debts.find((d) => d.id === id);
    if (!debt) return [];
    const balance = debtBalance(debt, state.payments);
    const discount = sc.payoffDiscounts?.[id] ?? 0;
    if (balance <= 0 || discount < balance) return [];
    return [`ส่วนลดของ ${debt.name} (${formatTHB(discount)}) เท่ากับหรือมากกว่ายอดคงเหลือ (${formatTHB(balance)}) จึงไม่นำรายการนี้มาคำนวณ`];
  });
}

/** Returns a modified COPY of the state. The real data is never touched. */
export function applyScenario(state: AppState, sc: Scenario): AppState {
  const settings = {
    ...state.settings,
    netSalarySatang: state.settings.netSalarySatang + sc.salaryDelta,
    extraIncomeMonthlySatang: state.settings.extraIncomeMonthlySatang + sc.extraIncomeMonthly,
  };
  const budgetItems = state.budgetItems.map((item) => {
    if (item.categoryIds.includes("rent")) return { ...item, amountSatang: Math.max(0, item.amountSatang + sc.rentDelta) };
    if (item.categoryIds.includes("fuel") && sc.fuelMonthly !== null) return { ...item, amountSatang: sc.fuelMonthly };
    if (item.categoryIds.includes("car_payment") && sc.carFullPayment) {
      return { ...item, amountSatang: state.settings.carFullPaymentSatang };
    }
    return item;
  });
  const virtualPayoffs: DebtPayment[] = sc.payoffDebtIds.flatMap((id) => {
    const debt = state.debts.find((d) => d.id === id);
    if (!debt) return [];
    const balance = debtBalance(debt, state.payments);
    if (balance <= 0) return [];
    const discount = Math.max(0, sc.payoffDiscounts?.[id] ?? 0);
    if (discount >= balance) return [];
    return [
      {
        id: `scenario-${id}`,
        debtId: id,
        month: sc.payoffMonth,
        kind: "payoff" as const,
        amountSatang: balance - discount,
        discountSatang: discount,
        paidAt: `${sc.payoffMonth}-01T00:00`,
        note: "scenario",
        voidedAt: null,
        source: "web" as const,
      },
    ];
  });
  const transactions = sc.emergencyExpense
    ? [
        ...state.transactions,
        {
          id: "scenario-emergency",
          type: "expense" as const,
          amountSatang: sc.emergencyExpense.amount,
          occurredAt: `${sc.emergencyExpense.month}-15T12:00`,
          categoryId: "__scenario_emergency",
          paymentMethod: "",
          note: "scenario",
          tags: [],
          recurrence: "none" as const,
          recurrenceUntil: null,
          source: "web" as const,
        },
      ]
    : state.transactions;
  return { ...state, settings, budgetItems, payments: [...state.payments, ...virtualPayoffs], transactions };
}
