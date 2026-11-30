import { markInstallmentPaid, payOffDebt } from "@/features/finance/domain/commands";
import { formatTHB, parseBahtInput, type Satang } from "@/features/finance/domain/money";
import { dateInMonth, formatDate, monthLabel, monthOf } from "@/features/finance/domain/dates";
import { lumpsNamed, nameKey, outstanding, receiveRepayment } from "@/features/finance/domain/receivables";
import { addReceivableByLine, describeLump, invalidLumpReply, lumpChoices, parseAddReceivable, parseLumpToken, parseRemoveReceivable, removeReceivableByLine } from "@/features/line/receivable-manage";
import { parseRepaymentTokens, resolveRepaymentMonth, type MonthSpec, type RepaymentIntent } from "@/features/line/receivable-repayment";
import { findProviderDebts, payInstallmentCodes, payProviderTotal } from "@/features/line/provider-payment";
import { applyLogTransaction, findLogCategory, parseLogCommand } from "@/features/line/expense-log";
import type { AppState, Receivable } from "@/features/finance/domain/types";

export type LineCommand =
  | { kind: "receivable_repayment"; person: string; amountSatang: Satang; month?: MonthSpec; implicit?: true; lump?: number }
  | { kind: "pay_installment"; code: string }
  | { kind: "pay_installments"; codes: string[] }
  | { kind: "pay_provider_total"; provider: string; amountSatang: Satang; repaymentFallback?: RepaymentIntent }
  | { kind: "add_receivable"; person: string; amountSatang: Satang; lump?: number; forceNew?: true }
  | { kind: "remove_receivable"; person: string; confirmed: boolean; lump?: number; principalSatang?: Satang }
  | { kind: "log_transaction"; txType: "expense" | "income"; word: string; amountSatang: Satang; note: string; yesterday: boolean; paymentMethod?: string }
  | { kind: "invalid"; reply: string }
  | { kind: "pay_off"; code: string }
  | { kind: "unknown" };

const AMOUNT = "(\\d[\\d,]*(?:\\.\\d{1,2})?)";
const CODE = "[A-Za-z]+-[A-Za-z0-9]+";
const REPAY_VERBS = "(?:จ่ายหนี้|จ่ายคืน|จ่าย|คืนเงิน|คืน|โอนคืน|ใช้คืน)";

const UNKNOWN_HELP =
  "ไม่เข้าใจคำสั่ง ตัวอย่าง:\nบันทึกรายจ่าย: ใช้ อาหาร 65 / ใช้ กาแฟ 55 ร้านหน้าปากซอย / ใช้ เมื่อวาน น้ำมัน 500 / เซเว่น 109 (พิมพ์หมวดหรือร้านที่รู้จักกับยอดได้เลย)\nบันทึกรายรับ: รายรับ โบนัส 5000\nเปา จ่ายหนี้ 150\nรับคืนลูกหนี้: ชื่อ ยอด เดือน เช่น เปา 1000 เดือนก่อน / เปา จ่าย 1000 พ.ย. / เปา 1000 2026-10 / เปา 1000 เดือน 10\nจ่าย PN-001\nจ่าย PN-001 PN-002 PN-003\nจ่าย paynext 4543.62 (จ่ายหลายรายการรวมยอด)\nปิด PN-003\nเพิ่มลูกหนี้: ให้ยืม เปา 500 (หรือ ลูกหนี้ใหม่ เปา 500) ชื่อเดิมที่ยังค้างอยู่จะเพิ่มยอดในก้อนเดิม / ให้ยืม เปา 500 ใหม่ = แยกก้อนใหม่ / ให้ยืม เปา #2 500 = เพิ่มในก้อนที่ 2\nลบลูกหนี้: ลบลูกหนี้ เปา แล้วพิมพ์ ยืนยันลบลูกหนี้ เปา ตามที่บอกถ้ายังค้างอยู่\nคนเดียวมีหลายก้อน (ให้ยืมซ้ำได้): ระบุเลขก้อน เช่น ลบลูกหนี้ เปา #2 แล้วพิมพ์ ยืนยันลบลูกหนี้ เปา #2 <ยอดให้ยืม> ตามที่บอก / เปา #2 จ่ายหนี้ 150";

