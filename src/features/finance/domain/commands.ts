import { DEBT_CATEGORY_ID } from "./categories";
import type { MonthKey } from "./dates";
import { debtBalance, debtSlots, unpaidSlots } from "./schedule";
import type { AppState, Debt, DebtPayment, Transaction } from "./types";
import { newId } from "@/lib/uuid";

export type CommandResult =
  | { ok: true; state: AppState; payment?: DebtPayment; transaction?: Transaction }
  | { ok: false; error: string };

const fail = (error: string): CommandResult => ({ ok: false, error });

function findDebt(state: AppState, debtId: string): Debt | undefined {
  return state.debts.find((d) => d.id === debtId);
}

function newPayment(p: Omit<DebtPayment, "id" | "voidedAt" | "discountSatang" | "note" | "source"> & Partial<DebtPayment>): DebtPayment {
  return { id: newId(), voidedAt: null, discountSatang: 0, note: "", source: "web", ...p };
}

/** Marks one installment as paid. Refuses to record the same installment twice. */
export function markInstallmentPaid(
  state: AppState,
  debtId: string,
  month: MonthKey,
  paidAt: string,
  source: DebtPayment["source"] = "web",
): CommandResult {
  const debt = findDebt(state, debtId);
  if (!debt) return fail("ไม่พบรายการหนี้");
  const slot = debtSlots(debt, state.payments).find((s) => s.month === month);
  if (!slot) return fail("เดือนนี้ไม่มีงวดที่ต้องชำระ");
  if (slot.status === "paid") return fail("งวดนี้ชำระแล้ว");
  if (slot.status === "settled") return fail("งวดนี้ถูกปิดหนี้ไปแล้ว");
  const payment = newPayment({ debtId, month, kind: "installment", amountSatang: slot.amountSatang, paidAt, source });
  return { ok: true, state: { ...state, payments: [...state.payments, payment] }, payment };
}

/** Pays off everything still owed on one debt (optionally with a user-confirmed discount). */
export function payOffDebt(
  state: AppState,
  debtId: string,
  month: MonthKey,
  paidAt: string,
  discountSatang = 0,
  source: DebtPayment["source"] = "web",
): CommandResult {
  const debt = findDebt(state, debtId);
  if (!debt) return fail("ไม่พบรายการหนี้");
  const balance = debtBalance(debt, state.payments);
  if (balance <= 0) return fail("รายการนี้ไม่มียอดคงเหลือ");
  if (discountSatang < 0 || discountSatang >= balance) return fail("ส่วนลดไม่ถูกต้อง");
  const payment = newPayment({
    debtId,
    month,
    kind: "payoff",
    amountSatang: balance - discountSatang,
    discountSatang,
    paidAt,
    source,
  });
  return { ok: true, state: { ...state, payments: [...state.payments, payment] }, payment };
}

export function partialPay(
  state: AppState,
  debtId: string,
  month: MonthKey,
  amountSatang: number,
  paidAt: string,
): CommandResult {
  const debt = findDebt(state, debtId);
  if (!debt) return fail("ไม่พบรายการหนี้");
  if (!debt.allowPartial) return fail("รายการนี้ไม่รองรับการชำระบางส่วน");
  if (!Number.isInteger(amountSatang) || amountSatang <= 0) return fail("จำนวนเงินไม่ถูกต้อง");
  const balance = debtBalance(debt, state.payments);
  if (amountSatang > balance) return fail("จำนวนเงินเกินยอดคงเหลือ");
  if (unpaidSlots(debt, state.payments).length === 0) return fail("รายการนี้ไม่มียอดคงเหลือ");
  const payment = newPayment({ debtId, month, kind: "partial", amountSatang, paidAt });
  return { ok: true, state: { ...state, payments: [...state.payments, payment] }, payment };
}

/** Voids a payment; history is kept (voidedAt) so the balance recalculates automatically. */
export function undoPayment(state: AppState, paymentId: string, at: string): CommandResult {
  const p = state.payments.find((x) => x.id === paymentId);
  if (!p) return fail("ไม่พบรายการชำระ");
  if (p.voidedAt) return fail("รายการนี้ถูกยกเลิกไปแล้ว");
  return {
    ok: true,
    state: { ...state, payments: state.payments.map((x) => (x.id === paymentId ? { ...x, voidedAt: at } : x)) },
    payment: { ...p, voidedAt: at },
  };
}

/** Undo the installment payment of a given month (used by the "Undo Payment" button). */
export function undoInstallment(state: AppState, debtId: string, month: MonthKey, at: string): CommandResult {
  const p = state.payments.find((x) => x.debtId === debtId && x.month === month && x.kind === "installment" && !x.voidedAt);
  if (!p) return fail("ไม่พบการชำระของเดือนนี้");
  return undoPayment(state, p.id, at);
}

export const TX_AMOUNT_ERROR = "จำนวนเงินต้องมากกว่า 0";

/** The form field a `validateTransaction` error belongs under. */
export const transactionErrorField = (error: string): "amount" | "categoryId" => (error === TX_AMOUNT_ERROR ? "amount" : "categoryId");

export function validateTransaction(tx: Pick<Transaction, "amountSatang" | "categoryId" | "type" | "source">): string | null {
  if (!Number.isInteger(tx.amountSatang) || tx.amountSatang <= 0) return TX_AMOUNT_ERROR;
  if (tx.categoryId === DEBT_CATEGORY_ID && tx.source !== "line") {
    return "การชำระหนี้ให้บันทึกในหน้า 'หนี้สิน' เพื่อไม่ให้นับซ้ำ";
  }
  return null;
}
