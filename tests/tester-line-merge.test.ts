import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadState, saveState } from "@/features/finance/data/repository";
import { lumpNumber } from "@/features/finance/domain/receivables";
import { CLAIM_STALE_MS } from "@/features/line/webhook-utils";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeAdmin } from "./helpers/fake-admin";
import { fakeSupabase } from "./helpers/fake-supabase";

/**
 * Merge-on-lend behaviour. Black-box tests: signed LINE webhook bodies go through the real route handler, the real loadState/saveState and the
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
  /** The state the web loads for the user (real loadState). */
  webState: () => ReturnType<typeof loadState>;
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
    webState: () => loadState(domain.client, USER),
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
const snapshot = (env: Env) => JSON.stringify([env.receivables(), env.repayments()]);
const addedOk = (reply: string | null) => (reply ?? "").includes("เพิ่มลูกหนี้แล้ว");
const merged = (reply: string | null) => (reply ?? "").includes("เพิ่มยอดให้ยืม");
/** The #n the web shows for each receivable row, in row (createdAt) order. */
async function webNumbers(env: Env) {
  const web = (await env.webState())!;
  return env.receivables().map((row) => lumpNumber(web, web.receivables.find((r) => r.id === row.id)!));
}
/** The "ก้อนที่ N" / "#N" numbers a reply mentions. */
const numbersIn = (reply: string | null) => [...(reply ?? "").matchAll(/#(\d+)/g)].map((m) => Number(m[1]));

describe("(a) a plain add merges into the single unpaid lump", () => {
  it("should keep ONE receivable, raise its principal to 800, keep the original dates and say so in the reply", async () => {
    const env = await setup();
    const first = await env.say("ให้ยืม เปา 500");
    expect(addedOk(first.reply)).toBe(true);
    const original = { ...env.receivables()[0] };
    const second = await env.say("ให้ยืม เปา 300");

    expect(second.status).toBe(200);
    expect(env.receivables()).toHaveLength(1);
    const row = env.receivables()[0];
    expect(row.principal_satang).toBe(80000);
    expect(row.lent_on).toBe(original.lent_on);
    expect(row.created_at).toBe(original.created_at);
    expect(row.id).toBe(original.id);
    expect(row.person).toBe("เปา");

    expect(second.reply).toContain("เพิ่มยอดให้ยืม");
    expect(second.reply).toContain("ก้อนเดิม");
    expect(second.reply).toContain("800");
    expect(second.reply).toContain("500");
    expect(second.reply).toContain("300");
    // received and outstanding of the merged lump are part of the reply (nothing received yet)
    expect(second.reply).toContain("ได้คืนแล้ว ฿0.00 ค้าง ฿800.00");
    expect(second.reply).not.toContain("เพิ่มลูกหนี้แล้ว");
    expect(second.reply).not.toContain("ก้อนที่ 2");
  });
});

describe("(b) merging after a repayment keeps the history", () => {
  it("should give principal 600, outstanding 400 and the repayment untouched after 500 - 200 + 100", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    await env.say("เปา จ่ายหนี้ 200");
    const repaymentBefore = JSON.stringify(env.repayments());
    const res = await env.say("ให้ยืม เปา 100");

    expect(merged(res.reply)).toBe(true);
    expect(env.receivables()).toHaveLength(1);
    expect(principals(env)).toEqual([60000]);
    expect(JSON.stringify(env.repayments())).toBe(repaymentBefore);
    expect(amounts(env)).toEqual([20000]);
    const web = (await env.webState())!;
    const sums = web.receivableRepayments.filter((r) => !r.voidedAt).reduce((t, r) => t + r.amountSatang, 0);
    expect(web.receivables[0].principalSatang - sums).toBe(40000);
    expect(res.reply).toContain("600");
    expect(res.reply).toContain("200");
    expect(res.reply).toContain("400");
  });
});

describe("(c) ใหม่ forces a second lump, then a plain add refuses", () => {
  it("should number the forced lump #2, then refuse a plain add and list both lumps with #n and write nothing", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    const forced = await env.say("ให้ยืม เปา 300 ใหม่");
    expect(forced.reply).toContain("เพิ่มลูกหนี้แล้ว");
    expect(forced.reply).toContain("ก้อนที่ 2");
    expect(principals(env)).toEqual([50000, 30000]);
    expect(await webNumbers(env)).toEqual([1, 2]);

    const before = snapshot(env);
    const refused = await env.say("ให้ยืม เปา 100");
    expect(refused.status).toBe(200);
    expect(refused.reply).not.toContain("เพิ่มลูกหนี้แล้ว");
    expect(merged(refused.reply)).toBe(false);
    expect(refused.reply).toContain("#1");
    expect(refused.reply).toContain("#2");
    expect(refused.reply).toContain("500");
    expect(refused.reply).toContain("300");
    expect(snapshot(env)).toBe(before);
  });
});

