import { markInstallmentPaid } from "@/features/finance/domain/commands";
import { formatTHB, sumSatang, type Satang } from "@/features/finance/domain/money";
import { monthLabel, type MonthKey } from "@/features/finance/domain/dates";
import { providerOf } from "@/features/finance/domain/debt-provider";
import { debtBalance, debtSlots } from "@/features/finance/domain/schedule";
import type { AppState, Debt, DebtPayment } from "@/features/finance/domain/types";

export type MultiPaymentResult =
  | { ok: true; state: AppState; payments: DebtPayment[]; reply: string }
  | { ok: false; state: AppState; reply: string };

interface DueItem {
  debt: Debt;
  amountSatang: Satang;
}

const MAX_ITEMS = 16;
const CODE_HINT = "ระบุเป็นรหัสแทน เช่น จ่าย PN-001 PN-002";

function dueItems(state: AppState, debts: Debt[], month: MonthKey): DueItem[] {
  return debts.flatMap((debt) =>
    debtSlots(debt, state.payments)
      .filter((s) => s.month === month && s.status === "unpaid" && s.amountSatang > 0)
      .map((s) => ({ debt, amountSatang: s.amountSatang })),
  );
}

function listItems(items: DueItem[]): string {
  return items.map((i) => `${i.debt.code} ${formatTHB(i.amountSatang)}`).join("\n");
}

function subsetsSummingTo(items: DueItem[], target: Satang): DueItem[][] {
  const found: DueItem[][] = [];
  for (let mask = 1; mask < 1 << items.length; mask++) {
    const picked = items.filter((_, i) => mask & (1 << i));
    if (sumSatang(picked.map((p) => p.amountSatang)) === target) found.push(picked);
  }
  return found;
}

function payAll(state: AppState, items: DueItem[], month: MonthKey, now: string): { state: AppState; payments: DebtPayment[] } | { error: string } {
  let next = state;
  const payments: DebtPayment[] = [];
  for (const item of items) {
    const r = markInstallmentPaid(next, item.debt.id, month, now, "line");
    if (!r.ok || !r.payment) return { error: `${item.debt.code}: ${r.ok ? "บันทึกไม่สำเร็จ" : r.error}` };
    next = r.state;
    payments.push(r.payment);
  }
  return { state: next, payments };
}

function successReply(after: AppState, items: DueItem[], payments: DebtPayment[], label: string, scope: Debt[]): string {
  const total = sumSatang(payments.map((p) => p.amountSatang));
  const remaining = sumSatang(scope.map((d) => debtBalance(d, after.payments)));
  const lines = items.map((item, i) => `- ${item.debt.code} ${formatTHB(payments[i].amountSatang)}`);
  return `บันทึกแล้ว: จ่าย ${label} ${items.length} รายการ\n${lines.join("\n")}\nรวม ${formatTHB(total)}\n${label} คงเหลือ ${formatTHB(remaining)}`;
}

/** Debts whose provider, group or resolved provider (blank provider: type or code prefix) equals `provider`, case-insensitively. */
export function findProviderDebts(state: AppState, provider: string): Debt[] {
  const key = provider.toLowerCase();
  return state.debts.filter((d) => d.provider.toLowerCase() === key || d.group.toLowerCase() === key || providerOf(d)?.toLowerCase() === key);
}

/** Pays several debts of one provider whose due amounts this month add up to exactly `totalSatang`. */
export function payProviderTotal(state: AppState, provider: string, totalSatang: Satang, month: MonthKey, now: string): MultiPaymentResult {
  const fail = (reply: string): MultiPaymentResult => ({ ok: false, state, reply });
  const debts = findProviderDebts(state, provider);
  if (debts.length === 0) return fail(`ไม่พบผู้ให้บริการ/กลุ่มหนี้ "${provider}"`);
  const label = providerOf(debts[0]) ?? debts[0].provider;

  const items = dueItems(state, debts, month);
  if (items.length === 0) return fail(`${label} ไม่มีงวดที่ค้างชำระในเดือน ${monthLabel(month)}`);
  if (items.length > MAX_ITEMS) return fail(`${label} มีงวดเดือนนี้มากเกินไปที่จะจับคู่ยอด (${items.length} รายการ) ${CODE_HINT}`);

  const matches = subsetsSummingTo(items, totalSatang);
  if (matches.length !== 1) {
    const problem =
      matches.length === 0
        ? `ไม่มีรายการ ${label} ชุดใดรวมได้ ${formatTHB(totalSatang)} พอดี`
        : `ยอด ${formatTHB(totalSatang)} จับคู่ได้หลายชุด จึงไม่รู้ว่าหมายถึงรายการไหน`;
    return fail(`${problem}\nไม่ได้บันทึกอะไร ${CODE_HINT}\nงวดที่ค้างเดือน ${monthLabel(month)}:\n${listItems(items)}`);
  }

  const paid = payAll(state, matches[0], month, now);
  if ("error" in paid) return fail(`บันทึกไม่สำเร็จ ไม่ได้เปลี่ยนแปลงข้อมูล (${paid.error})`);
  return { ok: true, state: paid.state, payments: paid.payments, reply: successReply(paid.state, matches[0], paid.payments, label, debts) };
}

/** Pays this month's installment of each listed debt code; all or nothing. */
export function payInstallmentCodes(state: AppState, codes: string[], month: MonthKey, now: string): MultiPaymentResult {
  const fail = (reply: string): MultiPaymentResult => ({ ok: false, state, reply });
  const uniqueCodes = [...new Set(codes)];
  const debts: Debt[] = [];
  for (const code of uniqueCodes) {
    const debt = state.debts.find((d) => d.code === code);
    if (!debt) return fail(`ไม่พบรหัสหนี้ ${code} ไม่ได้บันทึกอะไร`);
    debts.push(debt);
  }
  const items: DueItem[] = debts.map((debt) => ({ debt, amountSatang: 0 }));
  const paid = payAll(state, items, month, now);
  if ("error" in paid) return fail(`บันทึกไม่สำเร็จ ไม่ได้เปลี่ยนแปลงข้อมูล (${paid.error})`);
  const label = debts.every((d) => d.provider === debts[0].provider) ? debts[0].provider : "หนี้";
  const scope = label === "หนี้" ? debts : state.debts.filter((d) => d.provider === debts[0].provider);
  return { ok: true, state: paid.state, payments: paid.payments, reply: successReply(paid.state, items, paid.payments, label, scope) };
}
