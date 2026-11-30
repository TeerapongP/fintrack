import { addDays, format, parse } from "date-fns";
import { DEBT_CATEGORY_ID, NON_SPEND_CATEGORY_IDS, SAVING_CATEGORY_IDS } from "./categories";
import { addMonths, dateInMonth, monthOf, monthRange, type MonthKey } from "./dates";
import { pct, sumSatang, type Satang } from "./money";
import { totalDebtBalance, totalDebtOutflow } from "./schedule";
import type { AppState, BudgetItem, Transaction } from "./types";

/** Expands recurring transactions into the concrete occurrences that fall inside `month`. */
export function occurrencesInMonth(tx: Transaction, month: MonthKey): Transaction[] {
  const startDate = tx.occurredAt.slice(0, 10);
  const startMonth = monthOf(startDate);
  const time = tx.occurredAt.slice(10);
  if (tx.recurrence === "none") return startMonth === month ? [tx] : [];
  if (month < startMonth) return [];
  if (tx.recurrenceUntil && month > monthOf(tx.recurrenceUntil)) return [];
  const within = (date: string) => !tx.recurrenceUntil || date <= tx.recurrenceUntil;

  if (tx.recurrence === "monthly") {
    if (month === startMonth) return [tx];
    const date = dateInMonth(month, Number(startDate.slice(8, 10)));
    return within(date) ? [{ ...tx, id: `${tx.id}@${date}`, occurredAt: `${date}${time}` }] : [];
  }

  // Weekly: occurrence k falls on startDate + 7k days. Find the k range that lands inside `month`.
  const start = parse(startDate, "yyyy-MM-dd", new Date());
  const firstOfMonth = parse(`${month}-01`, "yyyy-MM-dd", new Date());
  const firstOfNext = parse(`${addMonths(month, 1)}-01`, "yyyy-MM-dd", new Date());
  const dayMs = 24 * 60 * 60 * 1000;
  const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / dayMs);
  const firstWeek = Math.max(0, Math.ceil(daysBetween(start, firstOfMonth) / 7));
  const out: Transaction[] = [];
  for (let week = firstWeek; ; week++) {
    const date = format(addDays(start, week * 7), "yyyy-MM-dd");
    if (date >= format(firstOfNext, "yyyy-MM-dd")) break;
    if (!within(date)) break;
    out.push(week === 0 ? tx : { ...tx, id: `${tx.id}@${date}`, occurredAt: `${date}${time}` });
  }
  return out;
}

