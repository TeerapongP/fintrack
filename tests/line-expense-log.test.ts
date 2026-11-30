import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toSatang } from "@/features/finance/domain/money";
import type { AppState } from "@/features/finance/domain/types";
import { applyLineCommand, parseLineMessage } from "@/features/line/commands";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeAdmin } from "./helpers/fake-admin";

const holder = vi.hoisted(() => ({ admin: null as unknown, loadState: vi.fn(), saveState: vi.fn() }));
vi.mock("@/features/finance/data/repository", async (importActual) => ({
  ...(await importActual<typeof import("@/features/finance/data/repository")>()),
  loadState: holder.loadState,
  saveState: holder.saveState,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => holder.admin }));

import { POST } from "@/app/api/line/webhook/route";

const NOW_ISO = "2026-11-24T10:30";
const baseState = (): AppState => createNov2026State(new Date("2026-11-24T10:00:00.000Z"));
const run = (state: AppState, text: string, now = NOW_ISO) => applyLineCommand(state, parseLineMessage(text), now);
const lastTx = (state: AppState) => state.transactions[state.transactions.length - 1];

describe("parsing expense and income messages", () => {
  it("should parse the expense forms with note and yesterday when the message uses ใช้ or รายจ่าย", () => {
    expect(parseLineMessage("ใช้ อาหาร 65")).toEqual({ kind: "log_transaction", txType: "expense", word: "อาหาร", amountSatang: 6500, note: "", yesterday: false });
    expect(parseLineMessage("รายจ่าย กาแฟ 55 ร้านหน้าปากซอย")).toMatchObject({ txType: "expense", word: "กาแฟ", amountSatang: 5500, note: "ร้านหน้าปากซอย" });
    expect(parseLineMessage("ใช้ เมื่อวาน น้ำมัน 500 บาท")).toMatchObject({ word: "น้ำมัน", amountSatang: 50000, note: "", yesterday: true });
  });

  it("should parse an income message when it starts with รายรับ", () => {
    expect(parseLineMessage("รายรับ โบนัส 5,000")).toMatchObject({ kind: "log_transaction", txType: "income", word: "โบนัส", amountSatang: 500000 });
  });

  it("should still parse repayments when the verb is ใช้คืน", () => {
    expect(parseLineMessage("เปา ใช้คืน 100")).toMatchObject({ kind: "receivable_repayment", person: "เปา" });
  });

  it.each(["ใช้ อาหาร 0", "ใช้ อาหาร -5", "ใช้ อาหาร", "ใช้ 65", `ใช้ อาหาร ${"9".repeat(30)}`])(
    "should reply with an error and no transaction when the message is %s",
    (text) => {
      const parsed = parseLineMessage(text);
      expect(parsed.kind).toBe("invalid");
      expect(run(baseState(), text).ok).toBe(false);
    },
  );
});

