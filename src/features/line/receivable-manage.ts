import { formatDate } from "@/features/finance/domain/dates";
import { formatTHB, parseBahtInput, satangToBahtString, type Satang } from "@/features/finance/domain/money";
import { addReceivable, lumpsNamed, outstanding, raisePrincipal, receivedAmount, removeReceivable } from "@/features/finance/domain/receivables";
import type { AppState, Receivable } from "@/features/finance/domain/types";
import { AMOUNT_TOKEN } from "@/features/line/receivable-repayment";
import { newId } from "@/lib/uuid";

export type ReceivableManageIntent =
  | { kind: "add_receivable"; person: string; amountSatang: Satang; lump?: number; forceNew?: true }
  | { kind: "remove_receivable"; person: string; confirmed: boolean; lump?: number; principalSatang?: Satang }
  | { kind: "invalid"; reply: string };

export interface ReceivableManageResult {
  ok: boolean;
  state: AppState;
  reply: string;
}

const ADD_USAGE = "พิมพ์: ให้ยืม <ชื่อ> <ยอด> เช่น ให้ยืม เปา 500 (เพิ่มก้อนใหม่แยก: ให้ยืม เปา 500 ใหม่)";
const REMOVE_USAGE = "พิมพ์: ลบลูกหนี้ <ชื่อ> เช่น ลบลูกหนี้ เปา (ถ้ามีหลายก้อนให้ระบุเลขก้อน เช่น ลบลูกหนี้ เปา #2)";
const MAX_NAME_LENGTH = 100;
const LIST_LIMIT = 10;
const NUMBER_ONLY = /^฿?\d[\d,]*(?:\.\d+)?$/;
const NUMERIC_LOOKING = /^[-+฿]?\d/;
const LUMP_TOKEN = /^#([1-9]\d{0,5})$/;

/** `#2` -> 2. A token starting with `#` that is anything else (`#0`, `#x`, `#`) is "invalid". */
export function parseLumpToken(token: string): number | "invalid" {
  const match = token.match(LUMP_TOKEN);
  return match ? Number(match[1]) : "invalid";
}

export const invalidLumpReply = (token: string): string =>
  `ลำดับก้อน "${token}" ไม่ถูกต้อง พิมพ์ # ตามด้วยเลขตั้งแต่ 1 เช่น #2`;

/** "#2 ให้ยืม ฿6,500.00 ได้คืนแล้ว ฿500.00 ค้าง ฿6,000.00 (ยืมเมื่อ 24/11/2026)" */
export function describeLump(state: AppState, r: Receivable, n: number | null): string {
  const received = receivedAmount(r, state.receivableRepayments);
  return (
    `${n === null ? r.person : `${r.person} #${n}`} ให้ยืม ${formatTHB(r.principalSatang)} ได้คืนแล้ว ${formatTHB(received)} ` +
    `ค้าง ${formatTHB(outstanding(r, state.receivableRepayments))} (ยืมเมื่อ ${formatDate(r.lentOn)})${r.description ? ` · ${r.description}` : ""}`
  );
}

export function lumpChoices(state: AppState, lumps: { receivable: Receivable; n: number }[]): string {
  return lumps.map((l) => `- ${describeLump(state, l.receivable, l.n)}`).join("\n");
}

/**
 * "ให้ยืม เปา 500" / "ลูกหนี้ใหม่ เปา 1,500.50 บาท". The amount is the last token (or the one before a closing "ใหม่"), so a name
 * may hold spaces. "ให้ยืม เปา #2 500" picks a lump, "ให้ยืม เปา 500 ใหม่" forces a separate new lump. `text` is already trimmed and single-spaced.
 */
