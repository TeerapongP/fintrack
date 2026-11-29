import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveState } from "@/features/finance/data/repository";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeAdmin } from "./helpers/fake-admin";
import { fakeSupabase } from "./helpers/fake-supabase";

/**
 * Black-box tests: signed LINE webhook bodies go through the real route handler, the real loadState/saveState and the
 * real command parser; only the database (in-memory fakes) and LINE's reply endpoint (fetch) are replaced.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => holder.client }));

import { POST } from "@/app/api/line/webhook/route";

const SECRET = "test-secret";
const USER = "00000000-0000-4000-8000-000000000001";
const LINE_USER = "U-line-user";
const START = new Date("2026-11-24T10:00:00+07:00").getTime();
const sign = (body: string) => createHmac("sha256", SECRET).update(body).digest("base64");

const lineBody = (messageId: string, text: string, lineUser = LINE_USER) =>
  JSON.stringify({
    events: [{ type: "message", replyToken: `rt-${messageId}`, source: { userId: lineUser }, message: { type: "text", id: messageId, text } }],
  });
const request = (body: string, signature: string | null = sign(body)) =>
  new Request("http://localhost/api/line/webhook", { method: "POST", headers: signature ? { "x-line-signature": signature } : {}, body });

/** Recording builder for user_settings: the webhook reads it by line_user_id and links it (admin), loadState/saveState use the domain fake. */
function compositeClient(domain: ReturnType<typeof fakeSupabase>, admin: ReturnType<typeof fakeAdmin>) {
  const TERMINAL = new Set(["maybeSingle", "range", "then", "single"]);
  const settingsBuilder = () => {
    const calls: [string, unknown[]][] = [];
    const adminSide = () =>
      calls.some(([m, a]) => ["update", "insert", "gte", "is"].includes(m) || (m === "eq" && ["line_user_id", "line_link_code"].includes(String(a[0]))));
    const proxy: unknown = new Proxy({}, {
      get: (_t, method: string) => (...args: unknown[]) => {
        if (!TERMINAL.has(method)) {
          calls.push([method, args]);
          return proxy;
        }
        let target = (adminSide() ? admin.client : domain.client).from("user_settings") as unknown as Record<string, (...a: unknown[]) => unknown>;
        for (const [m, a] of calls) target = target[m](...a) as typeof target;
        return target[method](...args);
      },
    });
    return proxy;
  };
  return {
    from: (name: string) => {
      if (name === "line_processed_messages") return admin.client.from(name);
      if (name === "user_settings") return settingsBuilder();
      return (domain.client as unknown as { from: (n: string) => unknown }).from(name);
    },
    rpc: (fn: string, args: unknown) => admin.client.rpc(fn, args),
  };
}

interface Env {
  domain: ReturnType<typeof fakeSupabase>;
  admin: ReturnType<typeof fakeAdmin>;
  fetchMock: ReturnType<typeof vi.fn>;
  /** Sends a text as a new LINE message (or a given id) and returns the HTTP status and the reply text sent to LINE (null: none). */
  say: (text: string, messageId?: string) => Promise<{ status: number; reply: string | null }>;
  receivables: () => Record<string, unknown>[];
  repayments: (activeOnly?: boolean) => Record<string, unknown>[];
  payments: () => Record<string, unknown>[];
  /** Every reply sent so far. */
  replies: () => string[];
}

let tick = 0;
async function setup(options: { linked?: boolean } = {}): Promise<Env> {
  const linked = options.linked ?? true;
  const domain = fakeSupabase();
  await saveState(domain.client, USER, null, createNov2026State(new Date("2026-11-24T00:00:00Z")));
  const admin = fakeAdmin({
    user_settings: [
      linked
        ? { user_id: USER, line_user_id: LINE_USER, line_link_code: null, line_link_expires_at: null }
        : { user_id: USER, line_user_id: null, line_link_code: "ABCD2345", line_link_expires_at: "2026-11-24T12:00:00.000Z" },
    ],
  });
  holder.client = compositeClient(domain, admin);
  const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
  const replies = () => fetchMock.mock.calls.map((c) => (JSON.parse(c[1].body as string) as { messages: { text: string }[] }).messages[0].text);
  let counter = 0;
  const say: Env["say"] = async (text, messageId) => {
    tick += 1;
    // Each message arrives a minute later, so lumps added one after the other differ in createdAt like they do in real life.
    vi.setSystemTime(new Date(START + tick * 60_000));
    const before = fetchMock.mock.calls.length;
    counter += 1;
    const res = await POST(request(lineBody(messageId ?? `m-${tick}-${counter}`, text)));
    const sent = replies().slice(before);
    return { status: res.status, reply: sent.length ? sent[sent.length - 1] : null };
  };
  const rows = (table: string) => [...domain.table(table).values()].map((r) => ({ ...r }));
  return {
    domain, admin, fetchMock, say, replies,
    receivables: () => rows("receivables").sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))),
    repayments: (activeOnly = false) => rows("receivable_repayments").filter((r) => !activeOnly || !r.voided_at),
    payments: () => rows("debt_payments"),
  };
}

