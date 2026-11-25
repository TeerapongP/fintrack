import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toSatang } from "@/features/finance/domain/money";
import { CLAIM_STALE_MS, HANDLER_HARD_CAP_MS } from "@/features/line/webhook-utils";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeAdmin } from "./helpers/fake-admin";

const holder = vi.hoisted(() => ({
  admin: null as unknown,
  loadState: vi.fn(),
  saveState: vi.fn(),
}));

vi.mock("@/features/finance/data/repository", async (importActual) => ({
  ...(await importActual<typeof import("@/features/finance/data/repository")>()),
  loadState: holder.loadState,
  saveState: holder.saveState,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => holder.admin }));

import { POST } from "@/app/api/line/webhook/route";

const SECRET = "test-secret";
const sign = (body: string) => createHmac("sha256", SECRET).update(body).digest("base64");
const NOW = new Date("2026-11-24T10:00:00.000Z");

const lineBody = (messageId: string, text = "เปา จ่ายหนี้ 150") =>
  JSON.stringify({
    events: [{ type: "message", replyToken: "reply-token", source: { userId: "line-user" }, message: { type: "text", id: messageId, text } }],
  });
const request = (body: string) =>
  new Request("http://localhost/api/line/webhook", { method: "POST", headers: { "x-line-signature": sign(body) }, body });

const stateWithReceivable = () => ({
  ...createNov2026State(NOW),
  receivables: [
    { id: "r1", person: "เปา", description: "ยืมเงิน", principalSatang: toSatang("500"), lentOn: "2026-11-01", dueDate: null, createdAt: "x" },
  ],
});
const linkedUser = { user_id: "user-1", line_user_id: "line-user" };
const claimRow = (ageMs: number, extra: Record<string, unknown> = {}) => ({
  user_id: "user-1", message_id: "m1", processed_at: new Date(NOW.getTime() - ageMs).toISOString(), save_started_at: null, ...extra,
});
const sentTexts = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map((call) => (JSON.parse(call[1].body as string) as { messages: { text: string }[] }).messages[0].text);

