import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toSatang } from "@/features/finance/domain/money";
import { createNov2026State } from "./fixtures/nov-2026";
import { pinDate } from "./helpers/clock";

const mocks = vi.hoisted(() => ({
  loadState: vi.fn(),
  saveState: vi.fn(),
  claimError: null as { code: string } | null,
  inserts: [] as unknown[],
  deletes: [] as string[],
  updates: [] as { table: string; values: unknown; ids: unknown[] }[],
}));

vi.mock("@/features/finance/data/repository", async (importActual) => ({
  ...(await importActual<typeof import("@/features/finance/data/repository")>()),
  loadState: mocks.loadState,
  saveState: mocks.saveState,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      let op = "select";
      const builder = {
        select: () => builder,
        update: (values: unknown) => {
          op = "update";
          mocks.updates.push({ table, values, ids: [] });
          return builder;
        },
        insert: (row: unknown) => {
          op = "insert";
          mocks.inserts.push(row);
          return builder;
        },
        delete: () => {
          op = "delete";
          return builder;
        },
        eq: (column: string, value: unknown) => {
          if (op === "update" && column === "id") mocks.updates[mocks.updates.length - 1].ids.push(value);
          return builder;
        },
        maybeSingle: () => {
          if (table === "user_settings") return Promise.resolve({ data: { user_id: "user-1" } });
          // The claim that made the insert fail is a real one: its save began, so the event is finished for good.
          if (table === "line_processed_messages" && mocks.claimError) {
            const startedAt = new Date().toISOString();
            return Promise.resolve({ data: { processed_at: startedAt, save_started_at: startedAt }, error: null });
          }
          return Promise.resolve({ data: null });
        },
        then: (resolve: (value: unknown) => unknown) => {
          if (op === "insert") return resolve({ error: mocks.claimError });
          if (op === "delete") mocks.deletes.push(table);
          return resolve({ error: null });
        },
      };
      return builder;
    },
  }),
}));

import { POST } from "@/app/api/line/webhook/route";
import { SaveFailedError } from "@/features/finance/data/repository";
import { HANDLER_BUDGET_MS, HANDLER_HARD_CAP_MS } from "@/features/line/webhook-utils";

const SECRET = "test-secret";
const sign = (body: string) => createHmac("sha256", SECRET).update(body).digest("base64");

function lineBody(messageId: string, text = "เปา จ่ายหนี้ 150") {
  return JSON.stringify({
    events: [
      {
        type: "message",
        replyToken: "reply-token",
        source: { userId: "line-user" },
        message: { type: "text", id: messageId, text },
      },
    ],
  });
}

function webhookRequest(body: string, signature: string | null = sign(body)) {
  return new Request("http://localhost/api/line/webhook", {
    method: "POST",
    headers: signature ? { "x-line-signature": signature } : {},
    body,
  });
}

const stateWithReceivable = () => ({
  ...createNov2026State(new Date("2026-11-24T00:00:00Z")),
  receivables: [
    { id: "r1", person: "เปา", description: "ยืมเงิน", principalSatang: toSatang("500"), lentOn: "2026-11-01", dueDate: null, createdAt: "x" },
  ],
});