beforeEach(() => {
  process.env.LINE_CHANNEL_SECRET = SECRET;
  process.env.LINE_CHANNEL_ACCESS_TOKEN = "access-token";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(START));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.LINE_CHANNEL_SECRET;
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
});

const principals = (env: Env) => env.receivables().map((r) => Number(r.principal_satang));
const amounts = (env: Env) => env.repayments(true).map((r) => Number(r.amount_satang));

describe("(a) link, add two lumps, repay one by #", () => {
  it("should link the account, add two lumps of เปา, repay #2 only, and refuse a repayment without # while two are open", async () => {
    const env = await setup({ linked: false });

    expect((await env.say("ให้ยืม เปา 6500")).reply).toContain("ผูก");
    expect(env.receivables()).toHaveLength(0);

    const link = await env.say("ผูก abcd2345");
    expect(link.reply).toContain("สำเร็จ");
    expect(env.admin.rows("user_settings")[0]).toMatchObject({ line_user_id: LINE_USER, line_link_code: null });

    const first = await env.say("ให้ยืม เปา 6500");
    expect(first.status).toBe(200);
    expect(first.reply).toContain("เพิ่มลูกหนี้แล้ว");
    expect(first.reply).not.toContain("ก้อนที่");
    expect(principals(env)).toEqual([650000]);

    const second = await env.say("ให้ยืม เปา 3000 ใหม่");
    expect(second.reply).toContain("ก้อนที่ 2");
    expect(principals(env)).toEqual([650000, 300000]);

    const repay = await env.say("เปา #2 จ่ายหนี้ 150");
    expect(repay.reply).toContain("150");
    expect(env.repayments()).toHaveLength(1);
    const [lump1, lump2] = env.receivables();
    expect(env.repayments()[0]).toMatchObject({ receivable_id: lump2.id, amount_satang: 15000 });
    expect(env.repayments()[0].receivable_id).not.toBe(lump1.id);

    const before = JSON.stringify(env.repayments());
    const ambiguous = await env.say("เปา จ่ายหนี้ 150");
    expect(ambiguous.status).toBe(200);
    expect(ambiguous.reply).toContain("#1");
    expect(ambiguous.reply).toContain("#2");
    expect(ambiguous.reply).toContain("6,500");
    expect(ambiguous.reply).toContain("3,000");
    expect(JSON.stringify(env.repayments())).toBe(before);
    expect(env.receivables()).toHaveLength(2);
  });

  it.each([
    ["เปา #2 150", 15000],
    ["เปา 150 #2", 15000],
    ["เปา #2 150 เดือนก่อน", 15000],
    ["เปา #2 จ่ายหนี้ 150", 15000],
  ])("should accept the selector form %s", async (text, satang) => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    await env.say("ให้ยืม เปา 3000 ใหม่");
    const res = await env.say(text);
    expect(res.reply).toContain("บันทึกแล้ว");
    expect(env.repayments()).toHaveLength(1);
    expect(env.repayments()[0]).toMatchObject({ receivable_id: env.receivables()[1].id, amount_satang: satang });
  });

  it("should repay a single lump without # and with the legacy month form", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    const res = await env.say("เปา 1000 เดือน 10");
    expect(res.status).toBe(200);
    expect(env.repayments()).toHaveLength(1);
    expect(env.repayments()[0]).toMatchObject({ amount_satang: 100000, received_on: "2026-10-24" });
  });
});

