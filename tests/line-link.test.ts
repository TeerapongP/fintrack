import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK_GLOBAL_LIMIT_HIT, linkAttemptBlock } from "@/features/line/link-attempts";
import { generateLinkCode, LINK_CODE_TTL_MS, parseLinkMessage } from "@/features/line/link-code";

describe("link code", () => {
  it("should generate 8 unambiguous characters", () => {
    for (let i = 0; i < 50; i += 1) expect(generateLinkCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });
  it("should parse 'ผูก CODE' messages", () => {
    expect(parseLinkMessage("ผูก abcd2345")).toBe("ABCD2345");
    expect(parseLinkMessage("ผูก short")).toBeNull();
    expect(parseLinkMessage("เปา จ่ายหนี้ 150")).toBeNull();
  });
});

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  settings: [] as Row[],
  attempts: [] as Row[],
  updateError: null as { code: string } | null,
  rpcError: null as { message: string } | null,
}));

// Mirrors supabase/migrations/20261124000200_line_limiter_atomic.sql; the SQL itself is not executed by unit tests.
const WINDOW_MS = 900_000;
function bumpCounter(key: string): number {
  const nowMs = Date.now();
  const row = db.attempts.find((r) => r.line_user_id === key);
  if (!row) {
    db.attempts.push({ line_user_id: key, failures: 1, window_started_at: new Date(nowMs).toISOString() });
    return 1;
  }
  if (Date.parse(row.window_started_at as string) <= nowMs - WINDOW_MS) {
    row.failures = 1;
    row.window_started_at = new Date(nowMs).toISOString();
  } else row.failures = (row.failures as number) + 1;
  return row.failures as number;
}
function fakeRpc(name: string, args: { p_line_user_id: string }) {
  if (db.rpcError) return Promise.resolve({ data: null, error: db.rpcError });
  if (name === "register_link_failure") {
    const user = bumpCounter(args.p_line_user_id);
    if (user > 5) return Promise.resolve({ data: user, error: null });
    return Promise.resolve({ data: bumpCounter("__global__") > 30 ? -1 : user, error: null });
  }
  db.attempts = db.attempts.filter((r) => r.line_user_id !== args.p_line_user_id);
  const global = db.attempts.find((r) => r.line_user_id === "__global__");
  if (global) global.failures = Math.max((global.failures as number) - 1, 0);
  return Promise.resolve({ data: null, error: null });
}

vi.mock("@/features/finance/data/repository", () => ({ loadState: vi.fn(), saveState: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: fakeRpc,
    from(table: string) {
      const rows = table === "user_settings" ? db.settings : db.attempts;
      const filters: ((r: Row) => boolean)[] = [];
      let op = "select";
      let payload: Row = {};
      const builder = {
        select: () => builder,
        update: (values: Row) => {
          op = "update";
          payload = values;
          return builder;
        },
        delete: () => {
          op = "delete";
          return builder;
        },
        eq: (col: string, v: unknown) => {
          filters.push((r) => r[col] === v);
          return builder;
        },
        gte: (col: string, v: unknown) => {
          filters.push((r) => typeof r[col] === "string" && (r[col] as string) >= (v as string));
          return builder;
        },
        maybeSingle: () => Promise.resolve({ data: rows.find((r) => filters.every((f) => f(r))) ?? null }),
        then: (resolve: (value: unknown) => unknown) => {
          const matched = rows.filter((r) => filters.every((f) => f(r)));
          if (op === "update") {
            if (db.updateError) return resolve({ data: null, error: db.updateError });
            matched.forEach((r) => {
              Object.assign(r, payload);
            });
            return resolve({ data: matched.map((r) => ({ user_id: r.user_id })), error: null });
          }
          if (op === "delete") matched.forEach((r) => {
            rows.splice(rows.indexOf(r), 1);
          });
          return resolve({ data: matched, error: null });
        },
      };
      return builder;
    },
  }),
}));

import { POST } from "@/app/api/line/webhook/route";

const SECRET = "test-secret";

function linkRequest(code: string, lineUserId = "line-1") {
  const body = JSON.stringify({
    events: [
      { type: "message", replyToken: "t", source: { userId: lineUserId }, message: { type: "text", id: "m", text: `ผูก ${code}` } },
    ],
  });
  const signature = createHmac("sha256", SECRET).update(body).digest("base64");
  return new Request("http://localhost/api/line/webhook", { method: "POST", headers: { "x-line-signature": signature }, body });
}

const userAttempts = (key: string) => db.attempts.find((r) => r.line_user_id === key);

