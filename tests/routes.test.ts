import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decideAccess, PUBLIC_PATHS } from "@/lib/auth/route-access";
import { safeNext } from "@/lib/auth/safe-next";

const mocks = vi.hoisted(() => ({
  configured: true,
  user: { id: "u1" } as { id: string } | null,
  exchangeError: null as { message: string } | null,
  rpcErrors: [] as ({ code: string; message: string } | null)[],
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  exchanged: [] as string[],
  signedOut: 0,
}));

vi.mock("@/lib/supabase/env", () => ({
  isSupabaseConfigured: () => mocks.configured,
  getSupabaseEnv: () => ({ url: "http://localhost:54321", anonKey: "anon" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: mocks.user } }),
      exchangeCodeForSession: async (code: string) => {
        mocks.exchanged.push(code);
        return { error: mocks.exchangeError };
      },
      signOut: async () => {
        mocks.signedOut += 1;
        return { error: null };
      },
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      mocks.rpcCalls.push({ fn, args });
      return { error: mocks.rpcErrors.shift() ?? null };
    },
  }),
}));

import { GET as callback } from "@/app/auth/callback/route";
import { POST as signout } from "@/app/auth/signout/route";
import { POST as linkCode } from "@/app/api/line/link-code/route";
import { config } from "@/proxy";

beforeEach(() => {
  mocks.configured = true;
  mocks.user = { id: "u1" };
  mocks.exchangeError = null;
  mocks.rpcErrors = [];
  mocks.rpcCalls = [];
  mocks.exchanged = [];
  mocks.signedOut = 0;
});

describe("safeNext", () => {
  it.each([
    ["/debts", "/debts"],
    ["/settings?tab=line", "/settings?tab=line"],
    [null, "/"],
    ["", "/"],
    ["debts", "/"],
    ["//evil.example", "/"],
    ["/\\evil.example", "/"],
    ["https://evil.example", "/"],
    ["/ok\nSet-Cookie: x=1", "/"],
  ])("should map %j to %j", (input, expected) => {
    expect(safeNext(input)).toBe(expected);
  });
});

describe("decideAccess", () => {
  it("should let a signed-in user reach everything", () => {
    for (const path of ["/", "/debts", "/api/line/link-code", "/login"]) expect(decideAccess(path, true)).toBe("allow");
  });

  it("should keep exactly the login page, the auth callback and the LINE webhook public", () => {
    expect(PUBLIC_PATHS).toEqual(["/login", "/auth/callback", "/api/line/webhook"]);
    for (const path of PUBLIC_PATHS) expect(decideAccess(path, false)).toBe("allow");
  });

  it("should redirect pages to the login page and answer API calls with 401", () => {
    expect(decideAccess("/", false)).toBe("redirect-login");
    expect(decideAccess("/debts", false)).toBe("redirect-login");
    expect(decideAccess("/auth/signout", false)).toBe("redirect-login");
    expect(decideAccess("/api/line/link-code", false)).toBe("unauthorized");
    expect(decideAccess("/api", false)).toBe("unauthorized");
  });

  it("should not treat look-alike paths as public", () => {
    for (const path of ["/login/", "/login/extra", "/api/line/webhook/x", "/api/line/webhooks", "/auth/callback2"]) {
      expect(decideAccess(path, false)).not.toBe("allow");
    }
  });
});

describe("proxy matcher", () => {
  const pattern = new RegExp(`^${config.matcher[0]}$`);

  it("should run on pages and API routes", () => {
    for (const path of ["/", "/login", "/debts", "/api/line/webhook", "/api/line/link-code", "/auth/callback"]) {
      expect(pattern.test(path), path).toBe(true);
    }
  });

  it("should skip static assets and the service worker", () => {
    for (const path of ["/_next/static/chunk.js", "/_next/image", "/favicon.ico", "/icon.svg", "/manifest.webmanifest", "/sw.js"]) {
      expect(pattern.test(path), path).toBe(false);
    }
  });

  it("should not skip files that merely start like an asset", () => {
    for (const path of ["/favicon.icon", "/sw.json", "/icon.svg.map"]) expect(pattern.test(path), path).toBe(true);
  });
});