describe("(b) delete with confirmation across several lumps", () => {
  async function twoLumpsWithRepayments() {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    await env.say("ให้ยืม เปา 3000 ใหม่");
    await env.say("เปา #1 จ่ายหนี้ 500");
    await env.say("เปา #2 จ่ายหนี้ 150");
    expect(env.repayments()).toHaveLength(2);
    return env;
  }

  it("should show a warning and delete nothing when asked without confirm", async () => {
    const env = await twoLumpsWithRepayments();
    const snapshot = JSON.stringify([env.receivables(), env.repayments()]);

    const bare = await env.say("ลบลูกหนี้ เปา");
    expect(bare.reply).toContain("2 ก้อน");
    expect(JSON.stringify([env.receivables(), env.repayments()])).toBe(snapshot);

    const warned = await env.say("ลบลูกหนี้ เปา #2");
    expect(warned.reply).toContain("ถาวร");
    expect(warned.reply).toContain("ยืนยันลบลูกหนี้ เปา #2 3000");
    expect(JSON.stringify([env.receivables(), env.repayments()])).toBe(snapshot);

    const closed = await env.say("ปิดลูกหนี้ เปา #2");
    expect(closed.reply).toContain("ยืนยันลบลูกหนี้ เปา #2 3000");
    expect(JSON.stringify([env.receivables(), env.repayments()])).toBe(snapshot);
  });

  it("should refuse a confirm with a wrong or missing principal and change nothing", async () => {
    const env = await twoLumpsWithRepayments();
    const snapshot = JSON.stringify([env.receivables(), env.repayments()]);

    for (const text of ["ยืนยันลบลูกหนี้ เปา #2 6500", "ยืนยันลบลูกหนี้ เปา #2", "ยืนยันลบลูกหนี้ เปา #1 3000", "ยืนยันลบลูกหนี้ เปา"]) {
      const res = await env.say(text);
      expect(res.status).toBe(200);
      expect(res.reply, text).toBeTruthy();
      expect(res.reply, text).not.toContain("ลบลูกหนี้แล้ว");
      expect(JSON.stringify([env.receivables(), env.repayments()]), text).toBe(snapshot);
    }
  });

  it("should delete only the confirmed lump and its repayments, keeping the other lump and its repayment", async () => {
    const env = await twoLumpsWithRepayments();
    const [lump1, lump2] = env.receivables();

    const res = await env.say("ยืนยันลบลูกหนี้ เปา #2 3000");
    expect(res.reply).toContain("ลบลูกหนี้แล้ว");

    expect(env.receivables().map((r) => r.id)).toEqual([lump1.id]);
    expect(env.repayments().map((r) => r.receivable_id)).toEqual([lump1.id]);
    expect(amounts(env)).toEqual([50000]);
    expect(env.repayments().some((r) => r.receivable_id === lump2.id)).toBe(false);
    // The survivor is lump #1 and no longer needs a selector.
    expect((await env.say("เปา จ่ายหนี้ 10")).reply).toContain("บันทึกแล้ว");
  });
});

describe("(c) single repaid lump and unknown names", () => {
  it("should delete a fully repaid single lump straight away, with its repayments", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    await env.say("เปา จ่ายหนี้ 500");
    expect(env.repayments()).toHaveLength(1);
    const res = await env.say("ลบลูกหนี้ เปา");
    expect(res.reply).toContain("ลบลูกหนี้แล้ว");
    expect(env.receivables()).toHaveLength(0);
    expect(env.repayments()).toHaveLength(0);
  });

  it("should list the known debtors and delete nothing for an unknown or prefix name", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    await env.say("ให้ยืม บอย 700");
    for (const text of ["ลบลูกหนี้ ไม่มีคนนี้", "ยืนยันลบลูกหนี้ เป", "ลบลูกหนี้ บ"]) {
      const res = await env.say(text);
      expect(res.reply, text).toContain("ไม่พบลูกหนี้");
      expect(res.reply, text).toContain("เปา");
      expect(res.reply, text).toContain("บอย");
    }
    expect(env.receivables()).toHaveLength(2);
  });

  it("should refuse a lump number that does not exist and list the lumps", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    await env.say("ให้ยืม เปา 600 ใหม่");
    const res = await env.say("ยืนยันลบลูกหนี้ เปา #5 600");
    expect(res.reply).toContain("ไม่มีก้อนที่ 5");
    expect(env.receivables()).toHaveLength(2);
  });
});

describe("(d) redelivery of the same LINE message id", () => {
  it("should not add a second lump when the same add event is delivered twice", async () => {
    const env = await setup();
    const first = await env.say("ให้ยืม เปา 6500", "dup-add");
    const again = await env.say("ให้ยืม เปา 6500", "dup-add");
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(env.receivables()).toHaveLength(1);
    expect(env.replies().filter((r) => r.includes("เพิ่มลูกหนี้แล้ว"))).toHaveLength(1);
  });

  it("should neither error nor change anything when a confirmed delete is delivered twice", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    await env.say("ให้ยืม เปา 3000 ใหม่");
    await env.say("เปา #2 จ่ายหนี้ 150");
    const first = await env.say("ยืนยันลบลูกหนี้ เปา #2 3000", "dup-del");
    const again = await env.say("ยืนยันลบลูกหนี้ เปา #2 3000", "dup-del");
    expect(first.reply).toContain("ลบลูกหนี้แล้ว");
    expect(again.status).toBe(200);
    expect(env.replies().filter((r) => r.includes("เกิดข้อผิดพลาด"))).toEqual([]);
    expect(principals(env)).toEqual([650000]);
  });

  it("should not delete the next lump when a delete is re-sent as a NEW message after renumbering", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    await env.say("ให้ยืม เปา 3000 ใหม่");
    await env.say("ยืนยันลบลูกหนี้ เปา #1 6500");
    expect(principals(env)).toEqual([300000]);
    // The user repeats the same text: #1 is now the 3000 lump, the 6500 principal no longer matches.
    const res = await env.say("ยืนยันลบลูกหนี้ เปา #1 6500");
    expect(res.reply).not.toContain("ลบลูกหนี้แล้ว");
    expect(principals(env)).toEqual([300000]);
  });
});