export function parseAddReceivable(text: string): ReceivableManageIntent | null {
  const match = text.match(/^(?:ให้ยืม|ลูกหนี้ใหม่)(?:\s+(.*))?$/);
  if (!match) return null;
  const tokens = (match[1] ?? "").split(" ").filter(Boolean);
  const isCurrencyWord = (t: string | undefined) => t === "บาท" || t === "฿";
  // "ใหม่" counts only as the very last token and only right after a valid amount, so a person named ใหม่ is never affected.
  let forceNew = false;
  if (tokens.length >= 2 && tokens[tokens.length - 1] === "ใหม่") {
    const before = isCurrencyWord(tokens[tokens.length - 2]) ? tokens[tokens.length - 3] : tokens[tokens.length - 2];
    if (before !== undefined && AMOUNT_TOKEN.test(before)) {
      forceNew = true;
      tokens.pop();
    }
  }
  if (tokens.length > 1 && isCurrencyWord(tokens[tokens.length - 1])) tokens.pop();
  if (tokens.length === 0) return { kind: "invalid", reply: `ต้องระบุชื่อและยอด ${ADD_USAGE}` };
  const last = tokens[tokens.length - 1];
  const amountToken = last.match(AMOUNT_TOKEN);
  if (!amountToken && !NUMERIC_LOOKING.test(last)) return { kind: "invalid", reply: `ต้องระบุยอดเงินท้ายข้อความ ${ADD_USAGE}` };
  const amountSatang = amountToken ? parseBahtInput(amountToken[1]) : null;
  if (amountSatang === null || amountSatang <= 0) return { kind: "invalid", reply: `ยอดเงินไม่ถูกต้อง ต้องมากกว่า 0 และไม่เกินที่ระบบรองรับ ${ADD_USAGE}` };
  const nameTokens = tokens.slice(0, -1);
  // "#n" right before the amount selects a lump to add to; any other word starting with "#" is not allowed in a name.
  let lump: number | undefined;
  const selector = nameTokens[nameTokens.length - 1];
  if (selector !== undefined && selector.startsWith("#")) {
    const parsed = parseLumpToken(selector);
    if (parsed === "invalid") return { kind: "invalid", reply: invalidLumpReply(selector) };
    if (forceNew) return { kind: "invalid", reply: `ใช้ #${parsed} ร่วมกับ "ใหม่" ไม่ได้ เลือกอย่างใดอย่างหนึ่ง ${ADD_USAGE}` };
    lump = parsed;
    nameTokens.pop();
  }
  const person = nameTokens.join(" ");
  if (!person) return { kind: "invalid", reply: `ต้องระบุชื่อลูกหนี้ ${ADD_USAGE}` };
  if (person.length > MAX_NAME_LENGTH) return { kind: "invalid", reply: `ชื่อยาวเกิน ${MAX_NAME_LENGTH} ตัวอักษร ${ADD_USAGE}` };
  if (nameTokens.some((token) => token.startsWith("#"))) return { kind: "invalid", reply: `ชื่อห้ามมีคำที่ขึ้นต้นด้วย # (ใช้ #เลข ก่อนยอดเท่านั้น) ${ADD_USAGE}` };
  // "เปา 2 500" is ambiguous: an amount typed with a space, or a name ending in a number. Ask rather than guess.
  const beforeAmount = nameTokens[nameTokens.length - 1];
  if (NUMBER_ONLY.test(beforeAmount)) {
    return { kind: "invalid", reply: `ไม่แน่ใจว่า "${beforeAmount}" เป็นส่วนของชื่อหรือยอดเงิน พิมพ์ยอดโดยไม่เว้นวรรค และอย่าใช้ตัวเลขล้วนท้ายชื่อ ${ADD_USAGE}` };
  }
  return { kind: "add_receivable", person, amountSatang, ...(lump !== undefined ? { lump } : {}), ...(forceNew ? { forceNew: true as const } : {}) };
}

/** "ลบลูกหนี้ เปา [#2]" / "ปิดลูกหนี้ เปา" asks; "ยืนยันลบลูกหนี้ เปา [#2]" deletes. `ปิด PN-003` (a debt code) never reaches this parser's pattern. */
export function parseRemoveReceivable(text: string): ReceivableManageIntent | null {
  const match = text.match(/^(ยืนยัน)?(?:ลบ|ปิด)ลูกหนี้(?:\s+(.*))?$/);
  if (!match) return null;
  const tokens = (match[2] ?? "").split(" ").filter(Boolean);
  let lump: number | undefined;
  let principalSatang: Satang | undefined;
  // "ยืนยันลบลูกหนี้ เปา #2 6500": the principal binds the confirmation to that lump.
  const beforeLast = tokens[tokens.length - 2];
  const lastToken = tokens[tokens.length - 1];
  if (beforeLast !== undefined && beforeLast.startsWith("#") && lastToken !== undefined && AMOUNT_TOKEN.test(lastToken)) {
    const parsedPrincipal = parseBahtInput(lastToken.match(AMOUNT_TOKEN)![1]);
    if (parsedPrincipal === null || parsedPrincipal <= 0) return { kind: "invalid", reply: `ยอดเงินไม่ถูกต้อง ${REMOVE_USAGE}` };
    principalSatang = parsedPrincipal;
    tokens.pop();
  }
  const last = tokens[tokens.length - 1];
  if (last !== undefined && last.startsWith("#")) {
    const parsed = parseLumpToken(last);
    if (parsed === "invalid") return { kind: "invalid", reply: invalidLumpReply(last) };
    lump = parsed;
    tokens.pop();
  }
  const person = tokens.join(" ");
  if (!person) return { kind: "invalid", reply: `ต้องระบุชื่อลูกหนี้ ${REMOVE_USAGE}` };
  return { kind: "remove_receivable", person, confirmed: match[1] !== undefined, ...(lump !== undefined ? { lump } : {}), ...(principalSatang !== undefined ? { principalSatang } : {}) };
}