describe("guards against ambiguous or empty messages", () => {
  it.each(["ใช้ เมื่อวาน", "รายรับ เมื่อวาน", "ใช้ เมื่อวาน โอน"])("should reply with usage and not throw when the message is %s", (text) => {
    const result = run(baseState(), text);
    expect(result.ok).toBe(false);
    expect(result.reply).toContain("ใช้ <หมวด> <ยอด> [โน้ต]");
    expect(result.state.transactions).toHaveLength(0);
  });

  it.each(["ใช้ ชานม 2 แก้ว 100", "ใช้ ข้าว 2 จาน 120"])("should refuse and save nothing when the message has several numbers: %s", (text) => {
    const result = run(baseState(), text);
    expect(result.ok).toBe(false);
    expect(result.reply).toContain("ตัวเลขหลายตัว");
    expect(result.reply).toContain("ยังไม่ได้บันทึก");
    expect(result.reply).toContain("ใช้ <หมวด> <ยอด> [โน้ต]");
    expect(result.state.transactions).toHaveLength(0);
  });

  it("should save the amount when the note has no numbers", () => {
    expect(lastTx(run(baseState(), "ใช้ ชานม 100 สองแก้ว").state)).toMatchObject({ amountSatang: 10000, note: "สองแก้ว" });
  });

  it("should keep a dashed non-amount token in the note when it follows the amount", () => {
    expect(lastTx(run(baseState(), "ใช้ กาแฟ 55 -10% โปร").state)).toMatchObject({ amountSatang: 5500, note: "-10% โปร" });
  });

  it("should still reject a negative amount at the amount position", () => {
    expect(run(baseState(), "ใช้ กาแฟ -55").ok).toBe(false);
  });

  it.each(["ใช้ ออม 1000", "ใช้ ลงทุน 1000", "ใช้ ฉุกเฉิน 1000"])("should not show a budget line when the category is not spending: %s", (text) => {
    const result = run(baseState(), text);
    expect(result.ok).toBe(true);
    expect(result.reply).not.toContain("งบ");
  });

  it.each(["อื่น ๆ 100", "Debt Payment 500"])("should not create a transaction through the shortcut when the category name has spaces: %s", (text) => {
    const result = run(baseState(), text);
    expect(result.state.transactions).toHaveLength(0);
    expect(result.createdTable).toBeUndefined();
  });

  it("should refuse the keyword form of Debt Payment with the debt code pointer", () => {
    const result = run(baseState(), "ใช้ Debt Payment 500");
    expect(result.ok).toBe(false);
    expect(result.reply).toContain("จ่าย <รหัสหนี้>");
  });
});

describe("saving a transaction", () => {
  it("should add a food expense dated today with line source when using a category name", () => {
    const result = run(baseState(), "ใช้ ค่าอาหาร 65");
    expect(result.ok).toBe(true);
    expect(lastTx(result.state)).toMatchObject({
      type: "expense", amountSatang: 6500, occurredAt: "2026-11-24T10:30", categoryId: "food", paymentMethod: "TrueWallet",
      note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "line",
    });
    expect(result.createdTable).toBe("transactions");
    expect(result.createdIds).toEqual([lastTx(result.state).id]);
    expect(result.reply).toContain("24/11/2026");
    expect(result.reply).toContain("งบใช้ชีวิต");
  });

  it("should put the month total of the category in the reply when earlier entries exist", () => {
    const first = run(baseState(), "ใช้ อาหาร 65");
    const second = run(first.state, "ใช้ ข้าว 35");
    expect(second.reply).toContain(`${"฿"}100.00`);
  });

  it.each([["เซเว่น 109"], ["7-11 109"], ["ใช้ เซเว่น 109"], ["ใช้ 7-11 109"]])("should log food when the message is %s", (text) => {
    const result = run(baseState(), text);
    expect(result.ok).toBe(true);
    expect(lastTx(result.state)).toMatchObject({ categoryId: "food", amountSatang: 10900, type: "expense" });
  });

  it("should log food through the shortcut when the first word is a category name", () => {
    expect(lastTx(run(baseState(), "อาหาร 65").state)).toMatchObject({ categoryId: "food", amountSatang: 6500 });
  });

  it("should record an unknown word as category other with the word as note when the word matches nothing", () => {
    const result = run(baseState(), "ใช้ ซ่อมจักรยาน 300 ที่ร้านลุง");
    expect(lastTx(result.state)).toMatchObject({ categoryId: "other", note: "ซ่อมจักรยาน ที่ร้านลุง" });
    expect(result.reply).toContain("ไม่พบหมวด");
  });

  it("should record unknown income as side_income with the word as note when logging รายรับ", () => {
    expect(lastTx(run(baseState(), "รายรับ โบนัส 5000").state)).toMatchObject({ type: "income", categoryId: "side_income", note: "โบนัส", amountSatang: 500000 });
  });

  it("should use a custom category when its name matches case-insensitively", () => {
    const state = baseState();
    state.settings.customCategories = [{ id: "pets", name: "Pets", type: "expense", custom: true }];
    expect(lastTx(run(state, "ใช้ pets 200").state).categoryId).toBe("pets");
  });

  it("should not use an income category when logging an expense", () => {
    expect(lastTx(run(baseState(), "ใช้ เงินเดือน 100").state)).toMatchObject({ categoryId: "other", note: "เงินเดือน" });
  });

  it("should refuse and point to จ่าย when the category is debt payment", () => {
    for (const text of ["ใช้ Debt Payment 500", "ใช้ หนี้ 500"]) {
      const result = run(baseState(), text);
      expect(result.ok).toBe(false);
      expect(result.reply).toContain("จ่าย <รหัสหนี้>");
      expect(result.state.transactions).toHaveLength(0);
    }
  });

  it("should allow savings and investment when logging expenses", () => {
    expect(lastTx(run(baseState(), "ใช้ ออม 1000").state).categoryId).toBe("savings");
    expect(lastTx(run(baseState(), "ใช้ investment 1000").state).categoryId).toBe("investment");
  });

  it("should refuse a note over 100 characters", () => {
    expect(run(baseState(), `ใช้ อาหาร 65 ${"ก".repeat(101)}`).ok).toBe(false);
  });
});

