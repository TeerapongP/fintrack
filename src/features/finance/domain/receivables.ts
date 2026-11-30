import { bangkokToday } from "./bangkok-time";
import { MAX_SATANG } from "./limits";
import { formatTHB, sumSatang, type Satang } from "./money";
import type { AppState, Receivable, ReceivableRepayment } from "./types";
import { newId } from "@/lib/uuid";

export function receivedAmount(receivable: Receivable, repayments: ReceivableRepayment[]): Satang {
  return sumSatang(
    repayments.filter((r) => r.receivableId === receivable.id && !r.voidedAt).map((r) => r.amountSatang),
  );
}

export function outstanding(receivable: Receivable, repayments: ReceivableRepayment[]): Satang {
  return Math.max(0, receivable.principalSatang - receivedAmount(receivable, repayments));
}

export function totalOutstanding(state: Pick<AppState, "receivables" | "receivableRepayments">): Satang {
  return sumSatang(state.receivables.map((r) => outstanding(r, state.receivableRepayments)));
}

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

export const normalizePersonName = (person: string): string => person.trim().replace(/\s+/g, " ");

export const nameKey = (person: string): string => normalizePersonName(person).toLowerCase();

const createdTime = (r: Receivable): number => {
  const time = Date.parse(r.createdAt);
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
};

function compareCreated(a: Receivable, b: Receivable): number {
  const x = createdTime(a);
  const y = createdTime(b);
  if (x !== y) return x < y ? -1 : 1;
  const ida = a.id.toLowerCase();
  const idb = b.id.toLowerCase();
  return ida < idb ? -1 : ida > idb ? 1 : 0;
}

export function lumpsNamed(state: Pick<AppState, "receivables">, person: string): { receivable: Receivable; n: number }[] {
  return state.receivables
    .filter((r) => nameKey(r.person) === nameKey(person))
    .sort((a, b) => compareCreated(a, b))
    .map((receivable, index) => ({ receivable, n: index + 1 }));
}

export function lumpNumber(state: Pick<AppState, "receivables">, receivable: Receivable): number | null {
  const lumps = lumpsNamed(state, receivable.person);
  return lumps.length > 1 ? (lumps.find((l) => l.receivable.id === receivable.id)?.n ?? null) : null;
}

export function raisePrincipal(
  state: AppState,
  receivableId: string,
  amountSatang: Satang,
): { ok: true; state: AppState; principalSatang: Satang } | { ok: false; error: string } {
  const rec = state.receivables.find((r) => r.id === receivableId);
  if (!rec) return { ok: false, error: "ไม่พบรายการ" };
  if (!Number.isInteger(amountSatang) || amountSatang <= 0) return { ok: false, error: "จำนวนเงินต้องมากกว่า 0" };
  const principalSatang = rec.principalSatang + amountSatang;
  if (!Number.isSafeInteger(principalSatang) || principalSatang > MAX_SATANG) return { ok: false, error: "ยอดให้ยืมรวมเกินที่ระบบรองรับ" };
  return {
    ok: true,
    principalSatang,
    state: { ...state, receivables: state.receivables.map((r) => (r.id === receivableId ? { ...r, principalSatang } : r)) },
  };
}

export type ReceivableEditField = "principal" | "lentOn" | "dueDate" | "description" | "general";

export interface ReceivablePatch {
  description?: string;
  principalSatang?: Satang;
  lentOn?: string;
  dueDate?: string | null;
}

export function updateReceivable(
  state: AppState,
  receivableId: string,
  patch: ReceivablePatch,
  today: string = bangkokToday(),
): { ok: true; state: AppState; receivable: Receivable } | { ok: false; error: string; field: ReceivableEditField } {
  const rec = state.receivables.find((r) => r.id === receivableId);
  if (!rec) return { ok: false, error: "ไม่พบรายการ", field: "general" };
  const next: Receivable = {
    ...rec,
    description: patch.description?.trim() ?? rec.description,
    principalSatang: patch.principalSatang ?? rec.principalSatang,
    lentOn: patch.lentOn ?? rec.lentOn,
    dueDate: patch.dueDate === undefined ? rec.dueDate : patch.dueDate,
  };
  if (!Number.isInteger(next.principalSatang) || next.principalSatang <= 0) return { ok: false, error: "จำนวนเงินต้องมากกว่า 0", field: "principal" };
  if (next.principalSatang > MAX_SATANG) return { ok: false, error: "ยอดให้ยืมเกินที่ระบบรองรับ", field: "principal" };
  const received = receivedAmount(rec, state.receivableRepayments);
  if (next.principalSatang < received) {
    return { ok: false, error: `ยอดที่ให้ยืมต้องไม่ต่ำกว่ายอดที่ได้รับคืนแล้ว ${formatTHB(received)}`, field: "principal" };
  }
  if (!isIsoDate(next.lentOn)) return { ok: false, error: "วันที่ให้ยืมไม่ถูกต้อง", field: "lentOn" };
  if (next.lentOn !== rec.lentOn && next.lentOn > today) return { ok: false, error: "วันที่ให้ยืมต้องไม่เป็นวันในอนาคต", field: "lentOn" };
  if (next.dueDate !== null) {
    if (!isIsoDate(next.dueDate)) return { ok: false, error: "วันที่กำหนดรับคืนไม่ถูกต้อง", field: "dueDate" };
    if (next.dueDate < next.lentOn) return { ok: false, error: "กำหนดคืนต้องไม่ก่อนวันที่ให้ยืม", field: "dueDate" };
  }
  return {
    ok: true,
    receivable: next,
    state: { ...state, receivables: state.receivables.map((r) => (r.id === receivableId ? next : r)) },
  };
}
