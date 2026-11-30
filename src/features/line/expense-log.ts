import { allCategories, DEBT_CATEGORY_ID, NON_SPEND_CATEGORY_IDS, LINE_DEFAULT_PAYMENT_METHOD } from "@/features/finance/domain/categories";
import { monthSummary, transactionsInMonth } from "@/features/finance/domain/cashflow";
import { formatDate, monthLabel, monthOf } from "@/features/finance/domain/dates";
import { formatTHB, parseBahtInput, sumSatang } from "@/features/finance/domain/money";
import type { AppState, Category, Transaction, TxType } from "@/features/finance/domain/types";
import { AMOUNT_TOKEN } from "@/features/line/receivable-repayment";
import { newId } from "@/lib/uuid";
import type { LineCommand, LineReply } from "@/features/line/commands";

export type LogTransactionCommand = Extract<LineCommand, { kind: "log_transaction" }>;

export const MAX_NOTE_LENGTH = 100;
const YESTERDAY = "เมื่อวาน";
const COMMANDS: Record<string, TxType> = { ใช้: "expense", รายจ่าย: "expense", รายรับ: "income" };

const USAGE = "พิมพ์: ใช้ <หมวด> <ยอด> [โน้ต] เช่น ใช้ อาหาร 65 / รายรับ <หมวด> <ยอด> เช่น รายรับ โบนัส 5000 (ใส่ เมื่อวาน หลังคำสั่งเพื่อลงวันที่เมื่อวาน)";

/** Meals and shops that mean food. Add a word here to teach the bot one more. */
const FOOD_WORDS = [
  "อาหาร", "ร้านอาหาร", "ข้าว", "ซื้อข้าว", "กินข้าว", "ข้าวมันไก่", "ก๋วยเตี๋ยว", "ส้มตำ", "หมูกระทะ", "กาแฟ", "ชานม", "ขนม",
  "เซเว่น", "เซเว่นอีเลฟเว่น", "7-11", "7eleven", "แมค", "kfc", "cp food world", "food world", "s&p", "santa fe", "สเต็ก",
];

/** A first or last word that picks the payment method; everything else is paid with the TrueWallet default. */
const PAYMENT_WORDS: Record<string, string> = {
  โอน: "โอนเงิน", พร้อมเพย์: "PromptPay", promptpay: "PromptPay", เงินสด: "เงินสด", เครดิต: "บัตรเครดิต", บัตร: "บัตรเครดิต",
  spaylater: "SPayLater", ทรู: "TrueWallet", truewallet: "TrueWallet",
};

/** Short everyday words that point at a default category id; a category's own name always wins over these. */
const ALIASES: Record<string, string> = {
  ...Object.fromEntries(FOOD_WORDS.map((word) => [word, "food"])),
  น้ำมัน: "fuel", เติมน้ำมัน: "fuel",
  เดินทาง: "transport", แท็กซี่: "transport", รถไฟฟ้า: "transport", วิน: "transport", ค่ารถ: "transport",
  เช่า: "rent", ค่าน้ำ: "utilities", ค่าไฟ: "utilities", เน็ต: "internet", อินเทอร์เน็ต: "internet", ทรู: "internet", true: "internet",
  ช้อปปิ้ง: "shopping", เกม: "gaming", บันเทิง: "entertainment", หนัง: "entertainment", เที่ยว: "travel",
  ออม: "savings", เงินออม: "savings", ฉุกเฉิน: "emergency_fund", ลงทุน: "investment", ผ่อนรถ: "car_payment",
  หนี้: DEBT_CATEGORY_ID, ผ่อน: DEBT_CATEGORY_ID, ชำระหนี้: DEBT_CATEGORY_ID,
  ฟรีแลนซ์: "side_income", ขายของ: "side_income", ดอกเบี้ย: "side_income",
};

const fits = (category: Category, type: TxType): boolean => category.type === type || category.type === "both";
const wordKey = (word: string): string => word.trim().toLowerCase();

/** The category a word names (by category name, then by alias), or null when the word is not known for this type. */
export function findLogCategory(state: Pick<AppState, "settings">, word: string, type: TxType): Category | null {
  const key = wordKey(word);
  const usable = allCategories(state).filter((c) => fits(c, type));
  const byName = usable.find((c) => wordKey(c.name) === key);
  if (byName) return byName;
  const aliasId = ALIASES[key];
  return usable.find((c) => c.id === aliasId) ?? null;
}