describe("payment method and extra aliases", () => {
  it.each([
    ["ใช้ อาหาร 65", "TrueWallet"],
    ["ใช้ อาหาร 65 โอน", "โอนเงิน"],
    ["ใช้ พร้อมเพย์ อาหาร 65", "PromptPay"],
    ["ใช้ อาหาร 65 PromptPay", "PromptPay"],
    ["ใช้ อาหาร 65 เงินสด", "เงินสด"],
    ["ใช้ เครดิต อาหาร 65", "บัตรเครดิต"],
    ["ใช้ อาหาร 65 บัตร", "บัตรเครดิต"],
    ["ใช้ อาหาร 65 SPayLater", "SPayLater"],
    ["ใช้ อาหาร 65 ทรู", "TrueWallet"],
    ["ใช้ อาหาร 65 truewallet", "TrueWallet"],
  ])("should set the payment method when the message is %s", (text, method) => {
    expect(lastTx(run(baseState(), text).state).paymentMethod).toBe(method);
  });

  it("should keep the payment word out of the note when a note follows the amount", () => {
    const tx = lastTx(run(baseState(), "ใช้ เงินสด กาแฟ 55 ร้านหน้าปากซอย").state);
    expect(tx).toMatchObject({ paymentMethod: "เงินสด", categoryId: "food", note: "ร้านหน้าปากซอย" });
  });

  it("should not put the payment word in the note when the category is unknown", () => {
    expect(lastTx(run(baseState(), "ใช้ ซ่อมจักรยาน 300 โอน").state)).toMatchObject({ paymentMethod: "โอนเงิน", note: "ซ่อมจักรยาน" });
  });

  it.each(["cp food world", "food world", "s&p", "santa fe", "สเต็ก"])("should log food when the shop word is %s", (word) => {
    expect(lastTx(run(baseState(), `ใช้ ${word} 250`).state).categoryId).toBe("food");
  });

  it.each(["ทรู", "true", "อินเทอร์เน็ต", "เน็ต"])("should log internet when the word is %s", (word) => {
    expect(lastTx(run(baseState(), `ใช้ ${word} 599`).state)).toMatchObject({ categoryId: "internet", paymentMethod: "TrueWallet" });
  });

  it("should land in other with the word as note when a transfer word follows ใช้", () => {
    expect(lastTx(run(baseState(), "ใช้ transfer 1000").state)).toMatchObject({ categoryId: "other", note: "transfer" });
  });
});

describe("dates around the Bangkok midnight", () => {
  it("should date เมื่อวาน the previous day when now is just after midnight", () => {
    expect(lastTx(run(baseState(), "ใช้ เมื่อวาน อาหาร 65", "2026-12-01T00:05").state).occurredAt).toBe("2026-11-30T00:05");
  });

  it("should date today when now is just before midnight", () => {
    expect(lastTx(run(baseState(), "ใช้ อาหาร 65", "2026-11-30T23:59").state).occurredAt).toBe("2026-11-30T23:59");
  });
});