describe("POST /api/line/link-code", () => {
  it("should answer 401 without a session and never call the database", async () => {
    mocks.user = null;
    const res = await linkCode();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(mocks.rpcCalls).toEqual([]);
  });

  it("should issue an eight character code that expires in about ten minutes", async () => {
    const before = Date.now();
    const res = await linkCode();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: string; expiresAt: string };
    expect(body.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(Date.parse(body.expiresAt) - before).toBeGreaterThan(9 * 60_000);
    expect(Date.parse(body.expiresAt) - before).toBeLessThanOrEqual(10 * 60_000 + 1000);
    expect(mocks.rpcCalls).toHaveLength(1);
    expect(mocks.rpcCalls[0].fn).toBe("issue_link_code");
    expect(mocks.rpcCalls[0].args).toMatchObject({ p_code: body.code, p_expires_at: body.expiresAt });
  });

  it("should retry with a new code on a unique violation and give up on any other error", async () => {
    mocks.rpcErrors = [{ code: "23505", message: "dup" }, { code: "23505", message: "dup" }, null];
    expect((await linkCode()).status).toBe(200);
    expect(mocks.rpcCalls).toHaveLength(3);
    expect(new Set(mocks.rpcCalls.map((c) => c.args.p_code)).size).toBe(3);

    mocks.rpcCalls = [];
    mocks.rpcErrors = [{ code: "XX000", message: "secret detail" }];
    const res = await linkCode();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret detail");
    expect(mocks.rpcCalls).toHaveLength(1);
  });

  it("should stop after three attempts when every code collides", async () => {
    mocks.rpcErrors = Array.from({ length: 5 }, () => ({ code: "23505", message: "dup" }));
    expect((await linkCode()).status).toBe(500);
    expect(mocks.rpcCalls).toHaveLength(3);
  });
});

describe("GET /auth/callback", () => {
  const call = (query: string) => callback(new NextRequest(`http://localhost:3000/auth/callback${query}`));
  const target = (res: Response) => res.headers.get("location");

  it("should exchange the code and go to the requested same-site page", async () => {
    const res = await call("?code=abc&next=/debts");
    expect(mocks.exchanged).toEqual(["abc"]);
    expect(target(res)).toBe("http://localhost:3000/debts");
  });

  it("should ignore an open-redirect next parameter", async () => {
    for (const next of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
      const res = await call(`?code=abc&next=${encodeURIComponent(next)}`);
      expect(target(res), next).toBe("http://localhost:3000/");
    }
  });

  it("should go to the login page with an error when the code is missing, the exchange fails or Supabase is off", async () => {
    expect(target(await call(""))).toBe("http://localhost:3000/login?error=auth");
    mocks.exchangeError = { message: "bad code" };
    expect(target(await call("?code=abc"))).toBe("http://localhost:3000/login?error=auth");
    mocks.configured = false;
    mocks.exchanged = [];
    expect(target(await call("?code=abc"))).toBe("http://localhost:3000/login?error=auth");
    expect(mocks.exchanged).toEqual([]);
  });
});

describe("POST /auth/signout", () => {
  it("should sign out and redirect to the login page with 303 so the browser follows with GET", async () => {
    const res = await signout(new NextRequest("http://localhost:3000/auth/signout", { method: "POST" }));
    expect(mocks.signedOut).toBe(1);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost:3000/login");
  });

  it("should still redirect without touching Supabase when it is not configured", async () => {
    mocks.configured = false;
    const res = await signout(new NextRequest("http://localhost:3000/auth/signout", { method: "POST" }));
    expect(mocks.signedOut).toBe(0);
    expect(res.status).toBe(303);
  });
});