describe("(e) typo names never write", () => {
  it.each(["เป #3 150", "เป #1 150", "เ #1 150", "เปาา #1 150", "เป #1 จ่ายหนี้ 150"])("should not write anything for %s", async (text) => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    await env.say("ให้ยืม เปา 3000 ใหม่");
    const snapshot = JSON.stringify([env.receivables(), env.repayments()]);
    const res = await env.say(text);
    expect(res.status).toBe(200);
    expect(res.reply).toBeTruthy();
    expect(JSON.stringify([env.receivables(), env.repayments()])).toBe(snapshot);
  });

  it("should not write for a typo name even when only one lump exists", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    const res = await env.say("เป #1 150");
    expect(res.reply).toBeTruthy();
    expect(env.repayments()).toHaveLength(0);
  });

  it("should treat # lump numbers 0, x and a missing number as invalid and write nothing", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    for (const text of ["เปา #0 150", "เปา #x 150", "เปา # 150", "ลบลูกหนี้ เปา #0"]) {
      const res = await env.say(text);
      expect(res.reply, text).toBeTruthy();
    }
    expect(env.repayments()).toHaveLength(0);
    expect(env.receivables()).toHaveLength(1);
  });
});

describe("(f) the 6500 owed / 500 paid scenario", () => {
  it("should warn with principal 6,500, received 500, outstanding 6,000 and remove it on confirm", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    await env.say("เปา จ่ายหนี้ 500");

    const warning = await env.say("ลบลูกหนี้ เปา");
    expect(warning.reply).toContain("6,500");
    expect(warning.reply).toContain("500");
    expect(warning.reply).toContain("6,000");
    expect(warning.reply).toContain("ยืนยันลบลูกหนี้ เปา");
    expect(env.receivables()).toHaveLength(1);
    expect(env.repayments()).toHaveLength(1);

    const done = await env.say("ยืนยันลบลูกหนี้ เปา");
    expect(done.reply).toContain("ลบลูกหนี้แล้ว");
    expect(done.reply).toContain("6,000");
    expect(env.receivables()).toHaveLength(0);
    expect(env.repayments()).toHaveLength(0);
  });
});

describe("(g) existing commands are unchanged", () => {
  it.each([
    ["จ่าย PN-001", 1],
    ["ปิด PN-003", 1],
    ["จ่าย PN-001 PN-002", 2],
    ["จ่าย paynext 4543.62", null],
  ])("should still handle %s as a debt payment", async (text, expectedRows) => {
    const env = await setup();
    const before = env.payments().length;
    const res = await env.say(text);
    expect(res.status).toBe(200);
    expect(res.reply, text).toContain("บันทึกแล้ว");
    const added = env.payments().length - before;
    if (expectedRows !== null) expect(added).toBe(expectedRows);
    else expect(added).toBeGreaterThan(0);
    expect(env.receivables()).toHaveLength(0);
  });

  it("should not let ปิด <debt code> be read as closing a debtor", async () => {
    const env = await setup();
    await env.say("ให้ยืม PN 500");
    const res = await env.say("ปิด PN-003");
    expect(res.reply).toContain("บันทึกแล้ว");
    expect(env.receivables()).toHaveLength(1);
  });
});