export function parseLineMessage(raw: string): LineCommand {
  const text = raw.trim().replace(/\s+/g, " ");
  // Receivable management keywords come first: "ให้ยืม 500" must not fall through to the implicit "<ชื่อ> <ยอด>" repayment.
  const managed = parseRemoveReceivable(text) ?? parseAddReceivable(text);
  if (managed) return managed;
  const logged = parseLogCommand(text);
  if (logged) return logged;
  const code = text.match(new RegExp(`^(จ่าย|ปิด)\\s+(${CODE})$`));
  if (code) return { kind: code[1] === "จ่าย" ? "pay_installment" : "pay_off", code: code[2].toUpperCase() };

  // "จ่าย PN-001 PN-002 PN-003"
  const codes = text.match(new RegExp(`^จ่าย(?:หนี้)?\\s+(${CODE}(?:\\s+${CODE})+)$`));
  if (codes) return { kind: "pay_installments", codes: codes[1].split(" ").map((c) => c.toUpperCase()) };

  // "จ่าย paynext 4543.62" / "จ่ายหนี้ SPayLater 1,200 บาท"
  const provider = text.match(new RegExp(`^จ่าย(?:หนี้)?\\s+(\\S+)\\s+${AMOUNT}\\s*(?:บาท|฿)?$`));
  if (provider) {
    if (new RegExp(`^${CODE}$`).test(provider[1])) {
      return { kind: "invalid", reply: `รหัสหนี้ ${provider[1].toUpperCase()} ระบุยอดเงินร่วมด้วยไม่ได้ พิมพ์ จ่าย ${provider[1].toUpperCase()} เพื่อจ่ายงวดเดือนนี้ หรือ จ่าย <ผู้ให้บริการ> <ยอดรวม> เพื่อจ่ายหลายรายการ` };
    }
    const amount = parseBahtInput(provider[2]);
    if (amount !== null && amount > 0) {
      // the first token may be a debtor's name instead of a provider; applyLineCommand decides with the state
      const repaymentFallback = parseRepaymentTokens(text) ?? undefined;
      return { kind: "pay_provider_total", provider: provider[1], amountSatang: amount, ...(repaymentFallback ? { repaymentFallback } : {}) };
    }
  }

  // "เปา 1000 เดือนก่อน" / "เปา จ่าย 1000 พ.ย." / "เปา จ่ายหนี้ 150"
  // "เปา #2 จ่ายหนี้ 150": `#n` picks one of several receivables of the same name
  const hashToken = text.split(" ").filter((t) => t.startsWith("#"));
  if (hashToken.length === 1) {
    const withoutSelector = parseRepaymentTokens(text.split(" ").filter((t) => t !== hashToken[0]).join(" "));
    if (withoutSelector) {
      const lump = parseLumpToken(hashToken[0]);
      if (lump === "invalid") return { kind: "invalid", reply: invalidLumpReply(hashToken[0]) };
      return { kind: "receivable_repayment", ...withoutSelector, lump };
    }
  }
  const intent = parseRepaymentTokens(text);
  if (intent) return { kind: "receivable_repayment", ...intent };

  // compact "เปาจ่าย150"
  const repay = text.match(new RegExp(`^(.+?)\\s*${REPAY_VERBS}\\s*${AMOUNT}\\s*(?:บาท|฿)?$`));
  if (repay) {
    const amount = parseBahtInput(repay[2]);
    const person = repay[1].trim();
    if (amount !== null && amount > 0 && person) return { kind: "receivable_repayment", person, amountSatang: amount };
  }
  return { kind: "unknown" };
}

export interface LineReply {
  ok: boolean;
  state: AppState;
  reply: string;
  createdId?: string;
  /** Every created row id, in creation order. `createdId` is the first one. */
  createdIds?: string[];
  createdTable?: "debt_payments" | "receivable_repayments" | "transactions";
}

