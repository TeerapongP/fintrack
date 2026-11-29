import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadState, saveState } from "@/features/finance/data/repository";
import { addReceivable, lumpNumber, normalizePersonName } from "@/features/finance/domain/receivables";
import type { AppState, Receivable } from "@/features/finance/domain/types";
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
  /** The state the web would load for this user (same loadState + domain), the source of truth for the #n the web shows. */
  webState: () => Promise<AppState>;
  repayments: (activeOnly?: boolean) => Record<string, unknown>[];
  payments: () => Record<string, unknown>[];
  /** Every reply sent so far. */
  replies: () => string[];
}

let tick = 0;
async function setup(options: { linked?: boolean; seed?: (state: AppState) => AppState } = {}): Promise<Env> {
  const linked = options.linked ?? true;
  const domain = fakeSupabase();
  await saveState(domain.client, USER, null, (options.seed ?? ((s) => s))(createNov2026State(new Date("2026-11-24T00:00:00Z"))));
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
    webState: async () => (await loadState(domain.client, USER))!,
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


/** Seeds receivables the way the web does: normalizePersonName on the typed name, then the domain addReceivable. */
function webAdded(rows: { id: string; typedName: string; baht: number; createdAt: string; description?: string }[]) {
  return (state: AppState): AppState => {
    let next = state;
    for (const row of rows) {
      const result = addReceivable(next, { id: row.id, person: normalizePersonName(row.typedName), description: row.description ?? "", principalSatang: row.baht * 100, lentOn: "2026-11-01", dueDate: null, createdAt: row.createdAt }, "2026-11-24");
      if (!result.ok) throw new Error(result.error);
      next = result.state;
    }
    return next;
  };
}
const withRepayments = (repayments: { receivableId: string; baht: number }[]) => (state: AppState): AppState => ({
  ...state,
  receivableRepayments: repayments.map((r, i) => ({ id: `00000000-0000-4000-8000-0000000009${String(i).padStart(2, "0")}`, receivableId: r.receivableId, amountSatang: r.baht * 100, receivedOn: "2026-11-10", note: "", voidedAt: null, source: "web" as const })),
});
const id = (n: number) => `00000000-0000-4000-8000-00000000010${n}`;
const hashNumbers = (text: string) => [...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
const byId = (state: AppState, rid: string): Receivable => state.receivables.find((r) => r.id === rid)!;

describe("(P1) web-created lumps: selector repayment shows the #n the web shows", () => {
  it("should name each lump with the web number when repaying #1, #2 and #3 of a name typed with a double space", async () => {
    const env = await setup({ seed: webAdded([
      { id: id(1), typedName: "เปา  X", baht: 6500, createdAt: "2026-11-20T01:00:00.000Z" },
      { id: id(2), typedName: " เปา X ", baht: 3000, createdAt: "2026-11-21T01:00:00.000Z" },
      { id: id(3), typedName: "เปา   X", baht: 800, createdAt: "2026-11-22T01:00:00.000Z" },
    ]) });
    const web = await env.webState();
    expect(web.receivables.map((r) => r.person)).toEqual(["เปา X", "เปา X", "เปา X"]);
    for (const rid of [id(1), id(2), id(3)]) {
      const webNumber = lumpNumber(web, byId(web, rid))!;
      const res = await env.say(`เปา X #${webNumber} จ่ายหนี้ 10`);
      expect(res.reply, rid).toContain("บันทึกแล้ว");
      expect(hashNumbers(res.reply!), rid).toEqual([webNumber]);
      expect(env.repayments().at(-1)).toMatchObject({ receivable_id: rid, amount_satang: 1000 });
    }
    expect(env.repayments()).toHaveLength(3);
    expect(webNumberList(await env.webState())).toEqual([1, 2, 3]);
  });

  it("should accept a differently spaced or cased selector name and still hit the lump the web numbers #2", async () => {
    const env = await setup({ seed: webAdded([
      { id: id(1), typedName: "Pao  X", baht: 100, createdAt: "2026-11-20T01:00:00.000Z" },
      { id: id(2), typedName: "pao x", baht: 200, createdAt: "2026-11-21T01:00:00.000Z" },
    ]) });
    const web = await env.webState();
    const two = byId(web, id(2));
    expect(lumpNumber(web, two)).toBe(2);
    const res = await env.say("  PAO    x   #2  จ่ายหนี้  5 ");
    expect(res.reply).toContain("บันทึกแล้ว");
    expect(hashNumbers(res.reply!)).toEqual([2]);
    expect(env.repayments()[0]).toMatchObject({ receivable_id: id(2) });
  });

  it("should give a lone web lump no # in the reply", async () => {
    const env = await setup({ seed: webAdded([{ id: id(1), typedName: "เปา  X", baht: 500, createdAt: "2026-11-20T01:00:00.000Z" }]) });
    const web = await env.webState();
    expect(lumpNumber(web, web.receivables[0])).toBeNull();
    const res = await env.say("เปา X จ่ายหนี้ 100");
    expect(hashNumbers(res.reply!)).toEqual([]);
  });
});

const webNumberList = (state: AppState) => state.receivables.filter((r) => r.person.startsWith("เปา")).map((r) => lumpNumber(state, r)).sort();

describe("(P2) ambiguity lists carry the web numbers, repaid lumps keep theirs", () => {
  it("should list only the open lumps of a name with the numbers the web shows, skipping the fully repaid #1", async () => {
    const env = await setup({ seed: (s) => withRepayments([{ receivableId: id(1), baht: 500 }])(webAdded([
      { id: id(1), typedName: "เปา X", baht: 500, createdAt: "2026-11-20T01:00:00.000Z" },
      { id: id(2), typedName: "เปา  X", baht: 3000, createdAt: "2026-11-21T01:00:00.000Z" },
      { id: id(3), typedName: "เปา X", baht: 4000, createdAt: "2026-11-22T01:00:00.000Z" },
    ])(s)) });
    const web = await env.webState();
    expect(lumpNumber(web, byId(web, id(1)))).toBe(1);
    const before = JSON.stringify(env.repayments());
    const res = await env.say("เปา X จ่ายหนี้ 100");
    expect(res.reply).toContain("ค้างหลายก้อน");
    expect(res.reply).toContain("เปา X #2 ให้ยืม ฿3,000.00");
    expect(res.reply).toContain("เปา X #3 ให้ยืม ฿4,000.00");
    expect(res.reply).not.toContain("฿500.00 ได้คืนแล้ว ฿500.00");
    expect(hashNumbers(res.reply!).slice(0, 2)).toEqual([lumpNumber(web, byId(web, id(2)))!, lumpNumber(web, byId(web, id(3)))!]);
    expect(JSON.stringify(env.repayments())).toBe(before);
    // The repaid lump is still addressable by its number, and refused as paid.
    const paid = await env.say("เปา X #1 100");
    expect(paid.reply).toContain("จ่ายครบแล้ว");
    expect(JSON.stringify(env.repayments())).toBe(before);
    expect(env.receivables()).toHaveLength(3);
  });

  it("should list every lump with the web number when the delete is asked without #", async () => {
    const env = await setup({ seed: webAdded([
      { id: id(1), typedName: "เปา X", baht: 6500, createdAt: "2026-11-20T01:00:00.000Z" },
      { id: id(2), typedName: "เปา X", baht: 3000, createdAt: "2026-11-21T01:00:00.000Z" },
    ]) });
    const web = await env.webState();
    const res = await env.say("ลบลูกหนี้ เปา X");
    expect(res.reply).toContain("2 ก้อน");
    expect(res.reply).toContain(`เปา X #${lumpNumber(web, byId(web, id(1)))} ให้ยืม ฿6,500.00`);
    expect(res.reply).toContain(`เปา X #${lumpNumber(web, byId(web, id(2)))} ให้ยืม ฿3,000.00`);
    expect(env.receivables()).toHaveLength(2);
  });
});

describe("(P3) raw rows with double spaces, odd case and edge spaces", () => {
  const oddRows = (s: AppState) => webAdded([
    { id: id(1), typedName: "Pao X", baht: 100, createdAt: "2026-11-20T01:00:00.000Z" },
    { id: id(2), typedName: "x", baht: 200, createdAt: "2026-11-21T01:00:00.000Z" },
    { id: id(3), typedName: "x", baht: 300, createdAt: "2026-11-22T01:00:00.000Z" },
    { id: id(4), typedName: "x", baht: 400, createdAt: "2026-11-23T01:00:00.000Z" },
  ])(s);
  async function seeded() {
    const env = await setup({ seed: oddRows });
    // Older / hand-edited rows: what the DB can hold even though the web now normalizes.
    const rows = env.domain.table("receivables");
    rows.get(id(2))!.person = "pao  x";
    rows.get(id(3))!.person = "  PAO X  ";
    rows.get(id(4))!.person = "Pao  X";
    return env;
  }

  it("should treat all four rows as one name and number them exactly as the web does", async () => {
    const env = await seeded();
    const web = await env.webState();
    expect([id(1), id(2), id(3), id(4)].map((rid) => lumpNumber(web, byId(web, rid)))).toEqual([1, 2, 3, 4]);
    for (const [rid, baht] of [[id(1), 100], [id(2), 200], [id(3), 300], [id(4), 400]] as const) {
      const res = await env.say(`pao x #${lumpNumber(web, byId(web, rid))} จ่ายหนี้ 1`);
      expect(res.reply, rid).toContain("บันทึกแล้ว");
      expect(env.repayments().at(-1), rid).toMatchObject({ receivable_id: rid });
      expect(hashNumbers(res.reply!)).toEqual([lumpNumber(web, byId(web, rid))]);
      expect(baht).toBeGreaterThan(0);
    }
  });

  it("should list all four in the ambiguity reply with the web numbers and delete #3 only on the matching principal", async () => {
    const env = await seeded();
    const web = await env.webState();
    const list = await env.say("pao x จ่ายหนี้ 1");
    expect(hashNumbers(list.reply!).slice(0, 4)).toEqual([1, 2, 3, 4]);
    expect(env.repayments()).toHaveLength(0);

    const wrong = await env.say("ยืนยันลบลูกหนี้ pao x #3 400");
    expect(wrong.reply).not.toContain("ลบลูกหนี้แล้ว");
    expect(env.receivables()).toHaveLength(4);
    const ok = await env.say("ยืนยันลบลูกหนี้ pao x #3 300");
    expect(ok.reply).toContain("ลบลูกหนี้แล้ว");
    expect(env.receivables().map((r) => r.id).sort()).toEqual([id(1), id(2), id(4)]);
    const after = await env.webState();
    expect([id(1), id(2), id(4)].map((rid) => lumpNumber(after, byId(after, rid)))).toEqual([1, 2, 3]);
    expect(web.receivables).toHaveLength(4);
  });

  it("should number a lump added over LINE with the number the web computes for it", async () => {
    const env = await seeded();
    const res = await env.say("ให้ยืม PAO   X 999 ใหม่");
    const web = await env.webState();
    const added = web.receivables.find((r) => r.principalSatang === 99900)!;
    expect(lumpNumber(web, added)).toBe(5);
    expect(res.reply).toContain("ก้อนที่ 5");
    expect(res.reply).toContain("#5 จ่ายหนี้");
  });
});

describe("(P4) createdAt oddities decide the number the same way for LINE and the web", () => {
  it("should order mixed Z and +00:00 timestamps by instant, not by text", async () => {
    // Text order would put +00:00 (A) before Z (B); by instant A=10:00 is after B=09:00.
    const env = await setup({ seed: webAdded([
      { id: id(1), typedName: "เปา X", baht: 111, createdAt: "2026-11-20T10:00:00+00:00" },
      { id: id(2), typedName: "เปา X", baht: 222, createdAt: "2026-11-20T09:00:00Z" },
      { id: id(3), typedName: "เปา X", baht: 333, createdAt: "2026-11-20T09:30:00.000+00:00" },
    ]) });
    // Raw rows keep the text exactly as the database could return it.
    const web = await env.webState();
    const expected = [id(1), id(2), id(3)].map((rid) => lumpNumber(web, byId(web, rid)));
    expect(expected).toEqual([3, 1, 2]);
    const list = await env.say("เปา X จ่ายหนี้ 1");
    expect(list.reply).toContain("เปา X #3 ให้ยืม ฿111.00");
    expect(list.reply).toContain("เปา X #1 ให้ยืม ฿222.00");
    expect(list.reply).toContain("เปา X #2 ให้ยืม ฿333.00");
    const res = await env.say("เปา X #1 จ่ายหนี้ 1");
    expect(env.repayments()[0]).toMatchObject({ receivable_id: id(2) });
    expect(res.reply).toContain("#1");
  });

  it("should break an identical createdAt by id the same way on both sides", async () => {
    const same = "2026-11-20T09:00:00.000Z";
    const env = await setup({ seed: webAdded([
      { id: id(3), typedName: "เปา X", baht: 333, createdAt: same },
      { id: id(1), typedName: "เปา X", baht: 111, createdAt: same },
      { id: id(2), typedName: "เปา X", baht: 222, createdAt: same },
    ]) });
    const web = await env.webState();
    expect([id(1), id(2), id(3)].map((rid) => lumpNumber(web, byId(web, rid)))).toEqual([1, 2, 3]);
    await env.say("เปา X #2 จ่ายหนี้ 1");
    expect(env.repayments()[0]).toMatchObject({ receivable_id: id(2) });
  });

  it("should agree with the web when a row has no created_at in the database (null)", async () => {
    const env = await setup({ seed: webAdded([
      { id: id(1), typedName: "เปา X", baht: 111, createdAt: "2026-11-20T09:00:00.000Z" },
      { id: id(2), typedName: "เปา X", baht: 222, createdAt: "2026-11-21T09:00:00.000Z" },
    ]) });
    env.domain.table("receivables").get(id(2))!.created_at = null;
    const web = await env.webState();
    const n2 = lumpNumber(web, byId(web, id(2)))!;
    const n1 = lumpNumber(web, byId(web, id(1)))!;
    expect([n1, n2].sort()).toEqual([1, 2]);
    const res = await env.say(`เปา X #${n2} จ่ายหนี้ 1`);
    expect(res.reply).toContain("บันทึกแล้ว");
    expect(env.repayments()[0]).toMatchObject({ receivable_id: id(2) });
    expect(hashNumbers(res.reply!)).toEqual([n2]);
  });
});

describe("(P5) the 6500 owed / 500 paid delete flow on web-created rows", () => {
  it("should warn with all figures and remove the single web-created lump and its repayment on confirm", async () => {
    const env = await setup({ seed: (s) => withRepayments([{ receivableId: id(1), baht: 500 }])(webAdded([{ id: id(1), typedName: " เปา  X ", baht: 6500, createdAt: "2026-11-20T01:00:00.000Z" }])(s)) });
    const warn = await env.say("ลบลูกหนี้ เปา X");
    expect(warn.reply).toContain("6,500");
    expect(warn.reply).toContain("500");
    expect(warn.reply).toContain("6,000");
    expect(warn.reply).toContain("ยืนยันลบลูกหนี้ เปา X");
    expect(hashNumbers(warn.reply!)).toEqual([]);
    expect(env.receivables()).toHaveLength(1);
    const done = await env.say("ยืนยันลบลูกหนี้ เปา X");
    expect(done.reply).toContain("ลบลูกหนี้แล้ว");
    expect(done.reply).toContain("6,000");
    expect(env.receivables()).toHaveLength(0);
    expect(env.repayments()).toHaveLength(0);
  });

  it("should do the same for lump #2 of two, with the web number in the warning and the principal in the confirm", async () => {
    const env = await setup({ seed: (s) => withRepayments([{ receivableId: id(2), baht: 500 }])(webAdded([
      { id: id(1), typedName: "เปา X", baht: 3000, createdAt: "2026-11-19T01:00:00.000Z" },
      { id: id(2), typedName: "เปา  X", baht: 6500, createdAt: "2026-11-20T01:00:00.000Z" },
    ])(s)) });
    const web = await env.webState();
    const n = lumpNumber(web, byId(web, id(2)))!;
    const warn = await env.say(`ลบลูกหนี้ เปา X #${n}`);
    expect(warn.reply).toContain(`ยืนยันลบลูกหนี้ เปา X #${n} 6500`);
    expect(warn.reply).toContain("6,000");
    const done = await env.say(`ยืนยันลบลูกหนี้ เปา X #${n} 6500`);
    expect(done.reply).toContain("ลบลูกหนี้แล้ว");
    expect(env.receivables().map((r) => r.id)).toEqual([id(1)]);
    expect(env.repayments()).toHaveLength(0);
    const after = await env.webState();
    expect(lumpNumber(after, after.receivables[0])).toBeNull();
  });
});