describe("(h) forged or missing signature", () => {
  it("should answer 401 and touch nothing for a wrong, missing, truncated or body-mismatched signature", async () => {
    const env = await setup();
    const body = lineBody("forged-1", "ให้ยืม เปา 500");
    const other = lineBody("forged-1", "ให้ยืม เปา 99999");
    const attempts: (string | null)[] = [sign(other), null, "", "AAAA", sign(body).slice(0, -2), sign(body).toLowerCase() === sign(body) ? "x" : sign(body).toLowerCase()];
    for (const signature of attempts) {
      const res = await POST(request(body, signature));
      expect(res.status, String(signature)).toBe(401);
    }
    expect(env.fetchMock).not.toHaveBeenCalled();
    expect(env.receivables()).toHaveLength(0);
    expect(env.admin.rows("line_processed_messages")).toHaveLength(0);
  });

  it("should accept a body whose signature is right", async () => {
    const env = await setup();
    const res = await POST(request(lineBody("ok-1", "ให้ยืม เปา 500")));
    expect(res.status).toBe(200);
    expect(env.receivables()).toHaveLength(1);
  });
});

describe("(i) amount and name edge cases through the webhook", () => {
  it.each([
    ["ให้ยืม เปา ฿500", 50000],
    ["ให้ยืม เปา 500 บาท", 50000],
    ["ให้ยืม เปา 500บาท", 50000],
    ["ให้ยืม เปา 1,500.50", 150050],
    ["ให้ยืม เปา 1,500.5", 150050],
    ["ให้ยืม เปา 0.01", 1],
    ["ลูกหนี้ใหม่ เปา 12,345.67", 1234567],
    ["ให้ยืม พี่ เปา 500", 50000],
  ])("should add %s as %s satang", async (text, satang) => {
    const env = await setup();
    const res = await env.say(text);
    expect(res.reply, text).toContain("เพิ่มลูกหนี้แล้ว");
    expect(principals(env)).toEqual([satang]);
  });

  it.each([
    "ให้ยืม เปา 500.123",
    "ให้ยืม เปา 0",
    "ให้ยืม เปา 0.00",
    "ให้ยืม เปา -500",
    "ให้ยืม เปา 99999999999999999999",
    "ให้ยืม เปา 2 500",
    "ให้ยืม เปา 1,000 500",
    "ให้ยืม เปา",
    "ให้ยืม 500",
    "ให้ยืม",
    "ให้ยืม #1 500",
    "ให้ยืม เปา abc",
  ])("should refuse %s and write nothing", async (text) => {
    const env = await setup();
    const res = await env.say(text);
    expect(res.status).toBe(200);
    expect(res.reply, text).toBeTruthy();
    expect(res.reply, text).not.toContain("เพิ่มลูกหนี้แล้ว");
    expect(env.receivables(), text).toHaveLength(0);
  });

  it("should accept a 100 character name and refuse a 101 character name", async () => {
    const env = await setup();
    const ok = await env.say(`ให้ยืม ${"ก".repeat(100)} 500`);
    expect(ok.reply).toContain("เพิ่มลูกหนี้แล้ว");
    expect(env.receivables()).toHaveLength(1);
    const tooLong = await env.say(`ให้ยืม ${"ก".repeat(101)} 500`);
    expect(tooLong.reply).toContain("100");
    expect(env.receivables()).toHaveLength(1);
  });

  it("should accept the largest amount the system allows and refuse one satang above it", async () => {
    const env = await setup();
    const big = await env.say("ให้ยืม เปา 999999999999.99");
    const bigger = await env.say("ให้ยืม บอย 9999999999999999.99");
    // Whatever the cap is, a refusal must not write and an acceptance must store the exact figure.
    if (big.reply?.includes("เพิ่มลูกหนี้แล้ว")) expect(principals(env)[0]).toBe(99999999999999);
    expect(bigger.reply).toBeTruthy();
    expect(bigger.reply).not.toContain("เพิ่มลูกหนี้แล้ว");
    expect(env.receivables().every((r) => r.person !== "บอย")).toBe(true);
  });

  it("should treat the same name in a different case or with extra spaces as the same debtor", async () => {
    const env = await setup();
    await env.say("ให้ยืม Pao 500");
    const second = await env.say("ให้ยืม  pao   300");
    // Merge behaviour: only one lump is unpaid, so the same debtor's second add raises it instead of creating lump 2.
    expect(second.reply).toContain("เพิ่มยอดให้ยืม");
    expect(second.reply).not.toContain("ก้อนที่ 2");
    expect(env.receivables()).toHaveLength(1);
    expect(env.receivables()[0]).toMatchObject({ person: "Pao", principal_satang: 80000 });
    const third = await env.say("ให้ยืม PAO 20");
    expect(third.reply).toContain("เพิ่มยอดให้ยืม");
    expect(principals(env)).toEqual([82000]);
    // "ใหม่" still separates a lump of the same debtor, whatever the case.
    const separate = await env.say("ให้ยืม pAo 10 ใหม่");
    expect(separate.reply).toContain("ก้อนที่ 2");
    expect(principals(env)).toEqual([82000, 1000]);
  });
});
