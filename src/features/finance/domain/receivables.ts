import { bangkokToday } from "./bangkok-time";
import { sumSatang, type Satang } from "./money";
import type { AppState, Receivable, ReceivableRepayment } from "./types";
import { newId } from "@/lib/uuid";

export function receivedAmount(receivable: Receivable, repayments: ReceivableRepayment[]): Satang {
  return sumSatang(
    repayments.filter((r) => r.receivableId === receivable.id && !r.voidedAt).map((r) => r.amountSatang),
  );
}

/** Outstanding amount; never negative. */
export function outstanding(receivable: Receivable, repayments: ReceivableRepayment[]): Satang {
  return Math.max(0, receivable.principalSatang - receivedAmount(receivable, repayments));
}

export function totalOutstanding(state: Pick<AppState, "receivables" | "receivableRepayments">): Satang {
  return sumSatang(state.receivables.map((r) => outstanding(r, state.receivableRepayments)));
}

/** Adds a repayment after the same checks the database enforces. `today` is the Bangkok calendar date. */
export function receiveRepayment(
  state: AppState,
  receivableId: string,
  amountSatang: Satang,
  receivedOn: string,
  source: "web" | "line" = "web",
  today: string = bangkokToday(),
): { ok: true; state: AppState; repayment: ReceivableRepayment } | { ok: false; error: string } {
  const rec = state.receivables.find((r) => r.id === receivableId);
  if (!rec) return { ok: false, error: "ไม่พบรายการ" };
  if (!Number.isInteger(amountSatang) || amountSatang <= 0) return { ok: false, error: "จำนวนเงินไม่ถูกต้อง" };
  if (amountSatang > outstanding(rec, state.receivableRepayments)) return { ok: false, error: "จำนวนเงินเกินยอดค้างรับ" };
  if (!isIsoDate(receivedOn)) return { ok: false, error: "วันที่ได้รับไม่ถูกต้อง" };
  if (receivedOn > today) return { ok: false, error: "วันที่ได้รับต้องไม่เป็นวันในอนาคต" };
  const repayment: ReceivableRepayment = {
    id: newId(),
    receivableId,
    amountSatang,
    receivedOn,
    note: "",
    voidedAt: null,
    source,
  };
  return { ok: true, state: { ...state, receivableRepayments: [...state.receivableRepayments, repayment] }, repayment };
}

export function voidRepayment(state: AppState, repaymentId: string, at: string): AppState {
  return {
    ...state,
    receivableRepayments: state.receivableRepayments.map((r) => (r.id === repaymentId ? { ...r, voidedAt: at } : r)),
  };
}

export function isSettled(receivable: Receivable, repayments: ReceivableRepayment[]): boolean {
  return outstanding(receivable, repayments) === 0;
}

/** Removes a receivable once repaid (or when forced, e.g. entered by mistake). Repayments go with it. */
export function removeReceivable(
  state: AppState,
  receivableId: string,
  opts: { force?: boolean } = {},
): { ok: true; state: AppState } | { ok: false; error: string } {
  const rec = state.receivables.find((r) => r.id === receivableId);
  if (!rec) return { ok: false, error: "ไม่พบรายการ" };
  if (!opts.force && !isSettled(rec, state.receivableRepayments)) {
    return { ok: false, error: "ยังมียอดค้างรับ ต้องยืนยันก่อนลบ" };
  }
  return {
    ok: true,
    state: {
      ...state,
      receivables: state.receivables.filter((r) => r.id !== receivableId),
      receivableRepayments: state.receivableRepayments.filter((r) => r.receivableId !== receivableId),
    },
  };
}

const isIsoDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** Adds a receivable after the same checks the database enforces. `today` is the Bangkok calendar date. */
export function addReceivable(
  state: AppState,
  receivable: Receivable,
  today: string = bangkokToday(),
): { ok: true; state: AppState } | { ok: false; error: string } {
  if (!receivable.person.trim()) return { ok: false, error: "ต้องระบุชื่อผู้ยืม" };
  if (!Number.isInteger(receivable.principalSatang) || receivable.principalSatang <= 0) {
    return { ok: false, error: "จำนวนเงินต้องมากกว่า 0" };
  }
  if (!isIsoDate(receivable.lentOn)) return { ok: false, error: "วันที่ให้ยืมไม่ถูกต้อง" };
  if (receivable.lentOn > today) return { ok: false, error: "วันที่ให้ยืมต้องไม่เป็นวันในอนาคต" };
  if (receivable.dueDate !== null && !isIsoDate(receivable.dueDate)) {
    return { ok: false, error: "วันที่กำหนดรับคืนไม่ถูกต้อง" };
  }
  if (state.receivables.some((r) => r.id === receivable.id)) return { ok: false, error: "รายการนี้ถูกบันทึกแล้ว" };
  return { ok: true, state: { ...state, receivables: [...state.receivables, receivable] } };
}
