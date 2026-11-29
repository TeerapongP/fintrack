import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toSatang } from "@/features/finance/domain/money";
import type { AppState } from "@/features/finance/domain/types";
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

describe("two sequential ให้ยืม messages", () => {
  const fetchMock = vi.fn();
  let cloud: AppState;

  beforeEach(() => {
    process.env.LINE_CHANNEL_SECRET = SECRET;
    process.env.LINE_CHANNEL_ACCESS_TOKEN = "access-token";
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    cloud = {
      ...createNov2026State(NOW),
      receivables: [{ id: "r1", person: "เปา", description: "", principalSatang: toSatang("500"), lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00Z" }],
    };
    // A tiny database: each request reads the current state and the save replaces it.
    holder.loadState.mockReset().mockImplementation(async () => structuredClone(cloud));
    holder.saveState.mockReset().mockImplementation(async (_c: unknown, _u: unknown, _before: unknown, after: AppState) => { cloud = after; });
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

  it("should apply both (500 -> 600 -> 700) and show the running total in each reply", async () => {
    expect((await POST(request(lineBody("m1", "ให้ยืม เปา 100")))).status).toBe(200);
    expect(cloud.receivables[0].principalSatang).toBe(toSatang("600"));
    expect((await POST(request(lineBody("m2", "ให้ยืม เปา 100")))).status).toBe(200);
    expect(cloud.receivables[0].principalSatang).toBe(toSatang("700"));
    expect(cloud.receivables).toHaveLength(1);
    const [first, second] = sentTexts(fetchMock);
    expect(first).toContain("ยอดรวมให้ยืม ฿600.00");
    expect(second).toContain("ยอดรวมให้ยืม ฿700.00");
  });
});