function openReceivablesNamed(state: AppState, person: string) {
  const open = state.receivables.filter((r) => outstanding(r, state.receivableRepayments) > 0);
  const wanted = nameKey(person);
  const exact = open.filter((r) => nameKey(r.person) === wanted);
  return { open, matches: exact.length ? exact : open.filter((r) => nameKey(r.person).startsWith(wanted)) };
}

export function applyLineCommand(state: AppState, cmd: LineCommand, now: string): LineReply {
  const month = monthOf(now);
  const fail = (reply: string): LineReply => ({ ok: false, state, reply });

  switch (cmd.kind) {
    case "invalid":
      return fail(cmd.reply);
    case "log_transaction":
      return applyLogTransaction(state, cmd, now);
    case "add_receivable":
      return addReceivableByLine(state, cmd.person, cmd.amountSatang, now, { lump: cmd.lump, forceNew: cmd.forceNew });
    case "remove_receivable":
      return removeReceivableByLine(state, cmd.person, cmd.confirmed, cmd.lump, cmd.principalSatang);
    case "receivable_repayment": {
      const repay = (target: Receivable): LineReply => {
        // A person with several receivables is always named with the lump the money went to.
        const lumps = lumpsNamed(state, target.person);
        const label = lumps.length > 1 ? `${target.person} #${lumps.find((l) => l.receivable.id === target.id)!.n}` : target.person;
        const left = outstanding(target, state.receivableRepayments);
        if (cmd.amountSatang > left) return fail(`${label} ค้างอยู่ ${formatTHB(left)} ใส่เกินยอดค้าง`);
        const resolved = resolveRepaymentMonth(cmd.month, month);
        if (!resolved.ok) return fail(resolved.error);
        const receivedOn = resolved.month === month ? now.slice(0, 10) : dateInMonth(resolved.month, Number(now.slice(8, 10)));
        const r = receiveRepayment(state, target.id, cmd.amountSatang, receivedOn, "line", now.slice(0, 10));
        if (!r.ok) return fail(r.error);
        const remain = left - cmd.amountSatang;
        const monthNote = cmd.month
          ? ` (เดือน ${monthLabel(resolved.month)}${resolved.bare ? " ตีความเป็นเดือนล่าสุดที่ผ่านมา" : ""})`
          : "";
        return {
          ok: true,
          state: r.state,
          createdId: r.repayment.id,
          createdIds: [r.repayment.id],
          createdTable: "receivable_repayments",
          reply:
            `บันทึกแล้ว: ${label} จ่ายคืน ${formatTHB(cmd.amountSatang)}${monthNote} วันที่ ${formatDate(receivedOn)}\n` +
            (remain === 0 ? "ครบแล้ว ลบรายการออกได้ในเว็บ" : `คงค้าง ${formatTHB(remain)}`),
        };
      };
      if (cmd.lump !== undefined) {
        // `#n` selects among every receivable of this exact name (repaid ones included); it never falls back to a prefix match.
        const named = lumpsNamed(state, cmd.person);
        if (named.length === 0) {
          const open = state.receivables.filter((r) => outstanding(r, state.receivableRepayments) > 0);
          const list = open.map((r) => `- ${r.person} ค้าง ${formatTHB(outstanding(r, state.receivableRepayments))}`);
          return fail(`ไม่พบลูกหนี้ชื่อ "${cmd.person}"\n` + (list.length ? `ลูกหนี้ที่ค้างอยู่:\n${list.join("\n")}\nพิมพ์ชื่อให้ตรงอีกครั้ง` : "ตอนนี้ไม่มีลูกหนี้ค้างอยู่"));
        }
        const chosen = named.find((l) => l.n === cmd.lump);
        if (!chosen) return fail(`"${named[0].receivable.person}" มี ${named.length} ก้อน ไม่มีก้อนที่ ${cmd.lump}\n${lumpChoices(state, named)}`);
        if (outstanding(chosen.receivable, state.receivableRepayments) === 0) {
          return fail(`${describeLump(state, chosen.receivable, chosen.n)}\nก้อนนี้จ่ายครบแล้ว เลือกก้อนอื่น`);
        }
        return repay(chosen.receivable);
      }
      const { open, matches } = openReceivablesNamed(state, cmd.person);
      // "อาหาร 65" / "เซเว่น 109": a known category word with no open receivable of that name is an expense, not a repayment.
      if (cmd.implicit && !cmd.month && matches.length === 0 && !cmd.person.includes(" ") && findLogCategory(state, cmd.person, "expense")) {
        return applyLogTransaction(state, { kind: "log_transaction", txType: "expense", word: cmd.person, amountSatang: cmd.amountSatang, note: "", yesterday: false }, now);
      }
      if (matches.length === 0) {
        if (cmd.implicit) return fail(UNKNOWN_HELP);
        const list = open.map((r) => `- ${r.person} ค้าง ${formatTHB(outstanding(r, state.receivableRepayments))}`);
        return fail(
          `ไม่พบลูกหนี้ชื่อ "${cmd.person}"\n` + (list.length ? `ลูกหนี้ที่ค้างอยู่:\n${list.join("\n")}\nพิมพ์ชื่อใหม่อีกครั้ง` : "ตอนนี้ไม่มีลูกหนี้ค้างอยู่"),
        );
      }
      if (new Set(matches.map((m) => nameKey(m.person))).size > 1) {
        return fail(`ชื่อ "${cmd.person}" ตรงกับหลายคน (${matches.map((m) => m.person).join(", ")}) พิมพ์ชื่อให้ชัดขึ้น`);
      }
      if (matches.length > 1) {
        // Two unpaid lumps of one person: never guess which one the money belongs to.
        const lumps = lumpsNamed(state, matches[0].person).filter((l) => matches.some((m) => m.id === l.receivable.id));
        return fail(`"${matches[0].person}" ค้างหลายก้อน ยังไม่บันทึกให้ เลือกก้อน\n${lumpChoices(state, lumps)}\nพิมพ์เช่น: ${matches[0].person} #${lumps[0].n} จ่ายหนี้ ${formatTHB(cmd.amountSatang, { symbol: false }).replace(/\.00$/, "")}`);
      }
      return repay(matches[0]);
    }
    case "pay_installment":
    case "pay_off": {
      const debt = state.debts.find((d) => d.code === cmd.code);
      if (!debt) return fail(`ไม่พบรหัสหนี้ ${cmd.code}`);
      const r = cmd.kind === "pay_installment" ? markInstallmentPaid(state, debt.id, month, now, "line") : payOffDebt(state, debt.id, month, now, 0, "line");
      if (!r.ok) return fail(r.error);
      return { ok: true, state: r.state, createdId: r.payment!.id, createdIds: [r.payment!.id], createdTable: "debt_payments", reply: `บันทึกแล้ว: ${cmd.kind === "pay_off" ? "ปิดหนี้" : "จ่ายงวด"} ${debt.name} ${formatTHB(r.payment!.amountSatang)} วันที่ ${formatDate(now)}` };
    }
    case "pay_installments":
    case "pay_provider_total": {
      if (cmd.kind === "pay_provider_total" && cmd.repaymentFallback && findProviderDebts(state, cmd.provider).length === 0) {
        if (openReceivablesNamed(state, cmd.repaymentFallback.person).matches.length === 0) {
          return fail(`ไม่พบผู้ให้บริการ/กลุ่มหนี้หรือลูกหนี้ชื่อ "${cmd.provider}"`);
        }
        return applyLineCommand(state, { kind: "receivable_repayment", ...cmd.repaymentFallback }, now);
      }
      const r = cmd.kind === "pay_installments" ? payInstallmentCodes(state, cmd.codes, month, now) : payProviderTotal(state, cmd.provider, cmd.amountSatang, month, now);
      if (!r.ok) return fail(r.reply);
      const createdIds = r.payments.map((p) => p.id);
      return { ok: true, state: r.state, reply: r.reply, createdId: createdIds[0], createdIds, createdTable: "debt_payments" };
    }
    default:
      return fail(UNKNOWN_HELP);
  }
}