describe("(d) the #n selector", () => {
  it("should add to lump 2 only, refuse #1 once it is repaid, refuse #3 and never write for a prefix typo", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    await env.say("ให้ยืม เปา 300 ใหม่");

    const two = await env.say("ให้ยืม เปา #2 50");
    expect(merged(two.reply)).toBe(true);
    expect(two.reply).toContain("#2");
    expect(principals(env)).toEqual([50000, 35000]);

    // typo / nonexistent
    let before = snapshot(env);
    for (const text of ["ให้ยืม เป #1 50", "ให้ยืม เป #2 50", "ให้ยืม เปาา #1 50", "ให้ยืม เปา #3 50", "ให้ยืม เปา #0 50"]) {
      const res = await env.say(text);
      expect(res.status, text).toBe(200);
      expect(res.reply, text).toBeTruthy();
      expect(merged(res.reply), text).toBe(false);
      // "เป #1" is a different NAME with no unpaid lump: that is a "lump of an unknown debtor" refusal, never a write
      expect(snapshot(env), text).toBe(before);
    }
    const noThree = await env.say("ให้ยืม เปา #3 50");
    expect(noThree.reply).toContain("ไม่มีก้อนที่ 3");

    // repaid lump #1
    await env.say("เปา #1 จ่ายหนี้ 500");
    before = snapshot(env);
    const paid = await env.say("ให้ยืม เปา #1 50");
    expect(paid.reply).toContain("จ่ายครบแล้ว");
    expect(snapshot(env)).toBe(before);
    expect(principals(env)).toEqual([50000, 35000]);
  });
});

describe("(e) everything repaid: a plain add creates a new receivable", () => {
  it("should not merge into a repaid lump", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    await env.say("เปา จ่ายหนี้ 500");
    const res = await env.say("ให้ยืม เปา 200");
    expect(res.reply).toContain("เพิ่มลูกหนี้แล้ว");
    expect(res.reply).toContain("ก้อนที่ 2");
    expect(principals(env)).toEqual([50000, 20000]);
    // the repaid lump kept its repayment and is still principal 500 with 500 received
    expect(env.repayments(true)).toHaveLength(1);
    expect(env.repayments(true)[0].receivable_id).toBe(env.receivables()[0].id);
    // now exactly one lump is unpaid, so the next plain add merges into lump #2 (not into the repaid one)
    const again = await env.say("ให้ยืม เปา 30");
    expect(merged(again.reply)).toBe(true);
    expect(principals(env)).toEqual([50000, 23000]);
    expect(again.reply).toContain("#2");
  });

  it("should create a new receivable for a repaid single lump even when there is a mix of other names", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    await env.say("ให้ยืม บอย 700");
    await env.say("เปา จ่ายหนี้ 500");
    const res = await env.say("ให้ยืม เปา 100");
    expect(res.reply).toContain("เพิ่มลูกหนี้แล้ว");
    expect(env.receivables().filter((r) => r.person === "บอย")).toHaveLength(1);
    expect(env.receivables().filter((r) => r.person === "เปา")).toHaveLength(2);
  });
});

