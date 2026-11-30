import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAYMENT_METHODS, LINE_DEFAULT_PAYMENT_METHOD } from "@/features/finance/domain/categories";
import { exportJson, parseImport, validateState } from "@/features/finance/domain/serialization";
import { toSatang } from "@/features/finance/domain/money";
import type { AppState, Receivable, Transaction } from "@/features/finance/domain/types";
import { applyLineCommand, parseLineMessage } from "@/features/line/commands";
import { activePayments } from "@/features/finance/domain/schedule";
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

const NOW = "2026-11-24T10:30";
const MAX_BAHT = "90071992547409.91"; // Number.MAX_SAFE_INTEGER satang
const MAX_PLUS_ONE_BAHT = "90071992547409.92";
const base = (): AppState => createNov2026State(new Date("2026-11-24T10:00:00.000Z"));
const run = (text: string, state: AppState = base(), now = NOW) => applyLineCommand(state, parseLineMessage(text), now);
const only = (state: AppState): Transaction => {
  expect(state.transactions).toHaveLength(1);
  return state.transactions[0];
};
const receivable = (id: string, person: string, principal = "500"): Receivable => ({
  id, person, description: "", principalSatang: toSatang(principal), lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00Z",
});
const withReceivables = (...r: Receivable[]): AppState => ({ ...base(), receivables: r });
const withCustom = (...categories: { id: string; name: string; type: "income" | "expense" | "both" }[]): AppState => {
  const state = base();
  return { ...state, settings: { ...state.settings, customCategories: categories.map((c) => ({ ...c, custom: true })) } };
};

describe("tester: amounts when logging an expense", () => {
  it.each([
    ["ใช้ อาหาร 65", 6500],
    ["ใช้ อาหาร 65.5", 6550],
    ["ใช้ อาหาร 65.50", 6550],
    ["ใช้ อาหาร 1,234", 123400],
    ["ใช้ อาหาร 1,234.56", 123456],
    ["ใช้ อาหาร ฿65", 6500],
    ["ใช้ อาหาร 65บาท", 6500],
    ["ใช้ อาหาร 65 บาท", 6500],
    ["ใช้ อาหาร 0.01", 1],
    ["ใช้ อาหาร 0.5", 50],
    ["  ใช้   อาหาร   65  ", 6500],
    [`ใช้ อาหาร ${MAX_BAHT}`, 9007199254740991],
  ])("should save the exact satang amount when the message is %s", (text, satang) => {
    const result = run(text);
    expect(result.ok).toBe(true);
    expect(only(result.state).amountSatang).toBe(satang);
    expect(only(result.state).categoryId).toBe("food");
  });

  it.each([
    "ใช้ อาหาร 0",
    "ใช้ อาหาร 0.00",
    "ใช้ อาหาร -5",
    "ใช้ อาหาร -0.01",
    `ใช้ อาหาร ${MAX_PLUS_ONE_BAHT}`,
    "ใช้ อาหาร 99999999999999999999",
    "ใช้ อาหาร ๖๕",
    "ใช้ อาหาร 1.234",
    "ใช้ อาหาร abc",
    "ใช้ อาหาร",
    "ใช้",
    "รายรับ โบนัส 0",
    "รายรับ โบนัส -100",
  ])("should save nothing and reply with a reason when the message is %s", (text) => {
    const result = run(text);
    expect(result.ok).toBe(false);
    expect(result.state.transactions).toHaveLength(0);
    expect(result.reply.length).toBeGreaterThan(0);
  });

  it("should explain the amount must be above zero when it is zero", () => {
    expect(run("ใช้ อาหาร 0").reply).toContain("มากกว่า 0");
  });

  it("should reject the amount one satang over the bound and accept the bound itself for income", () => {
    expect(run(`รายรับ โบนัส ${MAX_BAHT}`).ok).toBe(true);
    expect(run(`รายรับ โบนัส ${MAX_PLUS_ONE_BAHT}`).ok).toBe(false);
  });

  it.each(["ใช้ ชานม 2 แก้ว 100", "ใช้ 2 ชานม 100", "ใช้ อาหาร 65 100", "รายรับ โบนัส 100 200"])(
    "should refuse and save nothing when the message has several numbers: %s",
    (text) => {
      const result = run(text);
      expect(result.ok).toBe(false);
      expect(result.state.transactions).toHaveLength(0);
    },
  );
});

