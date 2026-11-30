import { describe, expect, it, vi } from "vitest";
import {
  groupEventsByUser, MAX_BODY_BYTES, readBodyWithLimit, runBudgeted, runGroupsBounded,
} from "@/features/line/webhook-utils";

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", { method: "POST", body, headers });

describe("readBodyWithLimit", () => {
  it("should return the text of a body at the limit and null one byte above", async () => {
    expect(await readBodyWithLimit(post("a".repeat(MAX_BODY_BYTES)))).toHaveLength(MAX_BODY_BYTES);
    expect(await readBodyWithLimit(post("a".repeat(MAX_BODY_BYTES + 1)))).toBeNull();
  });

  it("should count bytes, not characters, for Thai text", async () => {
    const thai = "ก".repeat(Math.ceil(MAX_BODY_BYTES / 3) + 1);
    expect(await readBodyWithLimit(post(thai))).toBeNull();
    expect(await readBodyWithLimit(post("ก".repeat(100)))).toBe("ก".repeat(100));
  });

  it("should refuse early on a declared length above the limit without reading the body", async () => {
    const request = post("tiny", { "content-length": String(MAX_BODY_BYTES + 1) });
    expect(await readBodyWithLimit(request)).toBeNull();
    expect(request.bodyUsed).toBe(false);
  });

  it("should return an empty string when there is no body", async () => {
    expect(await readBodyWithLimit(new Request("http://localhost/x", { method: "POST" }))).toBe("");
  });
});

describe("event scheduling", () => {
  const ev = (userId: string | undefined, n: number) => ({ source: userId ? { userId } : undefined, n });

  it("should keep one user's events together in their original order and give anonymous events their own groups", () => {
    const groups = groupEventsByUser([ev("a", 1), ev("b", 2), ev("a", 3), ev(undefined, 4), ev(undefined, 5)]);
    expect(groups.map((g) => g.map((e) => e.n))).toEqual([[1, 3], [2], [4], [5]]);
  });

  it("should never run more than the limit at once and never overlap events of the same group", async () => {
    let running = 0;
    let peak = 0;
    const active = new Set<string>();
    const order: string[] = [];
    const groups = Array.from({ length: 6 }, (_, g) => [`${g}-1`, `${g}-2`, `${g}-3`]);
    await runGroupsBounded(groups, 3, async (item) => {
      const group = item[0];
      expect(active.has(group)).toBe(false);
      active.add(group);
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      order.push(item);
      running -= 1;
      active.delete(group);
    });
    expect(peak).toBe(3);
    expect(order).toHaveLength(18);
    for (let g = 0; g < 6; g += 1) {
      expect(order.filter((o) => o.startsWith(`${g}-`))).toEqual([`${g}-1`, `${g}-2`, `${g}-3`]);
    }
  });

  it("should finish with no groups and keep going after one handler fails if the caller catches", async () => {
    await runGroupsBounded([], 4, async () => { throw new Error("never"); });
    const seen: number[] = [];
    await runGroupsBounded([[1, 2], [3]], 2, async (n) => {
      try {
        if (n === 1) throw new Error("boom");
        seen.push(n);
      } catch {
        /* handled by the caller, like the webhook does */
      }
    });
    expect(seen.sort()).toEqual([2, 3]);
  });
});

describe("runBudgeted", () => {
  it("should report no timeout and run everything in per-user order when the work fits the budget", async () => {
    const log: string[] = [];
    const result = await runBudgeted([["a1", "a2"], ["b1"]], 4, async (item) => { log.push(item); }, 1000, 5000);
    expect(result).toEqual({ timedOut: false, unstarted: 0, unfinished: false });
    expect(log.indexOf("a1")).toBeLessThan(log.indexOf("a2"));
    expect(log.sort()).toEqual(["a1", "a2", "b1"]);
  });

  it("should stop starting events after the budget but wait for the events already running before it answers", async () => {
    vi.useFakeTimers();
    try {
      const started: string[] = [];
      const release: (() => void)[] = [];
      let settled = false;
      const run = runBudgeted([["a1", "a2"], ["b1"], ["c1"]], 2, (item) => {
        started.push(item);
        return new Promise<void>((resolve) => release.push(resolve));
      }, 1000, 5000);
      void run.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(1000);
      expect(settled).toBe(false);
      release.forEach((resolve) => {
        resolve();
      });
      expect(await run).toEqual({ timedOut: true, unstarted: 2, unfinished: false });
      expect(started.sort()).toEqual(["a1", "b1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("should answer 200 style (no timeout) when events that began before the budget ended finish after it and nothing was left unstarted", async () => {
    vi.useFakeTimers();
    try {
      let finish: () => void = () => {};
      const run = runBudgeted([["a1"]], 1, () => new Promise<void>((resolve) => { finish = resolve; }), 1000, 5000);
      await vi.advanceTimersByTimeAsync(3000);
      finish();
      expect(await run).toEqual({ timedOut: false, unstarted: 0, unfinished: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("should give up waiting at the hard cap and report the events that are still running", async () => {
    vi.useFakeTimers();
    try {
      const run = runBudgeted([["a1"], ["b1"]], 2, () => new Promise<void>(() => {}), 1000, 5000);
      await vi.advanceTimersByTimeAsync(4999);
      let settled = false;
      void run.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await run).toEqual({ timedOut: true, unstarted: 0, unfinished: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("should not leave a timer running after the work finished", async () => {
    vi.useFakeTimers();
    try {
      await runBudgeted([["a"]], 1, async () => {}, 1000, 5000);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