describe("(f) redelivery raises the principal exactly once", () => {
  it("should raise once when the same message id is delivered twice in a row", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    const first = await env.say("ให้ยืม เปา 100", "same-id");
    const again = await env.say("ให้ยืม เปา 100", "same-id");
    expect(merged(first.reply)).toBe(true);
    expect(again.status).toBe(200);
    expect(principals(env)).toEqual([60000]);
    expect(env.replies().filter((r) => r.includes("เพิ่มยอดให้ยืม"))).toHaveLength(1);
  });

  it("should not raise it again when the same id comes back after the stale window: skip or ไม่แน่ใจ, never a second raise", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    await env.say("ให้ยืม เปา 100", "stale-id");
    expect(principals(env)).toEqual([60000]);
    // jump the fake clock well past the stale window, then redeliver the same id
    vi.setSystemTime(new Date(START + 10_000 * 60_000 + CLAIM_STALE_MS + 5_000));
    const before = env.replies().length;
    const res = await POST(request(lineBody("stale-id", "ให้ยืม เปา 100")));
    expect(res.status).toBe(200);
    expect(principals(env)).toEqual([60000]);
    const extra = env.replies().slice(before);
    expect(extra.length).toBeLessThanOrEqual(1);
    for (const text of extra) {
      expect(text).not.toContain("เพิ่มยอดให้ยืม");
      expect(text).toContain("ไม่แน่ใจ");
    }
    // a genuinely new message id is a new command
    await env.say("ให้ยืม เปา 100", "fresh-id");
    expect(principals(env)).toEqual([70000]);
  });
});

describe("(g) limits and names", () => {
  it("should refuse an add that would push the principal over MAX_SATANG and change nothing", async () => {
    const env = await setup();
    // MAX_SATANG = 9,007,199,254,740,991 satang = 90,071,992,547,409.91 baht
    const first = await env.say("ให้ยืม เปา 90071992547409.90");
    expect(addedOk(first.reply), first.reply ?? "").toBe(true);
    expect(principals(env)).toEqual([9007199254740990]);
    const before = snapshot(env);
    const over = await env.say("ให้ยืม เปา 0.02");
    expect(over.status).toBe(200);
    expect(merged(over.reply)).toBe(false);
    expect(over.reply).toContain("ยังไม่ได้เพิ่มยอด");
    expect(snapshot(env)).toBe(before);
    // exactly up to the ceiling is still allowed
    const edge = await env.say("ให้ยืม เปา 0.01");
    expect(merged(edge.reply)).toBe(true);
    expect(principals(env)).toEqual([9007199254740991]);
    const beyond = await env.say("ให้ยืม เปา 0.01");
    expect(merged(beyond.reply)).toBe(false);
    expect(principals(env)).toEqual([9007199254740991]);
  });

  it.each(["ให้ยืม เปา 0", "ให้ยืม เปา -50", "ให้ยืม เปา 0.00", "ให้ยืม เปา 100.123", "ให้ยืม เปา 2 500", "ให้ยืม เปา #1 0", "ให้ยืม เปา #1 -5", "ให้ยืม เปา 50.555 ใหม่"])(
    "should refuse %s on an existing debtor without changing anything",
    async (text) => {
      const env = await setup();
      await env.say("ให้ยืม เปา 500");
      const before = snapshot(env);
      const res = await env.say(text);
      expect(res.status).toBe(200);
      expect(res.reply, text).toBeTruthy();
      expect(merged(res.reply), text).toBe(false);
      expect(addedOk(res.reply), text).toBe(false);
      expect(snapshot(env), text).toBe(before);
    },
  );

  it("should treat a person named ใหม่ as a name: add, then a second add merges", async () => {
    const env = await setup();
    const first = await env.say("ให้ยืม ใหม่ 100");
    expect(addedOk(first.reply)).toBe(true);
    expect(env.receivables()[0].person).toBe("ใหม่");
    const second = await env.say("ให้ยืม ใหม่ 50");
    expect(merged(second.reply)).toBe(true);
    expect(principals(env)).toEqual([15000]);
    // and ใหม่ as the closing token still forces a lump for that person
    const forced = await env.say("ให้ยืม ใหม่ 10 ใหม่");
    expect(forced.reply).toContain("ก้อนที่ 2");
    expect(principals(env)).toEqual([15000, 1000]);
  });

  it("should treat a 2 500 amount-looking tail on a multi-word name as refused, and a 4-word name with an amount still works", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    const before = snapshot(env);
    await env.say("ให้ยืม เปา 2 500");
    expect(snapshot(env)).toBe(before);
    const ok = await env.say("ให้ยืม พี่ เปา 500");
    expect(addedOk(ok.reply)).toBe(true);
  });
});