export interface AddOptions {
  /** `#n`: add the amount to this lump of the name. */
  lump?: number;
  /** "ใหม่": always create a separate receivable. */
  forceNew?: boolean;
}

function createLump(state: AppState, person: string, amountSatang: Satang, now: string): ReceivableManageResult {
  const today = now.slice(0, 10);
  const id = newId();
  const added = addReceivable(
    state,
    { id, person, description: "", principalSatang: amountSatang, lentOn: today, dueDate: null, createdAt: new Date().toISOString() },
    today,
  );
  if (!added.ok) return { ok: false, state, reply: added.error };
  const lumps = lumpsNamed(added.state, person);
  const mine = lumps.find((l) => l.receivable.id === id)!;
  const several = lumps.length > 1;
  return {
    ok: true,
    state: added.state,
    reply:
      `เพิ่มลูกหนี้แล้ว: ${person} ยืม ${formatTHB(amountSatang)} วันที่ ${formatDate(today)}` +
      (several ? `\nเป็นก้อนที่ ${mine.n} ของ ${person} (มี ${lumps.length} ก้อน)` : "") +
      `\nเมื่อได้รับเงินคืนให้พิมพ์ เช่น: ${person}${several ? ` #${mine.n}` : ""} จ่ายหนี้ 100`,
  };
}

/**
 * Known limit: raising a principal is a read-modify-write of the whole state (`loadState`, apply, `saveState`) with no
 * lock across requests. Two different LINE messages of one user processed at the same moment can both read the old
 * principal, and the later save overwrites the earlier one. Redelivery of the SAME message is safe (claim table); the
 * reply always shows the running total ("ยอดรวมให้ยืม") so the user can spot a lost add. An atomic fix needs a database RPC.
 */
function addToLump(state: AppState, lump: { receivable: Receivable; n: number }, many: boolean, amountSatang: Satang): ReceivableManageResult {
  const raised = raisePrincipal(state, lump.receivable.id, amountSatang);
  if (!raised.ok) return { ok: false, state, reply: `${raised.error} ยังไม่ได้เพิ่มยอด` };
  const target = raised.state.receivables.find((r) => r.id === lump.receivable.id)!;
  return {
    ok: true,
    state: raised.state,
    reply:
      `เพิ่มยอดให้ยืม ${formatTHB(amountSatang)} ในก้อนเดิม: ${describeLump(raised.state, target, many ? lump.n : null)}\n` +
      `ยอดรวมให้ยืม ${formatTHB(raised.principalSatang)} (เดิม ${formatTHB(lump.receivable.principalSatang)} + ${formatTHB(amountSatang)})\n` +
      `ถ้าต้องการแยกเป็นก้อนใหม่ พิมพ์: ให้ยืม ${target.person} ${formatTHB(amountSatang, { symbol: false }).replace(/\.00$/, "")} ใหม่`,
  };
}

/**
 * Lending to a name that already has exactly one unpaid receivable adds to it; with none unpaid a new one is created;
 * with several unpaid ones nothing is guessed. `#n` picks a lump, `forceNew` ("ใหม่") always creates a separate one.
 */
export function addReceivableByLine(state: AppState, person: string, amountSatang: Satang, now: string, opts: AddOptions = {}): ReceivableManageResult {
  const fail = (reply: string): ReceivableManageResult => ({ ok: false, state, reply });
  const lumps = lumpsNamed(state, person);
  const many = lumps.length > 1;
  if (opts.lump !== undefined) {
    if (lumps.length === 0) return fail(`ไม่พบลูกหนี้ชื่อ "${person}" จึงไม่มีก้อนที่ ${opts.lump} พิมพ์ ให้ยืม ${person} <ยอด> เพื่อสร้างใหม่`);
    const chosen = lumps.find((l) => l.n === opts.lump);
    if (!chosen) return fail(`"${lumps[0].receivable.person}" มี ${lumps.length} ก้อน ไม่มีก้อนที่ ${opts.lump}\n${lumpChoices(state, lumps)}`);
    if (outstanding(chosen.receivable, state.receivableRepayments) === 0) {
      return fail(`${describeLump(state, chosen.receivable, chosen.n)}\nก้อนนี้จ่ายครบแล้ว ไม่เพิ่มยอดให้ ถ้าให้ยืมใหม่ พิมพ์: ให้ยืม ${chosen.receivable.person} <ยอด> ใหม่`);
    }
    return addToLump(state, chosen, many, amountSatang);
  }
  if (opts.forceNew) return createLump(state, person, amountSatang, now);
  const active = lumps.filter((l) => outstanding(l.receivable, state.receivableRepayments) > 0);
  if (active.length === 0) return createLump(state, person, amountSatang, now);
  if (active.length === 1) return addToLump(state, active[0], many, amountSatang);
  const name = active[0].receivable.person;
  return fail(
    `"${name}" ค้างอยู่ ${active.length} ก้อน ยังไม่เพิ่มให้ เลือกก้อน\n${lumpChoices(state, active)}\n` +
      `เพิ่มยอดในก้อน: ให้ยืม ${name} #${active[0].n} <ยอด>\nหรือสร้างก้อนใหม่: ให้ยืม ${name} <ยอด> ใหม่`,
  );
}

