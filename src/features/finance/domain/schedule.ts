import { addMonths, type MonthKey } from "./dates";
import { sumSatang, type Satang } from "./money";
import type { AppState, Debt, DebtGroup, DebtPayment } from "./types";

export type SlotStatus = "paid" | "unpaid" | "settled";

export interface Slot {
  month: MonthKey;
  amountSatang: Satang;
  status: SlotStatus;
  paymentId?: string;
}

/** Payments grouped by debt id, so a loop over many debts reads each payment once instead of once per debt. */
export function paymentsByDebt(payments: DebtPayment[]): Map<string, DebtPayment[]> {
  const grouped = new Map<string, DebtPayment[]>();
  for (const p of payments) {
    const list = grouped.get(p.debtId);
    if (list) list.push(p);
    else grouped.set(p.debtId, [p]);
  }
  return grouped;
}

export function activePayments(payments: DebtPayment[], debtId?: string): DebtPayment[] {
  return payments.filter((p) => !p.voidedAt && (debtId === undefined || p.debtId === debtId));
}

/**
 * Builds the installment schedule of a debt from its definition plus payment records.
 * - installment payment  → that month's slot is "paid" (amount frozen at paid amount)
 * - payoff payment       → every still-unpaid slot becomes "settled"
 * - partial payments     → reduce still-unpaid slots starting from the LAST one
 */
export function debtSlots(debt: Debt, payments: DebtPayment[]): Slot[] {
  const ps = activePayments(payments, debt.id);
  const slots: Slot[] = Array.from({ length: debt.remainingInstallments }, (_, i) => ({
    month: addMonths(debt.firstDueMonth, i),
    amountSatang: debt.monthlyPaymentSatang,
    status: "unpaid" as SlotStatus,
  }));

  for (const p of ps.filter((x) => x.kind === "installment")) {
    const slot = slots.find((s) => s.month === p.month);
    if (slot && slot.status === "unpaid") {
      slot.status = "paid";
      slot.amountSatang = p.amountSatang;
      slot.paymentId = p.id;
    }
  }

  let partialLeft = sumSatang(ps.filter((x) => x.kind === "partial").map((x) => x.amountSatang));
  for (let i = slots.length - 1; i >= 0 && partialLeft > 0; i--) {
    const slot = slots[i];
    if (slot.status !== "unpaid") continue;
    const cut = Math.min(slot.amountSatang, partialLeft);
    slot.amountSatang -= cut;
    partialLeft -= cut;
    if (slot.amountSatang === 0) slot.status = "settled";
  }

  if (ps.some((x) => x.kind === "payoff")) {
    for (const slot of slots) if (slot.status === "unpaid") slot.status = "settled";
  }
  return slots;
}

export function debtBalance(debt: Debt, payments: DebtPayment[]): Satang {
  return sumSatang(
    debtSlots(debt, payments)
      .filter((s) => s.status === "unpaid")
      .map((s) => s.amountSatang),
  );
}

export function unpaidSlots(debt: Debt, payments: DebtPayment[]): Slot[] {
  return debtSlots(debt, payments).filter((s) => s.status === "unpaid");
}

export function totalDebtBalance(
  state: Pick<AppState, "debts" | "payments">,
  opts: { shortTermOnly?: boolean } = {},
): Satang {
  const grouped = paymentsByDebt(state.payments);
  return sumSatang(
    state.debts
      .filter((d) => !opts.shortTermOnly || d.shortTerm)
      .map((d) => debtBalance(d, grouped.get(d.id) ?? [])),
  );
}

/** Balance still owed after month `month` ends, assuming scheduled slots up to it are met. */
export function debtBalanceAfter(debt: Debt, payments: DebtPayment[], month: MonthKey): Satang {
  return sumSatang(
    debtSlots(debt, payments)
      .filter((s) => s.status === "unpaid" && s.month > month)
      .map((s) => s.amountSatang),
  );
}

/** Cash going out to a debt in a month: paid/unpaid scheduled slots plus payoffs made then. */
export function debtOutflow(debt: Debt, payments: DebtPayment[], month: MonthKey): Satang {
  const slot = debtSlots(debt, payments)
    .filter((s) => s.month === month && s.status !== "settled")
    .reduce((a, s) => a + s.amountSatang, 0);
  const payoff = activePayments(payments, debt.id)
    .filter((p) => p.kind === "payoff" && p.month === month)
    .reduce((a, p) => a + p.amountSatang, 0);
  const partial = activePayments(payments, debt.id)
    .filter((p) => p.kind === "partial" && p.month === month)
    .reduce((a, p) => a + p.amountSatang, 0);
  return slot + payoff + partial;
}

/** Cash actually paid (not just scheduled) to a debt in a month. */
export function debtPaidInMonth(debt: Debt, payments: DebtPayment[], month: MonthKey): Satang {
  return sumSatang(activePayments(payments, debt.id).filter((p) => p.month === month).map((p) => p.amountSatang));
}

export function totalDebtOutflow(
  state: Pick<AppState, "debts" | "payments">,
  month: MonthKey,
  /** `excludeOnBehalf` drops debts the user pays for someone else, leaving only their own burden (used for DTI). */
  opts: { group?: DebtGroup; excludeOnBehalf?: boolean } = {},
): Satang {
  const grouped = paymentsByDebt(state.payments);
  return sumSatang(
    state.debts
      .filter((d) => !opts.group || d.group === opts.group)
      .filter((d) => !opts.excludeOnBehalf || !d.paidOnBehalf)
      .map((d) => debtOutflow(d, grouped.get(d.id) ?? [], month)),
  );
}

export type DebtStatus = "paid_off" | "paid" | "due" | "overdue" | "upcoming";

export function debtStatus(debt: Debt, payments: DebtPayment[], currentMonth: MonthKey): DebtStatus {
  const slots = debtSlots(debt, payments);
  const unpaid = slots.filter((s) => s.status === "unpaid");
  if (unpaid.length === 0) return "paid_off";
  if (unpaid.some((s) => s.month < currentMonth)) return "overdue";
  const cur = slots.find((s) => s.month === currentMonth);
  if (cur?.status === "unpaid") return "due";
  if (cur?.status === "paid") return "paid";
  return "upcoming";
}

export interface DebtSummary {
  balance: Satang;
  paidInstallments: number;
  remainingInstallments: number;
  totalInstallments: number;
  progressPct: number;
  payoffMonth: MonthKey | null;
  nextUnpaidMonth: MonthKey | null;
}

export function summarizeDebt(debt: Debt, payments: DebtPayment[]): DebtSummary {
  const slots = debtSlots(debt, payments);
  const unpaid = slots.filter((s) => s.status === "unpaid");
  const total = debt.totalInstallments ?? debt.remainingInstallments;
  const paidBefore = total - debt.remainingInstallments;
  const paid = paidBefore + slots.filter((s) => s.status === "paid").length;
  const settled = slots.filter((s) => s.status === "settled").length;
  const done = paid + settled;
  return {
    balance: sumSatang(unpaid.map((s) => s.amountSatang)),
    paidInstallments: paid,
    remainingInstallments: unpaid.length,
    totalInstallments: total,
    progressPct: total === 0 ? 100 : Math.min(100, Math.round((done / total) * 100)),
    payoffMonth: unpaid.length ? unpaid[unpaid.length - 1].month : null,
    nextUnpaidMonth: unpaid.length ? unpaid[0].month : null,
  };
}