describe("(h) web and LINE agree on the lump numbers", () => {
  it("should show the #n the web computes in every reply after a mix of merge, ใหม่ and repaid lumps", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500"); // #1
    await env.say("ให้ยืม เปา 100"); // merge into #1
    const second = await env.say("ให้ยืม เปา 300 ใหม่"); // #2
    expect(await webNumbers(env)).toEqual([1, 2]);
    expect(second.reply).toContain("ก้อนที่ 2");
    expect(second.reply).toContain("#2 จ่ายหนี้");

    await env.say("เปา #1 จ่ายหนี้ 600"); // repay #1 fully
    const third = await env.say("ให้ยืม เปา 700 ใหม่"); // #3, #1 repaid
    expect(await webNumbers(env)).toEqual([1, 2, 3]);
    expect(third.reply).toContain("ก้อนที่ 3");

    // two unpaid (#2, #3): the refusal lists exactly the unpaid ones with the web numbers
    const refused = await env.say("ให้ยืม เปา 5");
    expect(numbersIn(refused.reply).slice(0, 2)).toEqual([2, 3]);
    const web = (await env.webState())!;
    const unpaid = web.receivables.filter((r) => r.principalSatang !== 60000);
    expect(unpaid.map((r) => lumpNumber(web, r))).toEqual([2, 3]);

    // merge into #3 by selector: the reply names #3, the DB row that grew is the web's #3
    const into3 = await env.say("ให้ยืม เปา #3 100");
    expect(into3.reply).toContain("#3");
    const grown = env.receivables().find((r) => r.principal_satang === 80000)!;
    const web2 = (await env.webState())!;
    expect(lumpNumber(web2, web2.receivables.find((r) => r.id === grown.id)!)).toBe(3);

    // after #2 is repaid, exactly one is unpaid (#3): a plain add merges into it and the reply says #3
    await env.say("เปา #2 จ่ายหนี้ 300");
    const plain = await env.say("ให้ยืม เปา 20");
    expect(merged(plain.reply)).toBe(true);
    expect(plain.reply).toContain("#3");
    expect(principals(env)).toEqual([60000, 30000, 82000]);
  });
});

describe("(i) the 6,500 / 500 delete flow with a merged lump", () => {
  it("should warn with 7,000 / 500 / 6,500 for 6,500 + 500 merged, one repayment of 500", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    const merge = await env.say("ให้ยืม เปา 500");
    expect(merged(merge.reply)).toBe(true);
    expect(principals(env)).toEqual([700000]);
    await env.say("เปา จ่ายหนี้ 500");

    const warning = await env.say("ลบลูกหนี้ เปา");
    expect(warning.reply).toContain("7,000");
    expect(warning.reply).toContain("500");
    expect(warning.reply).toContain("6,500");
    expect(warning.reply).toContain("ยืนยันลบลูกหนี้ เปา");
    expect(env.receivables()).toHaveLength(1);
    expect(env.repayments()).toHaveLength(1);

    const done = await env.say("ยืนยันลบลูกหนี้ เปา");
    expect(done.reply).toContain("ลบลูกหนี้แล้ว");
    expect(done.reply).toContain("6,500");
    expect(env.receivables()).toHaveLength(0);
    expect(env.repayments()).toHaveLength(0);
  });

  it("should bind a multi-lump confirm to the merged principal, so the pre-merge figure is refused", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    await env.say("ให้ยืม เปา 3000 ใหม่");
    await env.say("ให้ยืม เปา #1 500"); // lump 1 is now 7000
    expect(principals(env)).toEqual([700000, 300000]);
    const before = snapshot(env);
    const stale = await env.say("ยืนยันลบลูกหนี้ เปา #1 6500");
    expect(stale.reply).not.toContain("ลบลูกหนี้แล้ว");
    expect(snapshot(env)).toBe(before);
    const ok = await env.say("ยืนยันลบลูกหนี้ เปา #1 7000");
    expect(ok.reply).toContain("ลบลูกหนี้แล้ว");
    expect(principals(env)).toEqual([300000]);
  });
});