const plainBaht = (s: Satang): string => satangToBahtString(s).replace(/\.00$/, "");

/**
 * Only an exact name (case-insensitive) is deleted, never a prefix. With several receivables of the name a `#n` is
 * required and the confirmation must also carry that lump's principal, even for a repaid lump, so a number that moved
 * after a renumbering cannot delete the wrong one. A single receivable that is fully repaid goes at once.
 */
export function removeReceivableByLine(
  state: AppState, person: string, confirmed: boolean, lump?: number, principalSatang?: Satang,
): ReceivableManageResult {
  const fail = (reply: string): ReceivableManageResult => ({ ok: false, state, reply });
  const lumps = lumpsNamed(state, person);
  if (lumps.length === 0) {
    const rows = state.receivables.map((r) => `- ${r.person} ค้าง ${formatTHB(outstanding(r, state.receivableRepayments))}`);
    const list = rows.length > LIST_LIMIT ? [...rows.slice(0, LIST_LIMIT), `และอีก ${rows.length - LIST_LIMIT} รายการ`] : rows;
    return fail(`ไม่พบลูกหนี้ชื่อ "${person}"\n` + (list.length ? `ลูกหนี้ทั้งหมด:\n${list.join("\n")}\nพิมพ์ชื่อให้ตรงอีกครั้ง` : "ตอนนี้ไม่มีลูกหนี้"));
  }
  const name = lumps[0].receivable.person;
  const many = lumps.length > 1;
  const chosen = !many && lump === undefined ? lumps[0] : lumps.find((l) => l.n === lump);
  if (lump !== undefined && !chosen) {
    return fail(`"${name}" มี ${lumps.length} ก้อน ไม่มีก้อนที่ ${lump}\n${lumpChoices(state, lumps)}\nพิมพ์เช่น: ลบลูกหนี้ ${name} #1`);
  }
  if (!chosen) {
    return fail(`"${name}" มี ${lumps.length} ก้อน ยังไม่ลบให้ เลือกก้อนที่จะลบ\n${lumpChoices(state, lumps)}\nพิมพ์เช่น: ลบลูกหนี้ ${name} #${lumps[0].n}`);
  }
  const target = chosen.receivable;
  const label = many ? chosen.n : null;
  const left = outstanding(target, state.receivableRepayments);
  const principalMismatch = principalSatang !== undefined && principalSatang !== target.principalSatang;
  if (confirmed && (principalMismatch || (many && principalSatang === undefined))) {
    return fail(
      `ยืนยันไม่ตรงกับก้อนที่ ${chosen.n} ของ ${name} (ให้ยืม ${formatTHB(target.principalSatang)}) ยังไม่ลบ ` +
        `เลขก้อนอาจเปลี่ยนไป ตรวจรายการแล้วสั่งใหม่\n${lumpChoices(state, lumps)}\nพิมพ์เช่น: ลบลูกหนี้ ${name} #${chosen.n}`,
    );
  }
  const needsConfirm = left > 0 || many;
  if (needsConfirm && !confirmed) {
    return fail(
      `${describeLump(state, target, label)}\n` +
        (left > 0 ? "การลบเป็นการถาวร ประวัติการรับคืนของก้อนนี้จะถูกลบด้วย กู้คืนไม่ได้\n" : "ก้อนนี้จ่ายครบแล้ว การลบเป็นการถาวรและลบประวัติการรับคืนด้วย\n") +
        `ถ้าแน่ใจ พิมพ์: ยืนยันลบลูกหนี้ ${name}${many ? ` #${chosen.n} ${plainBaht(target.principalSatang)}` : ""}`,
    );
  }
  const repaymentCount = state.receivableRepayments.filter((x) => x.receivableId === target.id && !x.voidedAt).length;
  const removed = removeReceivable(state, target.id, { force: true });
  if (!removed.ok) return fail(removed.error);
  return {
    ok: true,
    state: removed.state,
    reply:
      `ลบลูกหนี้แล้ว: ${describeLump(state, target, label)}\n` +
      `ลบประวัติการรับคืน ${repaymentCount} รายการ (ไม่นับที่ยกเลิกแล้ว) ด้วย` +
      (left > 0 ? `\nยอดค้าง ${formatTHB(left)} ถูกตัดออก` : "") +
      (many ? `\nก้อนที่เหลือของ ${name} ถูกเรียงเลขใหม่ ตรวจเลขก่อนสั่งลบอีกครั้ง` : ""),
  };
}
