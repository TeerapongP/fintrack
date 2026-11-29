import { addMonths, monthLabel, type MonthKey } from "@/features/finance/domain/dates";
import { parseBahtInput, type Satang } from "@/features/finance/domain/money";

export type MonthSpec =
  | { kind: "offset"; back: 0 | 1 }
  | { kind: "ym"; month: MonthKey }
  | { kind: "bare"; monthNumber: number };

export interface RepaymentIntent {
  person: string;
  amountSatang: Satang;
  month?: MonthSpec;
  /** Set only when the message had no repayment verb. */
  implicit?: true;
}

const VERBS = new Set(["จ่ายหนี้", "จ่ายคืน", "จ่าย", "คืนเงิน", "คืน", "โอนคืน", "ใช้คืน"]);
const MONTH_NAMES = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
];
const MONTH_SHORT = ["มค", "กพ", "มีค", "เมย", "พค", "มิย", "กค", "สค", "กย", "ตค", "พย", "ธค"];
export const AMOUNT_TOKEN = /^฿?(\d[\d,]*(?:\.\d{1,2})?)(?:บาท|฿)?$/;
const YEAR_MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;

function monthNameToNumber(token: string): number | null {
  const full = MONTH_NAMES.indexOf(token);
  if (full >= 0) return full + 1;
  const short = MONTH_SHORT.indexOf(token.replace(/\./g, ""));
  return short >= 0 ? short + 1 : null;
}

/** Parses "<person> [verb] <amount> [month]" with the amount, verb and month token in any order. */
export function parseRepaymentTokens(text: string): RepaymentIntent | null {
  const tokens = text.split(" ").filter(Boolean);
  const person: string[] = [];
  const amounts: string[] = [];
  let month: MonthSpec | undefined;
  let hasVerb = false;
  let monthTokens = 0;
  const setMonth = (spec: MonthSpec) => {
    month = spec;
    monthTokens += 1;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const nextNumber = /^(?:[1-9]|1[0-2])$/.test(tokens[i + 1] ?? "") ? Number(tokens[i + 1]) : null;
    if (token === "บาท" || token === "฿") continue;
    if (VERBS.has(token)) hasVerb = true;
    else if (token === "เดือนนี้") setMonth({ kind: "offset", back: 0 });
    else if (token === "เดือนก่อน" || token === "เดือนที่แล้ว") setMonth({ kind: "offset", back: 1 });
    else if (token === "เดือน" && nextNumber !== null) {
      setMonth({ kind: "bare", monthNumber: nextNumber });
      i += 1;
    } else if (YEAR_MONTH.test(token)) setMonth({ kind: "ym", month: token });
    else if (monthNameToNumber(token) !== null) setMonth({ kind: "bare", monthNumber: monthNameToNumber(token)! });
    else if (AMOUNT_TOKEN.test(token)) amounts.push(token.match(AMOUNT_TOKEN)![1]);
    else person.push(token);
  }

  if (amounts.length !== 1 || monthTokens > 1 || person.length === 0) return null;
  const amountSatang = parseBahtInput(amounts[0]);
  if (amountSatang === null || amountSatang <= 0) return null;
  return {
    person: person.join(" "),
    amountSatang,
    ...(month ? { month } : {}),
    ...(hasVerb ? {} : { implicit: true as const }),
  };
}

/** `bare` is true only when a bare month name or number resolved to a month other than the current one. */
export type ResolvedMonth = { ok: true; month: MonthKey; bare: boolean } | { ok: false; error: string };

/** A bare month name or number means the most recent such month that is not in the future. */
export function resolveRepaymentMonth(spec: MonthSpec | undefined, currentMonth: MonthKey): ResolvedMonth {
  if (!spec || (spec.kind === "offset" && spec.back === 0)) return { ok: true, month: currentMonth, bare: false };
  if (spec.kind === "offset") return { ok: true, month: addMonths(currentMonth, -1), bare: false };
  if (spec.kind === "ym") {
    if (spec.month > currentMonth) return { ok: false, error: `เดือน ${monthLabel(spec.month)} ยังไม่ถึง บันทึกได้เฉพาะเดือนปัจจุบันหรือก่อนหน้า` };
    return { ok: true, month: spec.month, bare: false };
  }
  const year = Number(currentMonth.slice(0, 4));
  const currentNumber = Number(currentMonth.slice(5, 7));
  const resolvedYear = spec.monthNumber > currentNumber ? year - 1 : year;
  const month = `${resolvedYear}-${String(spec.monthNumber).padStart(2, "0")}`;
  return { ok: true, month, bare: month !== currentMonth };
}