describe("line webhook claims", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    process.env.LINE_CHANNEL_SECRET = SECRET;
    process.env.LINE_CHANNEL_ACCESS_TOKEN = "access-token";
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    holder.loadState.mockReset().mockResolvedValue(stateWithReceivable());
    holder.saveState.mockReset().mockResolvedValue(undefined);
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

  describe("a claim left behind by an event that never saved", () => {
    it("should reprocess the redelivery once the claim is older than two minutes and the save never began", async () => {
      const admin = fakeAdmin({ user_settings: [linkedUser], line_processed_messages: [claimRow(CLAIM_STALE_MS + 1000)] });
      holder.admin = admin.client;
      const res = await POST(request(lineBody("m1")));
      expect(res.status).toBe(200);
      expect(holder.saveState).toHaveBeenCalledTimes(1);
      expect(admin.rows("line_processed_messages")[0].processed_at).toBe(NOW.toISOString());
      expect(sentTexts(fetchMock)).toHaveLength(1);
    });

    it("should answer 503 so LINE redelivers when the claim is fresh and its save has not begun", async () => {
      const admin = fakeAdmin({ user_settings: [linkedUser], line_processed_messages: [claimRow(CLAIM_STALE_MS - 1000)] });
      holder.admin = admin.client;
      expect((await POST(request(lineBody("m1")))).status).toBe(503);
      expect(holder.saveState).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(admin.rows("line_processed_messages")).toHaveLength(1);
    });

    it("should never take over a claim whose save had begun, however old, and tell the user once that the result is unknown", async () => {
      const admin = fakeAdmin({
        user_settings: [linkedUser],
        line_processed_messages: [claimRow(60 * 60_000, { save_started_at: new Date(NOW.getTime() - 60 * 60_000).toISOString() })],
      });
      holder.admin = admin.client;
      expect((await POST(request(lineBody("m1")))).status).toBe(200);
      expect(holder.saveState).not.toHaveBeenCalled();
      expect(sentTexts(fetchMock)).toEqual(["ไม่แน่ใจว่าบันทึกสำเร็จหรือไม่ กรุณาตรวจสอบในเว็บแอปก่อนส่งคำสั่งซ้ำ"]);
    });

    it("should stay silent and answer 200 while a claim whose save had begun is still fresh, so a running save is not answered twice", async () => {
      const admin = fakeAdmin({
        user_settings: [linkedUser],
        line_processed_messages: [claimRow(1_000, { save_started_at: new Date(NOW.getTime() - 1_000).toISOString() })],
      });
      holder.admin = admin.client;
      expect((await POST(request(lineBody("m1")))).status).toBe(200);
      expect(holder.saveState).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("should stay silent for a redelivery whose save began and whose row carries the message id", async () => {
      const admin = fakeAdmin({
        user_settings: [linkedUser],
        line_processed_messages: [claimRow(60 * 60_000, { save_started_at: new Date(NOW.getTime() - 60 * 60_000).toISOString() })],
        transactions: [{ id: "x", user_id: "user-1", line_message_id: "m1" }],
      });
      holder.admin = admin.client;
      expect((await POST(request(lineBody("m1")))).status).toBe(200);
      expect(holder.saveState).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each(["debt_payments", "receivable_repayments", "transactions"])(
      "should never take over a stale claim when a row of %s already carries the message id",
      async (table) => {
        const admin = fakeAdmin({
          user_settings: [linkedUser],
          line_processed_messages: [claimRow(CLAIM_STALE_MS * 5)],
          [table]: [{ id: "x", user_id: "user-1", line_message_id: "m1" }],
        });
        holder.admin = admin.client;
        expect((await POST(request(lineBody("m1")))).status).toBe(200);
        expect(holder.saveState).not.toHaveBeenCalled();
      },
    );

    it("should keep the claim when the lookup that proves it is stale fails", async () => {
      const admin = fakeAdmin(
        { user_settings: [linkedUser], line_processed_messages: [claimRow(CLAIM_STALE_MS * 5)] },
        { selectErrors: { transactions: { message: "down" } } },
      );
      holder.admin = admin.client;
      expect((await POST(request(lineBody("m1")))).status).toBe(503);
      expect(holder.saveState).not.toHaveBeenCalled();
    });

    it("should let exactly one of two simultaneous redeliveries take the stale claim over", async () => {
      const admin = fakeAdmin({ user_settings: [linkedUser], line_processed_messages: [claimRow(CLAIM_STALE_MS * 2)] });
      holder.admin = admin.client;
      await Promise.all([POST(request(lineBody("m1"))), POST(request(lineBody("m1")))]);
      expect(holder.saveState).toHaveBeenCalledTimes(1);
    });

    it("should reprocess an event that was killed after its claim and before its save, but not one that completed", async () => {
      // The first request dies without cleaning up: its claim insert worked, nothing else (the release fails too).
      const killed = fakeAdmin({ user_settings: [linkedUser] }, { deleteErrors: { line_processed_messages: { message: "connection lost" } } });
      holder.admin = killed.client;
      holder.loadState.mockImplementation(() => new Promise(() => {}));
      const first = POST(request(lineBody("m1")));
      await vi.advanceTimersByTimeAsync(HANDLER_HARD_CAP_MS);
      expect((await first).status).toBe(503);
      expect(killed.rows("line_processed_messages")).toHaveLength(1);
      expect(holder.saveState).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(30_000);
      holder.loadState.mockResolvedValue(stateWithReceivable());
      expect((await POST(request(lineBody("m1")))).status).toBe(503);
      expect(holder.saveState).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(CLAIM_STALE_MS);
      expect((await POST(request(lineBody("m1")))).status).toBe(200);
      expect(holder.saveState).toHaveBeenCalledTimes(1);

      // That one completed: marked as saving, so a later redelivery is skipped however old the claim is.
      await vi.advanceTimersByTimeAsync(CLAIM_STALE_MS * 10);
      expect((await POST(request(lineBody("m1")))).status).toBe(200);
      expect(holder.saveState).toHaveBeenCalledTimes(1);
    });
  });

  describe("a request that gives up", () => {
    it("should release a claim inserted after the request already gave up, and apply nothing", async () => {
      let openGate: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        openGate = resolve;
      });
      const admin = fakeAdmin({ user_settings: [linkedUser] }, { beforeInsert: { line_processed_messages: () => gate } });
      holder.admin = admin.client;
      const first = POST(request(lineBody("m1")));
      await vi.advanceTimersByTimeAsync(HANDLER_HARD_CAP_MS);
      expect((await first).status).toBe(503);
      expect(admin.rows("line_processed_messages")).toHaveLength(0);

      openGate();
      await vi.advanceTimersByTimeAsync(10);
      expect(admin.rows("line_processed_messages")).toHaveLength(0);
      expect(holder.saveState).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("should not claim at all when the request gave up while the settings lookup was still running", async () => {
      const admin = fakeAdmin({ user_settings: [linkedUser] });
      holder.admin = admin.client;
      holder.loadState.mockImplementation(() => new Promise(() => {}));
      const first = POST(request(lineBody("m1")));
      await vi.advanceTimersByTimeAsync(HANDLER_HARD_CAP_MS);
      expect((await first).status).toBe(503);
      expect(admin.rows("line_processed_messages")).toHaveLength(0);
    });
  });

  describe("the claim marker", () => {
    it("should keep the claim, skip the save, answer 503 and send no reply when the marker cannot be written transiently", async () => {
      const admin = fakeAdmin({ user_settings: [linkedUser] }, { updateErrors: { line_processed_messages: { message: "down", code: "57014" } } });
      holder.admin = admin.client;
      expect((await POST(request(lineBody("m1")))).status).toBe(503);
      expect(holder.saveState).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(admin.rows("line_processed_messages")).toHaveLength(1);
    });

    it.each(["42501", "23514"])("should release the claim, answer 200 and say nothing was saved when the marker is refused for good (%s)", async (code) => {
      const admin = fakeAdmin({ user_settings: [linkedUser] }, { updateErrors: { line_processed_messages: { message: "denied", code } } });
      holder.admin = admin.client;
      expect((await POST(request(lineBody("m1")))).status).toBe(200);
      expect(holder.saveState).not.toHaveBeenCalled();
      expect(admin.rows("line_processed_messages")).toHaveLength(0);
      expect(sentTexts(fetchMock)).toEqual(["ยังไม่ได้บันทึก (ระบบขัดข้อง) ไม่มีรายการถูกเพิ่ม กรุณาส่งคำสั่งอีกครั้ง"]);
    });

    it("should apply the command exactly once when LINE redelivers after the takeover window following a marker failure", async () => {
      const failing = fakeAdmin({ user_settings: [linkedUser] }, { updateErrors: { line_processed_messages: { message: "down", code: "57014" } } });
      holder.admin = failing.client;
      expect((await POST(request(lineBody("m1")))).status).toBe(503);
      expect(holder.saveState).not.toHaveBeenCalled();

      // Redelivery inside the window: the claim is still fresh, so it is not applied and LINE is asked again.
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await POST(request(lineBody("m1")))).status).toBe(503);
      expect(holder.saveState).not.toHaveBeenCalled();

      // The database is back and the window has passed: the redelivery takes the claim over and applies it once.
      const recovered = fakeAdmin({ user_settings: [linkedUser], line_processed_messages: failing.rows("line_processed_messages") });
      holder.admin = recovered.client;
      await vi.advanceTimersByTimeAsync(CLAIM_STALE_MS);
      expect((await POST(request(lineBody("m1")))).status).toBe(200);
      expect(holder.saveState).toHaveBeenCalledTimes(1);
      expect((await POST(request(lineBody("m1")))).status).toBe(200);
      expect(holder.saveState).toHaveBeenCalledTimes(1);
      // The user hears about this command exactly once: no "uncertain" reply from the failed attempts.
      expect(sentTexts(fetchMock)).toHaveLength(1);
      expect(sentTexts(fetchMock)[0]).not.toContain("ไม่แน่ใจ");
    });

    it.each(["42703", "PGRST204"])("should save without takeover capability, logging once, when the marker column is missing (%s)", async (code) => {
      // The "logged once" flag lives at module level, so each code gets a fresh copy of the route.
      vi.resetModules();
      const { POST: freshPost } = await import("@/app/api/line/webhook/route");
      const admin = fakeAdmin({ user_settings: [linkedUser] }, { updateErrors: { line_processed_messages: { message: "no column", code } } });
      holder.admin = admin.client;
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect((await freshPost(request(lineBody("m1")))).status).toBe(200);
      expect((await freshPost(request(lineBody("m2")))).status).toBe(200);
      expect(holder.saveState).toHaveBeenCalledTimes(2);
      expect(sentTexts(fetchMock).every((text) => !text.includes("ไม่แน่ใจ"))).toBe(true);
      expect(errors.mock.calls.filter((call) => String(call[0]).includes("marker column missing"))).toHaveLength(1);
    });

    it("should skip, never retry forever, a redelivery when the marker column is missing and the claim exists", async () => {
      const admin = fakeAdmin(
        { user_settings: [linkedUser], line_processed_messages: [claimRow(CLAIM_STALE_MS * 5)] },
        { selectErrors: { line_processed_messages: { message: "no column", code: "42703" } } },
      );
      holder.admin = admin.client;
      expect((await POST(request(lineBody("m1")))).status).toBe(200);
      expect(holder.saveState).not.toHaveBeenCalled();
    });
  });

  describe("the settings lookup", () => {
    it("should answer with a generic error and neither link nor show the unlinked help when the lookup fails", async () => {
      const admin = fakeAdmin({}, { selectErrors: { user_settings: { message: "db down" } } });
      holder.admin = admin.client;
      const res = await POST(request(lineBody("m1", "ผูก ABCD2345")));
      expect(res.status).toBe(200);
      expect(admin.rpcCalls).toEqual([]);
      const [text] = sentTexts(fetchMock);
      expect(text).toContain("เกิดข้อผิดพลาด");
      expect(text).not.toContain("ยังไม่ได้เชื่อมบัญชี");
      expect(holder.saveState).not.toHaveBeenCalled();
    });
  });

  describe("linking", () => {
    it("should answer a redelivered link message without counting a limiter failure once the first one linked", async () => {
      const admin = fakeAdmin({
        user_settings: [{ user_id: "user-1", line_user_id: null, line_link_code: "ABCD2345", line_link_expires_at: new Date(NOW.getTime() + 60_000).toISOString() }],
      });
      holder.admin = admin.client;
      expect((await POST(request(lineBody("m-link", "ผูก ABCD2345")))).status).toBe(200);
      expect(admin.rows("user_settings")[0]).toMatchObject({ line_user_id: "line-user", line_link_code: null });
      expect(admin.rpcCalls.map((c) => c.fn)).toEqual(["register_link_failure", "release_link_attempt"]);

      expect((await POST(request(lineBody("m-link", "ผูก ABCD2345")))).status).toBe(200);
      expect(admin.rpcCalls.map((c) => c.fn)).toEqual(["register_link_failure", "release_link_attempt"]);
      const texts = sentTexts(fetchMock);
      expect(texts[0]).toBe("เชื่อมบัญชี FinTrack สำเร็จแล้ว");
      expect(texts[1]).toBe("LINE นี้เชื่อมกับบัญชี FinTrack แล้ว");
      expect(texts[1]).not.toContain("ไม่เข้าใจคำสั่ง");
      expect(holder.saveState).not.toHaveBeenCalled();
    });

    it("should answer the loser of two simultaneous link attempts that this LINE is already linked", async () => {
      const admin = fakeAdmin({
        user_settings: [{ user_id: "user-1", line_user_id: null, line_link_code: "ABCD2345", line_link_expires_at: new Date(NOW.getTime() + 60_000).toISOString() }],
      });
      holder.admin = admin.client;
      await Promise.all([POST(request(lineBody("m-a", "ผูก ABCD2345"))), POST(request(lineBody("m-b", "ผูก ABCD2345")))]);
      expect(sentTexts(fetchMock).sort()).toEqual(["LINE นี้เชื่อมกับบัญชี FinTrack แล้ว", "เชื่อมบัญชี FinTrack สำเร็จแล้ว"].sort());
      expect(admin.rows("user_settings")[0]).toMatchObject({ line_user_id: "line-user" });
    });

    it("should still say the code is invalid when this LINE is not linked either", async () => {
      const admin = fakeAdmin({ user_settings: [{ user_id: "user-1", line_user_id: null, line_link_code: "ZZZZ2345", line_link_expires_at: new Date(NOW.getTime() + 60_000).toISOString() }] });
      holder.admin = admin.client;
      await POST(request(lineBody("m1", "ผูก ABCD2345")));
      expect(sentTexts(fetchMock)[0]).toContain("รหัสไม่ถูกต้อง");
    });
  });
});