describe("line link flow", () => {
  const fetchMock = vi.fn();
  const lastReply = () => JSON.parse(fetchMock.mock.calls.at(-1)?.[1].body as string).messages[0].text as string;

  beforeEach(() => {
    process.env.LINE_CHANNEL_SECRET = SECRET;
    process.env.LINE_CHANNEL_ACCESS_TOKEN = "access-token";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T10:05:00Z"));
    db.attempts = [];
    db.updateError = null;
    db.rpcError = null;
    db.settings.length = 0;
    db.settings.push({ user_id: "user-1", line_user_id: null, line_link_code: "ABCD2345", line_link_expires_at: "2026-11-24T10:10:00.000Z" });
    fetchMock.mockReset().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete process.env.LINE_CHANNEL_SECRET;
    delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  });

  it("should link the account and consume the code when the code is valid", async () => {
    await POST(linkRequest("ABCD2345"));
    expect(db.settings[0]).toMatchObject({ line_user_id: "line-1", line_link_code: null, line_link_expires_at: null });
    expect(lastReply()).toContain("สำเร็จ");
  });

  it("should reject the code when it has expired", async () => {
    vi.setSystemTime(new Date("2026-11-24T10:10:01Z"));
    await POST(linkRequest("ABCD2345"));
    expect(db.settings[0].line_user_id).toBeNull();
    expect(lastReply()).toContain("ไม่ถูกต้อง");
  });

  it("should reject the second LINE account when the code was already used", async () => {
    await POST(linkRequest("ABCD2345", "line-1"));
    await POST(linkRequest("ABCD2345", "line-2"));
    expect(db.settings[0].line_user_id).toBe("line-1");
    expect(lastReply()).toContain("ถูกใช้ไปแล้ว");
  });

  it("should reply with a message when the LINE account is already linked to another user", async () => {
    db.updateError = { code: "23505" };
    await POST(linkRequest("ABCD2345"));
    expect(db.settings[0].line_user_id).toBeNull();
    expect(lastReply()).toContain("ผูกกับบัญชีอื่น");
  });

  it("should rate limit the 6th attempt within the window without evaluating the code", async () => {
    for (let i = 0; i < 5; i += 1) await POST(linkRequest("ZZZZ2345"));
    expect(userAttempts("line-1")?.failures).toBe(5);
    await POST(linkRequest("ABCD2345"));
    expect(db.settings[0].line_user_id).toBeNull();
    expect(lastReply()).toContain("รอ 15 นาที");
  });

  it("should accept a freshly issued code once the 15 minute window has passed while still inside the code's own ten minutes", async () => {
    for (let i = 0; i < 5; i += 1) await POST(linkRequest("ZZZZ2345"));
    // The five failures started the window at 10:05, so it ends at 10:20:00. The original code (expires 10:10) is long
    // dead by then, so the user asks for a new one at 10:12, valid for the real TTL until 10:22.
    vi.setSystemTime(new Date("2026-11-24T10:12:00Z"));
    db.settings[0].line_link_code = "WXYZ2345";
    db.settings[0].line_link_expires_at = new Date(Date.now() + LINK_CODE_TTL_MS).toISOString();
    vi.setSystemTime(new Date("2026-11-24T10:19:59Z"));
    await POST(linkRequest("WXYZ2345"));
    expect(db.settings[0].line_user_id).toBeNull();
    expect(lastReply()).toContain("รอ 15 นาที");
    vi.setSystemTime(new Date("2026-11-24T10:20:01Z"));
    expect(Date.parse(db.settings[0].line_link_expires_at as string)).toBeGreaterThan(Date.now());
    await POST(linkRequest("WXYZ2345"));
    expect(db.settings[0].line_user_id).toBe("line-1");
    expect(userAttempts("line-1")).toBeUndefined();
  });

  it("should clear the failure counter and refund the global budget when the link succeeds", async () => {
    await POST(linkRequest("ZZZZ2345"));
    expect(userAttempts("line-1")?.failures).toBe(1);
    await POST(linkRequest("ABCD2345"));
    expect(userAttempts("line-1")).toBeUndefined();
    expect(userAttempts("__global__")?.failures).toBe(1);
  });

  it("should count every attempt of eight awaited-together requests and block the next one (synchronous fake, so this does not prove database atomicity)", async () => {
    await Promise.all(Array.from({ length: 8 }, () => POST(linkRequest("ZZZZ2345"))));
    expect(userAttempts("line-1")?.failures).toBe(8);
    await POST(linkRequest("ABCD2345"));
    expect(db.settings[0].line_user_id).toBeNull();
    expect(lastReply()).toContain("รอ 15 นาที");
  });

  it("should block a fresh LINE account once 30 attempts hit the global cap, even with a valid code", async () => {
    for (let i = 0; i < 6; i += 1) {
      for (let j = 0; j < 5; j += 1) await POST(linkRequest("ZZZZ2345", `guesser-${i}`));
    }
    expect(userAttempts("__global__")?.failures).toBe(30);
    await POST(linkRequest("ABCD2345", "fresh-account"));
    expect(db.settings[0].line_user_id).toBeNull();
    expect(lastReply()).toContain("มากเกินไปชั่วคราว");
  });

  it("should not spend the global budget on attempts already blocked per user", async () => {
    for (let i = 0; i < 9; i += 1) await POST(linkRequest("ZZZZ2345"));
    expect(userAttempts("__global__")?.failures).toBe(5);
  });

  it("should fail closed without evaluating the code when the limiter RPC errors", async () => {
    db.rpcError = { message: "boom" };
    await POST(linkRequest("ABCD2345"));
    expect(db.settings[0].line_user_id).toBeNull();
    expect(lastReply()).toContain("ยังเชื่อมบัญชีไม่ได้");
  });
});

describe("linkAttemptBlock", () => {
  it("should allow attempts up to the per-user cap", () => {
    expect(linkAttemptBlock(1)).toBeNull();
    expect(linkAttemptBlock(5)).toBeNull();
  });
  it("should block the attempt after the per-user cap", () => {
    expect(linkAttemptBlock(6)).toContain("รอ 15 นาที");
  });
  it("should block with the global message when the RPC reports the global cap", () => {
    expect(linkAttemptBlock(LINK_GLOBAL_LIMIT_HIT)).toContain("มากเกินไปชั่วคราว");
  });
});