describe("line webhook", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    process.env.LINE_CHANNEL_SECRET = SECRET;
    process.env.LINE_CHANNEL_ACCESS_TOKEN = "access-token";
    mocks.claimError = null;
    mocks.inserts.length = 0;
    mocks.deletes.length = 0;
    mocks.updates.length = 0;
    mocks.loadState.mockReset().mockResolvedValue(stateWithReceivable());
    mocks.saveState.mockReset().mockResolvedValue(undefined);
    fetchMock.mockReset().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    pinDate();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.LINE_CHANNEL_SECRET;
    delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  });

  it("should return 503 when LINE env is missing", async () => {
    delete process.env.LINE_CHANNEL_SECRET;
    const res = await POST(webhookRequest(lineBody("m1")));
    expect(res.status).toBe(503);
    expect(mocks.saveState).not.toHaveBeenCalled();
  });

  it("should return 401 when the signature is invalid", async () => {
    const res = await POST(webhookRequest(lineBody("m1"), sign("other body")));
    expect(res.status).toBe(401);
    expect(mocks.saveState).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("should apply the command and save state once when a signed message comes from a linked user", async () => {
    const res = await POST(webhookRequest(lineBody("m1")));
    expect(res.status).toBe(200);
    expect(mocks.saveState).toHaveBeenCalledTimes(1);
    const [, userId, , after] = mocks.saveState.mock.calls[0];
    expect(userId).toBe("user-1");
    expect(after.receivableRepayments).toHaveLength(1);
    expect(mocks.inserts).toEqual([{ user_id: "user-1", message_id: "m1" }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("should not save or reply when the LINE message id was already processed", async () => {
    mocks.claimError = { code: "23505" };
    const res = await POST(webhookRequest(lineBody("m1")));
    expect(res.status).toBe(200);
    expect(mocks.saveState).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("should keep the claim and reply that the result is uncertain when saveState throws", async () => {
    mocks.saveState.mockRejectedValue(new Error("db down"));
    const res = await POST(webhookRequest(lineBody("m1")));
    expect(res.status).toBe(200);
    expect(mocks.deletes).toEqual([]);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent.messages[0].text).toContain("ตรวจสอบในเว็บแอป");
  });

  const refusedSave = (written: number) =>
    new SaveFailedError([{ table: "debts", op: "upsert", id: "d1", label: 'หนี้ "PN-001"', detail: "check", code: "23514" }], null, written);

  it("should release the claim and reply with a refusal when the database refused every row and nothing was written", async () => {
    mocks.saveState.mockRejectedValue(refusedSave(0));
    const res = await POST(webhookRequest(lineBody("m1")));
    expect(res.status).toBe(200);
    expect(mocks.deletes).toEqual(["line_processed_messages"]);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent.messages[0].text).toBe("บันทึกไม่สำเร็จ ข้อมูลบางรายการถูกปฏิเสธ ตรวจสอบในเว็บ");
    expect(sent.messages[0].text).not.toContain("ไม่แน่ใจ");
  });

  it("should keep the claim when some rows were written before the refusal, so a redelivery cannot apply them twice", async () => {
    mocks.saveState.mockRejectedValue(refusedSave(2));
    const res = await POST(webhookRequest(lineBody("m1")));
    expect(res.status).toBe(200);
    expect(mocks.deletes).toEqual([]);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent.messages[0].text).toBe("บันทึกไม่สำเร็จ ข้อมูลบางรายการถูกปฏิเสธ ตรวจสอบในเว็บ");
  });

  it("should release the claim and tell the user nothing was deleted when a repayment arrived elsewhere during a delete", async () => {
    mocks.saveState.mockRejectedValue(
      new SaveFailedError([{ table: "receivables", op: "delete", id: "r1", label: 'ลูกหนี้ "เปา"', detail: "held", code: "FT_CHILD_ELSEWHERE" }], null, 0),
    );
    const res = await POST(webhookRequest(lineBody("m1", "ยืนยันลบลูกหนี้ เปา")));
    expect(res.status).toBe(200);
    expect(mocks.deletes).toEqual(["line_processed_messages"]);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent.messages[0].text).toContain("ยังไม่ได้ลบ");
  });

  it("should save a confirmed delete as a diff that drops the receivable and write no created-row marker", async () => {
    const res = await POST(webhookRequest(lineBody("m1", "ยืนยันลบลูกหนี้ เปา")));
    expect(res.status).toBe(200);
    const [, , before, after] = mocks.saveState.mock.calls[0];
    expect(before.receivables).toHaveLength(1);
    expect(after.receivables).toHaveLength(0);
    expect(mocks.updates.filter((u) => u.table === "receivables")).toEqual([]);
  });

  const manyEvents = (count: number) =>
    JSON.stringify({
      events: Array.from({ length: count }, (_, i) => ({
        type: "message", replyToken: `t${i}`, source: { userId: `line-user-${i}` },
        message: { type: "text", id: `m${i}`, text: "เปา จ่ายหนี้ 150" },
      })),
    });

  it("should start no event after the budget and release the unsaved claims of events still running at the hard cap, then answer 503", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      mocks.loadState.mockImplementation(() => new Promise(() => {}));
      const pending = POST(webhookRequest(manyEvents(6)));
      await vi.advanceTimersByTimeAsync(HANDLER_BUDGET_MS + 1000);
      let settled = false;
      void pending.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      expect(mocks.inserts).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(HANDLER_HARD_CAP_MS - HANDLER_BUDGET_MS - 1000);
      expect((await pending).status).toBe(503);
      expect(mocks.inserts).toHaveLength(4);
      expect(mocks.deletes).toEqual(Array(4).fill("line_processed_messages"));
      expect(mocks.saveState).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("should not save an event whose claim the request already released, even if it wakes up later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let wake: (state: unknown) => void = () => {};
      mocks.loadState.mockImplementation(() => new Promise((resolve) => { wake = resolve; }));
      const pending = POST(webhookRequest(manyEvents(1)));
      await vi.advanceTimersByTimeAsync(HANDLER_HARD_CAP_MS);
      expect((await pending).status).toBe(503);
      expect(mocks.deletes).toEqual(["line_processed_messages"]);
      wake(stateWithReceivable());
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.saveState).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("should wait for events that started before the budget ended and apply them before it answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      mocks.loadState.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(stateWithReceivable()), HANDLER_BUDGET_MS + 500)),
      );
      const pending = POST(webhookRequest(manyEvents(6)));
      await vi.advanceTimersByTimeAsync(HANDLER_BUDGET_MS);
      let settled = false;
      void pending.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      const res = await pending;
      expect(res.status).toBe(503);
      expect(mocks.saveState).toHaveBeenCalledTimes(4);
      expect(mocks.inserts).toHaveLength(4);
      expect(mocks.deletes).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("should keep the claim of an event that already began saving when the request gives up on it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      mocks.saveState.mockImplementation(() => new Promise(() => {}));
      const pending = POST(webhookRequest(manyEvents(1)));
      await vi.advanceTimersByTimeAsync(HANDLER_HARD_CAP_MS);
      expect((await pending).status).toBe(503);
      expect(mocks.saveState).toHaveBeenCalledTimes(1);
      expect(mocks.deletes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("should keep the claim, skip saveState and reply with the error when the command is not ok", async () => {
    const res = await POST(webhookRequest(lineBody("m1", "สวัสดี")));
    expect(res.status).toBe(200);
    expect(mocks.saveState).not.toHaveBeenCalled();
    expect(mocks.deletes).toEqual([]);
    expect(mocks.inserts).toEqual([{ user_id: "user-1", message_id: "m1" }]);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent.messages[0].text).toContain("ไม่เข้าใจคำสั่ง");
  });

  it("should not load or save state and should reply with a generic error when the claim insert fails with a non-23505 error", async () => {
    mocks.claimError = { code: "XX000" };
    const res = await POST(webhookRequest(lineBody("m1")));
    expect(res.status).toBe(200);
    expect(mocks.loadState).not.toHaveBeenCalled();
    expect(mocks.saveState).not.toHaveBeenCalled();
    expect(mocks.deletes).toEqual([]);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sent.messages[0].text).toContain("เกิดข้อผิดพลาด");
  });

  it("should release the claim when loadState fails before saveState is called", async () => {
    mocks.loadState.mockRejectedValue(new Error("db down"));
    const res = await POST(webhookRequest(lineBody("m1")));
    expect(res.status).toBe(200);
    expect(mocks.saveState).not.toHaveBeenCalled();
    expect(mocks.deletes).toEqual(["line_processed_messages"]);
  });

  it("should set line_message_id on only the first row when one message pays several debts", async () => {
    mocks.loadState.mockResolvedValue(createNov2026State(new Date("2026-11-24T00:00:00Z")));
    const res = await POST(webhookRequest(lineBody("m2", "จ่าย PN-001 PN-002 PN-003")));
    expect(res.status).toBe(200);
    const [, , , after] = mocks.saveState.mock.calls[0];
    expect(after.payments).toHaveLength(3);
    expect(mocks.updates.filter((u) => u.table === "debt_payments")).toEqual([
      { table: "debt_payments", values: { line_message_id: "m2" }, ids: [after.payments[0].id] },
    ]);
    expect(mocks.updates.filter((u) => u.table === "line_processed_messages")).toEqual([
      { table: "line_processed_messages", values: { save_started_at: expect.any(String) }, ids: [] },
    ]);
  });

  it("should answer 413 for a body over 256 KB before checking the signature or touching the database", async () => {
    const body = JSON.stringify({ events: [], pad: "x".repeat(256 * 1024) });
    const res = await POST(webhookRequest(body));
    expect(res.status).toBe(413);
    expect(mocks.loadState).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("should accept a signed body that is exactly 256 KB", async () => {
    const shell = JSON.stringify({ events: [], pad: "" });
    const body = JSON.stringify({ events: [], pad: "x".repeat(256 * 1024 - shell.length) });
    expect(new TextEncoder().encode(body).length).toBe(256 * 1024);
    expect((await POST(webhookRequest(body))).status).toBe(200);
  });

  it("should abort a reply that takes longer than five seconds and still answer 200", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_url: string, init: { signal: AbortSignal }) => {
      signal = init.signal;
      return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    const pending = POST(webhookRequest(lineBody("m-slow")));
    await vi.advanceTimersByTimeAsync(4999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    expect((await pending).status).toBe(200);
    vi.useRealTimers();
  });

  it("should ignore events that are not objects instead of failing the whole request", async () => {
    const body = JSON.stringify({ events: [null, 7, "x"] });
    expect((await POST(webhookRequest(body))).status).toBe(200);
  });
});