export function transactionsInMonth(txs: Transaction[], month: MonthKey): Transaction[] {
  return txs
    .flatMap((t) => occurrencesInMonth(t, month))
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

/** The single spend definition: debt payments come from Debts, savings/investment are not spending. */
export function isSpend(tx: Transaction): boolean {
  return tx.type === "expense" && tx.categoryId !== DEBT_CATEGORY_ID && !NON_SPEND_CATEGORY_IDS.includes(tx.categoryId);
}

export interface BudgetLine {
  item: BudgetItem;
  budgetSatang: Satang;
  actualSatang: Satang;
  /** What the month will really cost: the larger of budget and actual. */
  effectiveSatang: Satang;
  overSatang: Satang;
}

export interface MonthSummary {
  month: MonthKey;
  incomeSatang: Satang;
  salarySatang: Satang;
  otherIncomeSatang: Satang;
  budgetLines: BudgetLine[];
  budgetedFixedSatang: Satang;
  budgetedLivingSatang: Satang;
  budgetedTotalSatang: Satang;
  /** Actual non-debt spending recorded in the Transaction Tracker. */
  actualSpendSatang: Satang;
  unbudgetedSatang: Satang;
  overBudgetSatang: Satang;
  /** Scheduled debt cash-out (paid + still due) — comes from Debts, never from transactions. */
  debtBurdenSatang: Satang;
  /** Part of `debtBurdenSatang` that is the user's own burden (excludes debts paid on behalf of someone else). Used for DTI only. */
  ownDebtBurdenSatang: Satang;
  /**
   * Money transferred back by someone else for debts flagged `paidOnBehalf`: assumed equal to that month's outflow of those debts.
   * Counts toward money available, never toward `incomeSatang` (DTI divides own debt by income).
   */
  reimbursementSatang: Satang;
  /** Debt cash that has actually been paid this month. */
  debtPaidSatang: Satang;
  /** Actual money out = recorded spend + debt actually paid. */
  actualExpenseSatang: Satang;
  /** Projected cash-out = effective budgets + unbudgeted + debt burden. */
  projectedExpenseSatang: Satang;
  /** income + reimbursement − budgeted total − debt burden (budget view). */
  plannedFreeSatang: Satang;
  /** income + reimbursement − projected expense (reflects overspending). */
  availableSatang: Satang;
  savingTransfersSatang: Satang;
}

export function monthSummary(state: AppState, month: MonthKey): MonthSummary {
  const { settings } = state;
  const txs = transactionsInMonth(state.transactions, month);
  const active = month >= settings.planStartMonth;

  const incomeTxs = txs.filter((t) => t.type === "income");
  const salaryTxs = incomeTxs.filter((t) => t.categoryId === "salary");
  const salary = salaryTxs.length
    ? sumSatang(salaryTxs.map((t) => t.amountSatang))
    : active
      ? settings.netSalarySatang
      : 0;
  const otherIncome =
    sumSatang(incomeTxs.filter((t) => t.categoryId !== "salary").map((t) => t.amountSatang)) +
    (active ? settings.extraIncomeMonthlySatang : 0);

  const spendTxs = txs.filter(isSpend);
  const budgetLines: BudgetLine[] = state.budgetItems.map((item) => {
    const actual = sumSatang(spendTxs.filter((t) => item.categoryIds.includes(t.categoryId)).map((t) => t.amountSatang));
    const budget = active ? item.amountSatang : 0;
    return {
      item,
      budgetSatang: budget,
      actualSatang: actual,
      effectiveSatang: Math.max(budget, actual),
      overSatang: Math.max(0, actual - budget),
    };
  });
  const covered = new Set(state.budgetItems.flatMap((i) => i.categoryIds));
  const unbudgeted = sumSatang(
    spendTxs.filter((t) => !covered.has(t.categoryId)).map((t) => t.amountSatang),
  );
  const actualSpend = sumSatang(spendTxs.map((t) => t.amountSatang));

  const budgetedFixed = sumSatang(budgetLines.filter((l) => l.item.kind === "fixed").map((l) => l.budgetSatang));
  const budgetedLiving = sumSatang(budgetLines.filter((l) => l.item.kind === "living").map((l) => l.budgetSatang));
  const effective = sumSatang(budgetLines.map((l) => l.effectiveSatang));
  const over = sumSatang(budgetLines.map((l) => l.overSatang));

  const debtBurden = totalDebtOutflow(state, month);
  const ownDebtBurden = totalDebtOutflow(state, month, { excludeOnBehalf: true });
  const debtPaid = sumSatang(
    state.payments.filter((p) => !p.voidedAt && p.month === month).map((p) => p.amountSatang),
  );
  const reimbursement = debtBurden - ownDebtBurden;
  const income = salary + otherIncome;
  const projectedExpense = effective + unbudgeted + debtBurden;

  return {
    month,
    incomeSatang: income,
    salarySatang: salary,
    otherIncomeSatang: otherIncome,
    budgetLines,
    budgetedFixedSatang: budgetedFixed,
    budgetedLivingSatang: budgetedLiving,
    budgetedTotalSatang: budgetedFixed + budgetedLiving,
    actualSpendSatang: actualSpend,
    unbudgetedSatang: unbudgeted,
    overBudgetSatang: over,
    debtBurdenSatang: debtBurden,
    ownDebtBurdenSatang: ownDebtBurden,
    reimbursementSatang: reimbursement,
    debtPaidSatang: debtPaid,
    actualExpenseSatang: actualSpend + debtPaid,
    projectedExpenseSatang: projectedExpense,
    plannedFreeSatang: income + reimbursement - budgetedFixed - budgetedLiving - debtBurden,
    availableSatang: income + reimbursement - projectedExpense,
    savingTransfersSatang: sumSatang(
      txs.filter((t) => t.type === "expense" && SAVING_CATEGORY_IDS.includes(t.categoryId)).map((t) => t.amountSatang),
    ),
  };
}

/** Real money in the savings pool: opening balance + recorded transfers up to and including `month`. */
export function actualSavings(state: AppState, month: MonthKey): Satang {
  const first = state.transactions.reduce<MonthKey | null>((min, t) => {
    const m = monthOf(t.occurredAt);
    return min === null || m < min ? m : min;
  }, null);
  if (first === null || first > month) return state.settings.openingSavingsSatang;
  const months = monthRange(first, Math.max(1, monthDiffInclusive(first, month)));
  return (
    state.settings.openingSavingsSatang +
    sumSatang(months.map((m) => monthSummary(state, m).savingTransfersSatang))
  );
}

function monthDiffInclusive(a: MonthKey, b: MonthKey): number {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return (by - ay) * 12 + (bm - am) + 1;
}

export interface Kpis {
  month: MonthKey;
  income: Satang;
  actualExpense: Satang;
  debtBurden: Satang;
  available: Satang;
  actualSavings: Satang;
  totalDebt: Satang;
  shortTermDebt: Satang;
  savingsRatePct: number;
  dtiPct: number;
}

export function computeKpis(state: AppState, month: MonthKey): Kpis {
  const s = monthSummary(state, month);
  return {
    month,
    income: s.incomeSatang,
    actualExpense: s.actualExpenseSatang,
    debtBurden: s.debtBurdenSatang,
    available: s.availableSatang,
    actualSavings: actualSavings(state, month),
    totalDebt: totalDebtBalance(state),
    shortTermDebt: totalDebtBalance(state, { shortTermOnly: true }),
    savingsRatePct: pct(s.availableSatang, s.incomeSatang),
    dtiPct: pct(s.ownDebtBurdenSatang, s.incomeSatang),
  };
}

export { addMonths };
