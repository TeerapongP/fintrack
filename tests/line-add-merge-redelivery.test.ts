import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toSatang } from "@/features/finance/domain/money";
import type { AppState } from "@/features/finance/domain/types";
import { CLAIM_STALE_MS } from "@/features/line/webhook-utils";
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

const SECRET = "test-secret";
const NOW = new Date("2026-11-24T10:00:00.000Z");
const sign = (body: string) => createHmac("sha256", SECRET).update(body).digest("base64");
const lineBody = (messageId: string, text: string) =>
  JSON.stringify({ events: [{ type: "message", replyToken: "t", source: { userId: "line-user" }, message: { type: "text", id: messageId, text } }] });
const request = (body: string) => new Request("http://localhost/api/line/webhook", { method: "POST", headers: { "x-line-signature": sign(body) }, body });
const sentTexts = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map((call) => (JSON.parse(call[1].body as string) as { messages: { text: string }[] }).messages[0].text);

const owing = (): AppState => ({
  ...createNov2026State(NOW),
  receivables: [{ id: "r1", person: "เปา", description: "", principalSatang: toSatang("500"), lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00Z" }],
});
const savedPrincipals = () => holder.saveState.mock.calls.map((call) => (call[3] as AppState).receivables[0].principalSatang);

describe("raising a principal over LINE is applied exactly once", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    process.env.LINE_CHANNEL_SECRET = SECRET;
    process.env.LINE_CHANNEL_ACCESS_TOKEN = "access-token";
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    // The loaded state never changes, as if every request read the database before the first save: a re-applied command would show.
    holder.loadState.mockReset().mockImplementation(async () => owing());
    holder.saveState.mockReset().mockResolvedValue(undefined);
    holder.admin = fakeAdmin({ user_settings: [{ user_id: "user-1", line_user_id: "line-user" }] }).client;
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

  it("should raise the principal once and stay silent when LINE redelivers the same message right away", async () => {
    expect((await POST(request(lineBody("m1", "ให้ยืม เปา 100")))).status).toBe(200);
    expect(savedPrincipals()).toEqual([toSatang("600")]);
    expect((await POST(request(lineBody("m1", "ให้ยืม เปา 100")))).status).toBe(200);
    expect(savedPrincipals()).toEqual([toSatang("600")]);
    expect(sentTexts(fetchMock)).toHaveLength(1);
    expect(sentTexts(fetchMock)[0]).toContain("เพิ่มยอดให้ยืม");
  });

  it("should not raise it again when the redelivery comes after the stale window; the user is told the result is unknown", async () => {
    await POST(request(lineBody("m1", "ให้ยืม เปา 100")));
    await vi.advanceTimersByTimeAsync(CLAIM_STALE_MS + 5_000);
    expect((await POST(request(lineBody("m1", "ให้ยืม เปา 100")))).status).toBe(200);
    expect(savedPrincipals()).toEqual([toSatang("600")]);
    expect(sentTexts(fetchMock)[1]).toContain("ไม่แน่ใจ");
  });

  it("should treat a different message id as a new command, which is what the user typed", async () => {
    await POST(request(lineBody("m1", "ให้ยืม เปา 100")));
    await POST(request(lineBody("m2", "ให้ยืม เปา 100")));
    expect(holder.saveState).toHaveBeenCalledTimes(2);
  });
});