describe("(j) existing commands are unchanged", () => {
  it.each([
    ["จ่าย PN-001", 1],
    ["ปิด PN-003", 1],
    ["จ่าย paynext 4543.62", null],
  ])("should still handle %s as a debt payment", async (text, rows) => {
    const env = await setup();
    const before = env.payments().length;
    const res = await env.say(text);
    expect(res.reply).toContain("บันทึกแล้ว");
    const added = env.payments().length - before;
    if (rows !== null) expect(added).toBe(rows);
    else expect(added).toBeGreaterThan(0);
    expect(env.receivables()).toHaveLength(0);
  });

  it("should still repay with `เปา จ่ายหนี้ 150` and `เปา 1000 เดือน 10` after a merge", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 6500");
    await env.say("ให้ยืม เปา 500");
    const a = await env.say("เปา จ่ายหนี้ 150");
    expect(a.reply).toContain("บันทึกแล้ว");
    const b = await env.say("เปา 1000 เดือน 10");
    expect(b.reply).toContain("บันทึกแล้ว");
    expect(amounts(env)).toEqual([15000, 100000]);
    expect(env.repayments()[1]).toMatchObject({ received_on: "2026-10-24" });
  });
});

describe("(k) a stale web tab saving after a LINE merge must not revert the principal", () => {
  it("should keep the merged principal when the tab saves another change from its old copy", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    const tab = (await env.webState())!; // what the open tab holds
    expect(tab.receivables[0].principalSatang).toBe(50000);

    await env.say("ให้ยืม เปา 300"); // LINE merges: 800
    expect(principals(env)).toEqual([80000]);

    // the stale tab changes an unrelated setting and saves with its old copy as `before`
    await saveState(env.domain.client, USER, tab, { ...tab, settings: { ...tab.settings, minReserveSatang: 12345 } });
    expect(principals(env)).toEqual([80000]);

    // the tab with an unknown before (merge against the cloud) must not revert it either
    const { knownIdsOf } = await import("@/features/finance/data/repository");
    await saveState(env.domain.client, USER, null, { ...tab, settings: { ...tab.settings, minReserveSatang: 777 } }, knownIdsOf(tab), tab);
    expect(principals(env)).toEqual([80000]);

    // a fresh web load shows 800 and the lump keeps its original dates
    const fresh = (await env.webState())!;
    expect(fresh.receivables[0].principalSatang).toBe(80000);
    expect(fresh.receivables[0].createdAt).toBe(tab.receivables[0].createdAt);
  });

  it("should accept a repayment from the stale tab up to the merged principal", async () => {
    const env = await setup();
    await env.say("ให้ยืม เปา 500");
    const tab = (await env.webState())!;
    await env.say("ให้ยืม เปา 300");
    const rep = { id: "00000000-0000-4000-8000-0000000000b1", receivableId: tab.receivables[0].id, amountSatang: 70000, receivedOn: "2026-11-24", note: "", voidedAt: null, source: "web" as const };
    await saveState(env.domain.client, USER, tab, { ...tab, receivableRepayments: [rep] }).then(() => undefined, () => undefined);
    // 700 is above the tab's 500 but within the merged 800
    expect(env.repayments(true).map((r) => r.id)).toEqual([rep.id]);
    expect(principals(env)).toEqual([80000]);
  });
});