/** `ใช้ อาหาร 65`, `ใช้ เมื่อวาน กาแฟ 55 ร้านหน้าปากซอย`, `รายรับ โบนัส 5000`; null when the message is not a log command. */
export function parseLogCommand(text: string): LineCommand | null {
  const tokens = text.split(" ").filter(Boolean);
  const type = COMMANDS[tokens[0] ?? ""];
  if (!type || tokens.length < 2) return null;
  let rest = tokens.slice(1);
  const yesterday = rest[0] === YESTERDAY;
  if (yesterday) rest = rest.slice(1);
  const invalid = (reply: string): LineCommand => ({ kind: "invalid", reply });
  if (rest.length === 0) return invalid(`ไม่พบหมวด/ชื่อรายการ ${USAGE}`);

  // "ใช้ โอน อาหาร 65" / "ใช้ อาหาร 65 โอน": a payment word only counts when a category word and the amount remain.
  let paymentMethod: string | undefined;
  if (PAYMENT_WORDS[wordKey(rest[0])] && rest.length > 1 && !AMOUNT_TOKEN.test(rest[1])) {
    paymentMethod = PAYMENT_WORDS[wordKey(rest[0])];
    rest = rest.slice(1);
  }
  const lastWord = rest.length > 1 ? PAYMENT_WORDS[wordKey(rest[rest.length - 1])] : undefined;
  if (lastWord && rest.slice(0, -1).some((t) => AMOUNT_TOKEN.test(t))) {
    paymentMethod ??= lastWord;
    rest = rest.slice(0, -1);
  }

  const amountAt = rest.findIndex((t) => AMOUNT_TOKEN.test(t));
  const negativeAt = rest.findIndex((t) => /^-\d/.test(t));
  if (negativeAt >= 0 && (amountAt < 0 || negativeAt < amountAt)) return invalid("ยอดเงินต้องมากกว่า 0");
  if (rest.filter((t) => AMOUNT_TOKEN.test(t)).length > 1) {
    return invalid(`ข้อความมีตัวเลขหลายตัว ยังไม่ได้บันทึกอะไร ใส่เฉพาะยอดเงินเป็นตัวเลข (จำนวนชิ้นให้เขียนเป็นคำ หรือติดกับคำ เช่น 2แก้ว) ${USAGE}`);
  }
  if (amountAt < 0) return invalid(`ไม่พบยอดเงิน ${USAGE}`);
  if (amountAt === 0) return invalid(`ไม่พบหมวด/ชื่อรายการ ${USAGE}`);
  const amountSatang = parseBahtInput(rest[amountAt].match(AMOUNT_TOKEN)![1]);
  if (amountSatang === null) return invalid("ยอดเงินสูงเกินไปหรือไม่ถูกต้อง");
  if (amountSatang <= 0) return invalid("ยอดเงินต้องมากกว่า 0");
  const tail = rest.slice(amountAt + 1);
  const note = (tail[0] === "บาท" || tail[0] === "฿" ? tail.slice(1) : tail).join(" ");
  return { kind: "log_transaction", txType: type, word: rest.slice(0, amountAt).join(" "), amountSatang, note, yesterday, ...(paymentMethod ? { paymentMethod } : {}) };
}

/** The calendar date before `date` ("YYYY-MM-DD"), by pure UTC calendar math. */
function previousDay(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

export function applyLogTransaction(state: AppState, cmd: LogTransactionCommand, now: string): LineReply {
  const fail = (reply: string): LineReply => ({ ok: false, state, reply });
  const known = findLogCategory(state, cmd.word, cmd.txType);
  if (known?.id === DEBT_CATEGORY_ID) {
    return fail("การชำระหนี้ไม่บันทึกเป็นรายจ่ายทั่วไปเพราะจะนับซ้ำ พิมพ์ จ่าย <รหัสหนี้> เช่น จ่าย PN-001 แทน");
  }
  const fallbackId = cmd.txType === "income" ? "side_income" : "other";
  const category = known ?? allCategories(state).find((c) => c.id === fallbackId)!;
  const note = known ? cmd.note : [cmd.word, cmd.note].filter(Boolean).join(" ");
  if (note.length > MAX_NOTE_LENGTH) return fail(`โน้ตยาวเกิน ${MAX_NOTE_LENGTH} ตัวอักษร`);

  const date = cmd.yesterday ? previousDay(now.slice(0, 10)) : now.slice(0, 10);
  const tx: Transaction = {
    id: newId(),
    type: cmd.txType,
    amountSatang: cmd.amountSatang,
    occurredAt: `${date}${now.slice(10, 16)}`,
    categoryId: category.id,
    paymentMethod: cmd.paymentMethod ?? LINE_DEFAULT_PAYMENT_METHOD,
    note,
    tags: [],
    recurrence: "none",
    recurrenceUntil: null,
    source: "line",
  };
  const next: AppState = { ...state, transactions: [...state.transactions, tx] };

  const month = monthOf(date);
  const categoryTotal = sumSatang(
    transactionsInMonth(next.transactions, month).filter((t) => t.type === tx.type && t.categoryId === tx.categoryId).map((t) => t.amountSatang),
  );
  const lines = [
    `บันทึก${tx.type === "income" ? "รายรับ" : "รายจ่าย"}แล้ว: ${category.name} ${formatTHB(tx.amountSatang)} วันที่ ${formatDate(date)}${cmd.yesterday ? " (เมื่อวาน)" : ""}`,
  ];
  if (!known) lines.push(`ไม่พบหมวด "${cmd.word}" จึงบันทึกเป็น ${category.name} และใส่เป็นโน้ต`);
  else if (note) lines.push(`โน้ต: ${note}`);
  lines.push(`${category.name} เดือน ${monthLabel(month)} รวม ${formatTHB(categoryTotal)}`);
  if (tx.type === "expense" && !NON_SPEND_CATEGORY_IDS.includes(tx.categoryId)) lines.push(...budgetLines(next, month, tx.categoryId));
  return { ok: true, state: next, reply: lines.join("\n"), createdId: tx.id, createdIds: [tx.id], createdTable: "transactions" };
}

function budgetLines(state: AppState, month: string, categoryId: string): string[] {
  return monthSummary(state, month)
    .budgetLines.filter((line) => line.item.categoryIds.includes(categoryId) && line.budgetSatang > 0)
    .map((line) => `งบ ${line.item.name}: ใช้ ${formatTHB(line.actualSatang)} จาก ${formatTHB(line.budgetSatang)}${line.overSatang > 0 ? ` (เกิน ${formatTHB(line.overSatang)})` : ""}`);
}