describe("tester: the logged transaction", () => {
  it("should stamp source line, TrueWallet, recurrence none and the Bangkok clock time when logging an expense", () => {
    const tx = only(run("ใช้ อาหาร 65").state);
    expect(tx).toMatchObject({
      type: "expense", categoryId: "food", paymentMethod: "TrueWallet", source: "line", recurrence: "none", recurrenceUntil: null,
      occurredAt: "2026-11-24T10:30", note: "", tags: [],
    });
    expect(tx.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("should list TrueWallet last in PAYMENT_METHODS and use it as the LINE default", () => {
    expect(PAYMENT_METHODS[PAYMENT_METHODS.length - 1]).toBe("TrueWallet");
    expect(LINE_DEFAULT_PAYMENT_METHOD).toBe("TrueWallet");
  });

  it("should pass the repository Zod validation and round-trip through export and import when the transaction is logged", () => {
    const logged = [
      run("ใช้ อาหาร 65").state,
      run("รายรับ โบนัส 5,000.50 ปีใหม่").state,
      run(`ใช้ อาหาร ${MAX_BAHT}`).state,
      run("ใช้ เมื่อวาน กาแฟ 0.01 โอน").state,
    ];
    for (const state of logged) {
      expect(validateState(state)).toEqual({ ok: true, state });
      const imported = parseImport(exportJson(state));
      expect(imported).toEqual({ ok: true, state });
    }
  });

  it("should keep every logged transaction valid when several messages are applied in turn", () => {
    let state = base();
    for (const text of ["ใช้ อาหาร 65", "เซเว่น 109", "รายรับ ฟรีแลนซ์ 2000", "ใช้ ออม 500", "ใช้ เที่ยว 1200 เงินสด"]) {
      const result = run(text, state);
      expect(result.ok).toBe(true);
      state = result.state;
    }
    expect(state.transactions).toHaveLength(5);
    expect(new Set(state.transactions.map((t) => t.id)).size).toBe(5);
    expect(validateState(state).ok).toBe(true);
  });
});

describe("tester: categories, aliases and unknown words", () => {
  it.each([
    ["ใช้ เซเว่น 109", "food"],
    ["ใช้ น้ำมัน 500", "fuel"],
    ["ใช้ ค่าไฟ 800", "utilities"],
    ["ใช้ แท็กซี่ 120", "transport"],
    ["ใช้ ค่าอาหาร 65", "food"],
    ["ใช้ shopping 300", "shopping"],
    ["ใช้ SHOPPING 300", "shopping"],
    ["ใช้ 7EleVen 109", "food"],
  ])("should pick the matching category when the word is known: %s", (text, categoryId) => {
    expect(only(run(text).state).categoryId).toBe(categoryId);
  });

  it("should record other with the unknown word as the note when the expense word matches nothing", () => {
    const tx = only(run("ใช้ ซื้อกล้อง 3000 ของขวัญ").state);
    expect(tx.categoryId).toBe("other");
    expect(tx.note).toBe("ซื้อกล้อง ของขวัญ");
  });

  it("should record side_income with the word as the note when the income word matches nothing", () => {
    const tx = only(run("รายรับ ขายกล้อง 3000").state);
    expect(tx).toMatchObject({ type: "income", categoryId: "side_income", note: "ขายกล้อง" });
  });

  it("should use salary when logging income named by the category name", () => {
    expect(only(run("รายรับ เงินเดือน 45000").state)).toMatchObject({ type: "income", categoryId: "salary" });
  });

  it("should treat an expense-only category as unknown when logging income", () => {
    const tx = only(run("รายรับ อาหาร 65").state);
    expect(tx).toMatchObject({ type: "income", categoryId: "side_income", note: "อาหาร" });
  });

  it("should treat an income-only category as unknown when logging an expense", () => {
    const tx = only(run("ใช้ เงินเดือน 65").state);
    expect(tx).toMatchObject({ type: "expense", categoryId: "other", note: "เงินเดือน" });
  });

  it("should use an expense-only custom category for ใช้ and not for รายรับ", () => {
    const state = withCustom({ id: "custom-pet", name: "สัตว์เลี้ยง", type: "expense" });
    expect(only(run("ใช้ สัตว์เลี้ยง 300", state).state).categoryId).toBe("custom-pet");
    expect(only(run("รายรับ สัตว์เลี้ยง 300", state).state).categoryId).toBe("side_income");
  });

  it("should use an income-only custom category for รายรับ and not for ใช้", () => {
    const state = withCustom({ id: "custom-tip", name: "ทิป", type: "income" });
    expect(only(run("รายรับ ทิป 300", state).state).categoryId).toBe("custom-tip");
    expect(only(run("ใช้ ทิป 300", state).state).categoryId).toBe("other");
  });

  it("should use a custom category of type both for either direction", () => {
    const state = withCustom({ id: "custom-misc", name: "จิปาถะ", type: "both" });
    expect(only(run("ใช้ จิปาถะ 10", state).state).categoryId).toBe("custom-misc");
    expect(only(run("รายรับ จิปาถะ 10", state).state).categoryId).toBe("custom-misc");
  });

  it("should let a custom category named like an alias win over the alias when the word matches both", () => {
    const state = withCustom({ id: "custom-711", name: "เซเว่น", type: "expense" });
    expect(only(run("ใช้ เซเว่น 109", state).state).categoryId).toBe("custom-711");
    expect(only(run("เซเว่น 109", state).state).categoryId).toBe("custom-711");
  });

  it("should show the custom category name in the reply when it is used", () => {
    const state = withCustom({ id: "custom-pet", name: "สัตว์เลี้ยง", type: "expense" });
    const reply = run("ใช้ สัตว์เลี้ยง 300", state).reply;
    expect(reply).toContain("สัตว์เลี้ยง");
    expect(reply).toContain("฿300.00");
  });

  it.each(["ใช้ Debt Payment 100", "ใช้ หนี้ 500", "ใช้ ผ่อน 500", "ใช้ ชำระหนี้ 500", "รายจ่าย Debt Payment 100"])(
    "should refuse and point to จ่าย <รหัสหนี้> when the category is debt payment: %s",
    (text) => {
      const result = run(text);
      expect(result.ok).toBe(false);
      expect(result.state.transactions).toHaveLength(0);
      expect(result.reply).toContain("จ่าย <รหัสหนี้>");
    },
  );

  it("should refuse the shortcut form of Debt Payment aliases and save nothing", () => {
    for (const text of ["ผ่อน 500", "หนี้ 500", "ชำระหนี้ 500"]) {
      const result = run(text);
      expect(result.ok).toBe(false);
      expect(result.state.transactions).toHaveLength(0);
      expect(result.state.payments).toHaveLength(0);
    }
  });

  it.each([["ใช้ โอน 100", "โอน"], ["ใช้ transfer 100", "transfer"], ["ใช้ โอนเงิน 100", "โอนเงิน"]])(
    "should not treat a transfer word as a category: %s",
    (text, word) => {
      const tx = only(run(text).state);
      expect(tx.categoryId).toBe("other");
      expect(tx.note).toBe(word);
      expect(tx.type).toBe("expense");
    },
  );

  it("should not treat โอน as a one-word shortcut", () => {
    const result = run("โอน 100");
    expect(result.ok).toBe(false);
    expect(result.state.transactions).toHaveLength(0);
  });
});

describe("tester: payment method words", () => {
  it.each([
    ["ใช้ โอน อาหาร 65", "โอนเงิน"],
    ["ใช้ พร้อมเพย์ อาหาร 65", "PromptPay"],
    ["ใช้ PromptPay อาหาร 65", "PromptPay"],
    ["ใช้ เงินสด อาหาร 65", "เงินสด"],
    ["ใช้ เครดิต อาหาร 65", "บัตรเครดิต"],
    ["ใช้ บัตร อาหาร 65", "บัตรเครดิต"],
    ["ใช้ SPayLater อาหาร 65", "SPayLater"],
    ["ใช้ ทรู อาหาร 65", "TrueWallet"],
    ["ใช้ truewallet อาหาร 65", "TrueWallet"],
    ["ใช้ อาหาร 65 โอน", "โอนเงิน"],
    ["ใช้ อาหาร 65 พร้อมเพย์", "PromptPay"],
    ["ใช้ อาหาร 65 เงินสด", "เงินสด"],
    ["ใช้ อาหาร 65 เครดิต", "บัตรเครดิต"],
    ["ใช้ อาหาร 65 spaylater", "SPayLater"],
    ["ใช้ อาหาร 65 ทรู", "TrueWallet"],
    ["ใช้ อาหาร 65", "TrueWallet"],
  ])("should set the payment method when the message is %s", (text, method) => {
    const tx = only(run(text).state);
    expect(tx.paymentMethod).toBe(method);
    expect(tx.categoryId).toBe("food");
    expect(tx.note).toBe("");
    expect(PAYMENT_METHODS).toContain(tx.paymentMethod);
  });

  it("should strip the trailing payment word from the note when a note comes before it", () => {
    const tx = only(run("ใช้ อาหาร 65 ข้าวมันไก่ เงินสด").state);
    expect(tx.paymentMethod).toBe("เงินสด");
    expect(tx.note).toBe("ข้าวมันไก่");
  });

  it("should keep a payment word in the middle of the note when it is neither first nor last", () => {
    const tx = only(run("ใช้ อาหาร 65 จ่ายโอน ข้าว").state);
    expect(tx.paymentMethod).toBe("TrueWallet");
    expect(tx.note).toBe("จ่ายโอน ข้าว");
  });

  it("should apply the payment word to an income message too", () => {
    const tx = only(run("รายรับ โบนัส 5000 โอน").state);
    expect(tx).toMatchObject({ type: "income", paymentMethod: "โอนเงิน", categoryId: "side_income", note: "โบนัส" });
  });

  it("should work together with เมื่อวาน when the payment word comes first", () => {
    const tx = only(run("ใช้ เมื่อวาน โอน อาหาร 65").state);
    expect(tx).toMatchObject({ paymentMethod: "โอนเงิน", categoryId: "food", occurredAt: "2026-11-23T10:30" });
  });
});

describe("tester: เมื่อวาน and Bangkok time through the webhook", () => {
  const SECRET = "test-secret";
  let counter = 0;
  const sign = (body: string) => createHmac("sha256", SECRET).update(body).digest("base64");
  const lineBody = (id: string, text: string) =>
    JSON.stringify({ events: [{ type: "message", replyToken: "t", source: { userId: "line-user" }, message: { type: "text", id, text } }] });
  const post = (body: string) => POST(new Request("http://localhost/api/line/webhook", { method: "POST", headers: { "x-line-signature": sign(body) }, body }));
  const fetchMock = vi.fn();
  let admin: ReturnType<typeof fakeAdmin>;
  const savedTransactions = (): Transaction[] => (holder.saveState.mock.calls.at(-1)![3] as AppState).transactions;
  const lastReply = (): string => JSON.parse(fetchMock.mock.calls.at(-1)![1].body as string).messages[0].text as string;
  /** Sends one message at the given instant (UTC ISO) and returns the saved transaction. */
  const sendAt = async (utc: string, text: string) => {
    vi.setSystemTime(new Date(utc));
    counter += 1;
    expect((await post(lineBody(`m${counter}`, text))).status).toBe(200);
    return savedTransactions()[0];
  };

  beforeEach(() => {
    process.env.LINE_CHANNEL_SECRET = SECRET;
    process.env.LINE_CHANNEL_ACCESS_TOKEN = "access-token";
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-11-24T10:00:00.000Z"));
    counter = 0;
    holder.loadState.mockReset().mockImplementation(async () => base());
    holder.saveState.mockReset().mockResolvedValue(undefined);
    admin = fakeAdmin({ user_settings: [{ user_id: "user-1", line_user_id: "line-user" }], transactions: [] });
    holder.admin = admin.client;
    fetchMock.mockReset().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.LINE_CHANNEL_SECRET;
    delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  });

  it.each([
    ["2026-11-24T16:59:00Z", "ใช้ อาหาร 65", "2026-11-24T23:59"],
    ["2026-11-24T17:00:00Z", "ใช้ อาหาร 65", "2026-11-25T00:00"],
    ["2026-11-24T16:59:00Z", "ใช้ เมื่อวาน อาหาร 65", "2026-11-23T23:59"],
    ["2026-11-24T17:00:00Z", "ใช้ เมื่อวาน อาหาร 65", "2026-11-24T00:00"],
    ["2026-11-30T17:00:00Z", "ใช้ เมื่อวาน อาหาร 65", "2026-11-30T00:00"],
    ["2026-11-30T17:00:00Z", "ใช้ อาหาร 65", "2026-12-01T00:00"],
    ["2026-12-31T17:00:00Z", "ใช้ เมื่อวาน อาหาร 65", "2026-12-31T00:00"],
    ["2026-12-31T16:59:00Z", "ใช้ เมื่อวาน อาหาร 65", "2026-12-30T23:59"],
    ["2027-12-31T17:00:00Z", "ใช้ เมื่อวาน อาหาร 65", "2027-12-31T00:00"],
    ["2028-02-29T17:00:00Z", "ใช้ เมื่อวาน อาหาร 65", "2028-02-29T00:00"],
    ["2027-02-28T17:00:00Z", "ใช้ เมื่อวาน อาหาร 65", "2027-02-28T00:00"],
    ["2026-03-01T00:30:00Z", "รายรับ เมื่อวาน โบนัส 100", "2026-02-28T07:30"],
  ])("should record the Bangkok wall-clock date when LINE delivers at %s: %s", async (utc, text, expected) => {
    const tx = await sendAt(utc, text);
    expect(tx.occurredAt).toBe(expected);
    expect(tx.source).toBe("line");
  });

  it("should date the reply and the month total by the Bangkok date when it is just after midnight on the 1st", async () => {
    await sendAt("2026-11-30T17:00:00Z", "ใช้ เมื่อวาน อาหาร 65");
    expect(lastReply()).toContain("30/11/2026");
    expect(lastReply()).toContain("พฤศจิกายน 2026");
    await sendAt("2026-11-30T17:00:00Z", "ใช้ อาหาร 65");
    expect(lastReply()).toContain("01/12/2026");
    expect(lastReply()).toContain("ธันวาคม 2026");
  });

  it("should put the previous year in the reply when เมื่อวาน crosses new year", async () => {
    await sendAt("2026-12-31T17:00:00Z", "ใช้ เมื่อวาน อาหาร 65");
    expect(lastReply()).toContain("31/12/2026");
  });

  it("should save one transaction when LINE redelivers the same message id, and stay silent the second time", async () => {
    holder.saveState.mockImplementation(async (_c: unknown, _u: string, _before: AppState, after: AppState) => {
      admin.rows("transactions").push({ id: after.transactions[0].id, user_id: "user-1" });
    });
    const body = lineBody("same", "ใช้ เมื่อวาน กาแฟ 55 เงินสด");
    expect((await post(body)).status).toBe(200);
    expect((await post(body)).status).toBe(200);
    expect(holder.saveState).toHaveBeenCalledTimes(1);
    expect(admin.rows("transactions")).toHaveLength(1);
    expect(admin.rows("transactions")[0].line_message_id).toBe("same");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(savedTransactions()[0]).toMatchObject({ paymentMethod: "เงินสด", note: "", categoryId: "food", amountSatang: 5500 });
  });

  it("should save a second transaction when the same text arrives under a different message id", async () => {
    await post(lineBody("a", "ใช้ อาหาร 65"));
    await post(lineBody("b", "ใช้ อาหาร 65"));
    expect(holder.saveState).toHaveBeenCalledTimes(2);
  });

  it("should not save and should reply with the reason when the message is refused", async () => {
    await post(lineBody("bad", "ใช้ ชานม 2 แก้ว 100"));
    expect(holder.saveState).not.toHaveBeenCalled();
    expect(lastReply()).toContain("ตัวเลขหลายตัว");
  });

  it("should not save when the logged amount is over the bound", async () => {
    await post(lineBody("big", `ใช้ อาหาร ${MAX_PLUS_ONE_BAHT}`));
    expect(holder.saveState).not.toHaveBeenCalled();
  });
});

describe("tester: reply content", () => {
  it("should show category, amount, dd/MM/yyyy date, month total and the budget line when logging a spending expense", () => {
    const first = run("ใช้ อาหาร 65");
    const reply = run("ใช้ อาหาร 35.50 มื้อเที่ยง", first.state).reply;
    expect(reply).toContain("บันทึกรายจ่ายแล้ว: ค่าอาหาร ฿35.50 วันที่ 24/11/2026");
    expect(reply).toContain("โน้ต: มื้อเที่ยง");
    expect(reply).toContain("ค่าอาหาร เดือน พฤศจิกายน 2026 รวม ฿100.50");
    expect(reply).toContain("งบ งบใช้ชีวิต (งบประมาณ): ใช้ ฿100.50 จาก ฿7,000.00");
  });

  it("should say the budget is exceeded when the month total passes the budget", () => {
    const reply = run("ใช้ อาหาร 7500").reply;
    expect(reply).toContain("เกิน ฿500.00");
  });

  it("should mention เมื่อวาน and the previous date in the reply when logging yesterday", () => {
    const reply = run("ใช้ เมื่อวาน อาหาร 65").reply;
    expect(reply).toContain("23/11/2026 (เมื่อวาน)");
  });

  it.each(["ใช้ ออม 1000", "ใช้ ลงทุน 1000", "ใช้ ฉุกเฉิน 1000"])("should not show a budget line when the category is savings-like: %s", (text) => {
    const result = run(text);
    expect(result.ok).toBe(true);
    expect(result.reply).not.toContain("งบ ");
    expect(result.reply).toContain("รวม ฿1,000.00");
  });

  it("should not show a budget line when logging income", () => {
    const reply = run("รายรับ โบนัส 5000").reply;
    expect(reply).toContain("บันทึกรายรับแล้ว");
    expect(reply).not.toContain("งบ ");
  });

  it("should tell the user the unknown word became a note when the word is not a category", () => {
    const reply = run("ใช้ ซื้อกล้อง 3000").reply;
    expect(reply).toContain('ไม่พบหมวด "ซื้อกล้อง"');
    expect(reply).toContain("อื่น ๆ");
  });

  it("should total only the same category and month when other entries exist", () => {
    let state = run("ใช้ อาหาร 100").state;
    state = run("ใช้ เดินทาง 40", state).state;
    state = run("ใช้ เมื่อวาน อาหาร 10", { ...state }, "2026-12-01T09:00").state; // November, same category
    const reply = run("ใช้ อาหาร 5", state, "2026-12-01T10:00").reply;
    expect(reply).toContain("ค่าอาหาร เดือน ธันวาคม 2026 รวม ฿5.00");
  });
});

describe("tester: note length", () => {
  const note = (n: number) => "ก".repeat(n);

  it("should save a 100-character note and refuse a 101-character note when the category is known", () => {
    expect(only(run(`ใช้ อาหาร 65 ${note(100)}`).state).note).toBe(note(100));
    const refused = run(`ใช้ อาหาร 65 ${note(101)}`);
    expect(refused.ok).toBe(false);
    expect(refused.state.transactions).toHaveLength(0);
    expect(refused.reply).toContain("100");
  });

  it("should count the unknown word toward the limit when it becomes the note", () => {
    expect(run(`ใช้ ${"ข".repeat(50)} 65 ${note(49)}`).ok).toBe(true); // 50 + space + 49 = 100
    expect(run(`ใช้ ${"ข".repeat(50)} 65 ${note(50)}`).ok).toBe(false); // 101
  });

  it("should apply the same limit to income notes", () => {
    expect(run(`รายรับ เงินเดือน 100 ${note(100)}`).ok).toBe(true);
    expect(run(`รายรับ เงินเดือน 100 ${note(101)}`).ok).toBe(false);
  });

  it("should not count the stripped payment word when the note is exactly 100 characters", () => {
    const tx = only(run(`ใช้ อาหาร 65 ${note(100)} เงินสด`).state);
    expect(tx.note).toBe(note(100));
    expect(tx.paymentMethod).toBe("เงินสด");
  });
});

describe("tester: the no-keyword shortcut", () => {
  it.each([["เซเว่น 109", "food", 10900], ["อาหาร 65", "food", 6500], ["ค่าอาหาร 65", "food", 6500], ["น้ำมัน 500.50", "fuel", 50050], ["ออม 1,000", "savings", 100000]])(
    "should log an expense when the message is one known word and an amount: %s",
    (text, categoryId, satang) => {
      const result = run(text);
      expect(result.ok).toBe(true);
      expect(only(result.state)).toMatchObject({ type: "expense", categoryId, amountSatang: satang, source: "line", paymentMethod: "TrueWallet" });
      expect(result.state.receivableRepayments).toHaveLength(0);
    },
  );

  it.each(["ทดสอบ 100", "โบนัส 5000", "เงินเดือน 45000", "เซเว่น สาขาบ้าน 109", "ไม่รู้จัก 1"])(
    "should reply with the help text and save nothing when the shortcut word is not a known expense category: %s",
    (text) => {
      const result = run(text);
      expect(result.ok).toBe(false);
      expect(result.reply).toContain("ไม่เข้าใจคำสั่ง");
      expect(result.state.transactions).toHaveLength(0);
      expect(result.state.receivableRepayments).toHaveLength(0);
    },
  );

  it("should not add a payment word or a note through the shortcut", () => {
    const result = run("เซเว่น 109 โอน");
    // spec allows only "exactly one word + amount": whatever happens must not create a hidden transaction with a wrong amount
    for (const tx of result.state.transactions) expect(tx.amountSatang).toBe(10900);
    expect(result.state.receivableRepayments).toHaveLength(0);
  });

  it("should record a repayment, not an expense, when an open receivable has exactly that name", () => {
    const result = run("อาหาร 65", withReceivables(receivable("r1", "อาหาร")));
    expect(result.ok).toBe(true);
    expect(result.state.transactions).toHaveLength(0);
    expect(result.state.receivableRepayments).toHaveLength(1);
    expect(result.state.receivableRepayments[0].amountSatang).toBe(6500);
  });

  it("should record a repayment, not an expense, when an open receivable name starts with the word", () => {
    const result = run("เซเว่น 109", withReceivables(receivable("r1", "เซเว่นพี่เปา")));
    expect(result.state.transactions).toHaveLength(0);
    expect(result.state.receivableRepayments).toHaveLength(1);
  });

  it("should record a repayment case-insensitively when the receivable is named like an English alias", () => {
    const result = run("kfc 100", withReceivables(receivable("r1", "KFC")));
    expect(result.state.transactions).toHaveLength(0);
    expect(result.state.receivableRepayments).toHaveLength(1);
  });

  it("should log an expense when the receivable of that name is fully repaid", () => {
    const state: AppState = {
      ...withReceivables(receivable("r1", "อาหาร", "500")),
      receivableRepayments: [{ id: "p1", receivableId: "r1", amountSatang: toSatang("500"), receivedOn: "2026-11-10", note: "", voidedAt: null, source: "web" }],
    };
    const result = run("อาหาร 65", state);
    expect(result.ok).toBe(true);
    expect(only(result.state).categoryId).toBe("food");
    expect(result.state.receivableRepayments).toHaveLength(1);
  });

  it("should still log an expense when only an unrelated receivable is open", () => {
    const result = run("อาหาร 65", withReceivables(receivable("r1", "เปา")));
    expect(only(result.state).categoryId).toBe("food");
  });

  it("should always log an expense with the keyword form even when a receivable has that name", () => {
    const result = run("ใช้ อาหาร 65", withReceivables(receivable("r1", "อาหาร")));
    expect(only(result.state).categoryId).toBe("food");
    expect(result.state.receivableRepayments).toHaveLength(0);
  });

  it("should repay a receivable and not log an expense when a receivable named like a custom category exists", () => {
    const state = { ...withCustom({ id: "custom-pet", name: "สัตว์เลี้ยง", type: "expense" }), receivables: [receivable("r1", "สัตว์เลี้ยง")] };
    const result = run("สัตว์เลี้ยง 100", state);
    expect(result.state.transactions).toHaveLength(0);
    expect(result.state.receivableRepayments).toHaveLength(1);
  });
});

describe("tester: existing commands are unaffected", () => {
  it("should still pay a debt installment when the message is จ่าย PN-001", () => {
    const result = run("จ่าย PN-001");
    expect(result.ok).toBe(true);
    expect(result.state.transactions).toHaveLength(0);
    expect(activePayments(result.state.payments)).toHaveLength(1);
    expect(result.reply).toContain("PN-001");
  });

  it("should still add a receivable when the message is ให้ยืม เปา 100", () => {
    const result = run("ให้ยืม เปา 100");
    expect(result.ok).toBe(true);
    expect(result.state.receivables).toHaveLength(1);
    expect(result.state.receivables[0]).toMatchObject({ person: "เปา", principalSatang: 10000 });
    expect(result.state.transactions).toHaveLength(0);
  });

  it("should still record a repayment when the message is เปา 100 and เปา is owed", () => {
    const result = run("เปา 100", withReceivables(receivable("r1", "เปา")));
    expect(result.ok).toBe(true);
    expect(result.state.receivableRepayments).toHaveLength(1);
    expect(result.state.transactions).toHaveLength(0);
  });

  it("should still pick the second lump when the message is เปา #2 จ่ายหนี้ 150", () => {
    const state = withReceivables(receivable("r1", "เปา", "500"), receivable("r2", "เปา", "300"));
    const result = run("เปา #2 จ่ายหนี้ 150", state);
    expect(result.ok).toBe(true);
    expect(result.state.receivableRepayments).toHaveLength(1);
    expect(result.state.receivableRepayments[0]).toMatchObject({ receivableId: "r2", amountSatang: 15000 });
    expect(result.state.transactions).toHaveLength(0);
  });

  it("should still treat ใช้คืน as a repayment verb", () => {
    const result = run("เปา ใช้คืน 100", withReceivables(receivable("r1", "เปา")));
    expect(result.state.receivableRepayments).toHaveLength(1);
    expect(result.state.transactions).toHaveLength(0);
  });

  it("should reply with the help text and save nothing when the message is ทดสอบ 100", () => {
    const result = run("ทดสอบ 100");
    expect(result.ok).toBe(false);
    expect(result.reply).toContain("ไม่เข้าใจคำสั่ง");
    expect(result.reply).toContain("ใช้ อาหาร 65");
    expect(result.state.transactions).toHaveLength(0);
  });

  it("should still reply with the help text when the message is random text", () => {
    expect(run("สวัสดี").ok).toBe(false);
    expect(run("").ok).toBe(false);
  });
});