describe("receivable names that look like category words", () => {
  const owing = (person: string): AppState => ({
    ...baseState(),
    receivables: [{ id: "r1", person, description: "", principalSatang: toSatang("500"), lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00Z" }],
  });

  it("should record a repayment when an open receivable has the exact name of an alias", () => {
    const result = run(owing("เซเว่น"), "เซเว่น 109");
    expect(result.createdTable).toBe("receivable_repayments");
    expect(result.state.transactions).toHaveLength(0);
  });

  it("should record a repayment when an open receivable has a category name", () => {
    expect(run(owing("อาหาร"), "อาหาร 65").createdTable).toBe("receivable_repayments");
  });

  it("should still log an expense with the keyword form when a receivable has that name", () => {
    expect(run(owing("เซเว่น"), "ใช้ เซเว่น 109").createdTable).toBe("transactions");
  });
});

describe("LINE redelivery of a logged expense", () => {
  const SECRET = "test-secret";
  const NOW = new Date("2026-11-24T10:00:00.000Z");
  const sign = (body: string) => createHmac("sha256", SECRET).update(body).digest("base64");
  const body = (id: string, text: string) =>
    JSON.stringify({ events: [{ type: "message", replyToken: "t", source: { userId: "line-user" }, message: { type: "text", id, text } }] });
  const post = (b: string) => POST(new Request("http://localhost/api/line/webhook", { method: "POST", headers: { "x-line-signature": sign(b) }, body: b }));
  let admin: ReturnType<typeof fakeAdmin>;

  beforeEach(() => {
    process.env.LINE_CHANNEL_SECRET = SECRET;
    process.env.LINE_CHANNEL_ACCESS_TOKEN = "access-token";
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    holder.loadState.mockReset().mockImplementation(async () => baseState());
    holder.saveState.mockReset().mockResolvedValue(undefined);
    admin = fakeAdmin({ user_settings: [{ user_id: "user-1", line_user_id: "line-user" }], transactions: [] });
    holder.admin = admin.client;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.LINE_CHANNEL_SECRET;
    delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  });

  it("should save one transaction and stamp the message id when LINE delivers the same message twice", async () => {
    holder.saveState.mockImplementation(async (_c: unknown, _u: string, _before: AppState, after: AppState) => {
      admin.rows("transactions").push({ id: after.transactions[0].id, user_id: "user-1" });
    });
    expect((await post(body("m1", "ใช้ อาหาร 65"))).status).toBe(200);
    expect((await post(body("m1", "ใช้ อาหาร 65"))).status).toBe(200);
    expect(holder.saveState).toHaveBeenCalledTimes(1);
    expect(admin.rows("transactions")).toHaveLength(1);
    expect(admin.rows("transactions")[0].line_message_id).toBe("m1");
    const savedState = holder.saveState.mock.calls[0][3] as AppState;
    expect(savedState.transactions).toHaveLength(1);
    expect(savedState.transactions[0].source).toBe("line");
  });

  it("should save two transactions when two different messages arrive", async () => {
    await post(body("m1", "ใช้ อาหาร 65"));
    await post(body("m2", "ใช้ อาหาร 65"));
    expect(holder.saveState).toHaveBeenCalledTimes(2);
  });

  it("should release the claim so a resend saves when the save is refused with nothing written", async () => {
    const { SaveFailedError } = await import("@/features/finance/data/repository");
    holder.saveState.mockRejectedValueOnce(new SaveFailedError([{ table: "transactions", op: "upsert", id: "x", label: "x", detail: "bad", code: "23514" }], null, 0));
    await post(body("m1", "ใช้ อาหาร 65"));
    await post(body("m1", "ใช้ อาหาร 65"));
    expect(holder.saveState).toHaveBeenCalledTimes(2);
  });
});
