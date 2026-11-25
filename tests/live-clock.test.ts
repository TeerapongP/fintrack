import { describe, expect, it, vi } from "vitest";
import type { Persister } from "@/features/finance/data/persist-storage";
import { currentMonthOf } from "@/features/finance/domain/bangkok-time";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import type { Receivable } from "@/features/finance/domain/types";
import { createCloudStore, createLocalStore, type BrowserDeps } from "@/features/finance/store/create-stores";
import { createFintrackStore } from "@/features/finance/store/store";

const NOW = new Date("2026-11-24T00:00:00Z");
const USER = "00000000-0000-4000-8000-000000000001";

const persister = (): Persister => ({ persist: () => true, flush: async () => true });

/** A clock the test moves by hand, the way Bangkok midnight moves the real one while a tab stays open. */
function movableClock(start: string) {
  let value = start;
  return { clock: () => value, set: (next: string) => { value = next; } };
}

const receivable = (lentOn: string): Receivable => ({
  id: crypto.randomUUID(), person: "เปา", description: "", principalSatang: 50000, lentOn,
  dueDate: null, createdAt: "2026-11-20T00:00:00.000Z",
});

const emptyBrowser = (): BrowserDeps => ({ storage: () => null, subscribeStorage: () => () => {} });

describe("the store reads the clock when an action runs", () => {
  it("should reject lending tomorrow before midnight and accept it after, on the same store", () => {
    const time = movableClock("2026-11-24");
    const store = createFintrackStore(createEmptyState(NOW), persister, { clock: time.clock });
    expect(store.getState().addReceivable(receivable("2026-11-25"))).toBe(false);
    expect(store.getState().state.receivables).toEqual([]);
    time.set("2026-11-25");
    expect(store.getState().addReceivable(receivable("2026-11-25"))).toBe(true);
    expect(store.getState().state.receivables).toHaveLength(1);
  });

  it("should reject a repayment dated tomorrow before midnight and accept it after, on the same store", () => {
    const time = movableClock("2026-11-24");
    const loan = receivable("2026-11-20");
    const initial = { ...createEmptyState(NOW), receivables: [loan] };
    const store = createFintrackStore(initial, persister, { clock: time.clock });
    expect(store.getState().receive(loan.id, 100, "2026-11-25")).toBe(false);
    expect(store.getState().state).toBe(initial);
    time.set("2026-11-25");
    expect(store.getState().receive(loan.id, 100, "2026-11-25")).toBe(true);
  });

  it("should keep today fixed when only options.today is given", () => {
    const store = createFintrackStore(createEmptyState(NOW), persister, { today: "2026-11-24" });
    expect(store.getState().addReceivable(receivable("2026-11-25"))).toBe(false);
  });

  it("should refresh the displayed today on the next action or on refreshToday", () => {
    const time = movableClock("2026-11-30");
    const store = createFintrackStore(createEmptyState(NOW), persister, { clock: time.clock });
    expect(store.getState().today).toBe("2026-11-30");
    time.set("2026-12-01");
    expect(store.getState().today).toBe("2026-11-30");
    store.getState().refreshToday();
    expect(store.getState().today).toBe("2026-12-01");
    time.set("2026-12-02");
    store.getState().updateSettings({ minReserveSatang: 1 });
    expect(store.getState().today).toBe("2026-12-02");
  });

  it("should start a reset account in the live clock's month", async () => {
    const time = movableClock("2026-11-30");
    const store = createFintrackStore(createEmptyState(NOW), persister, { clock: time.clock });
    time.set("2026-12-01");
    await store.getState().resetAll();
    expect(store.getState().state.settings.planStartMonth).toBe("2026-12");
  });
});

describe("currentMonthOf", () => {
  it("should move to the next month on the first day of it and not before", () => {
    expect(currentMonthOf("2026-11-30")).toBe("2026-11");
    expect(currentMonthOf("2026-12-01")).toBe("2026-12");
    expect(currentMonthOf("2026-12-31")).toBe("2026-12");
    expect(currentMonthOf("2027-01-01")).toBe("2027-01");
  });
});

describe("cloud store clock", () => {
  const ready = { kind: "ready", userId: USER, state: null } as const;

  it("should show the server date first and the live clock afterwards", () => {
    const time = movableClock("2026-11-25");
    const store = createCloudStore(ready, emptyBrowser(), {}, "2026-11-24", time.clock);
    expect(store.getState().today).toBe("2026-11-24");
    expect(store.getState().selectedMonth).toBe("2026-11");
    store.getState().updateSettings({ minReserveSatang: 1 });
    expect(store.getState().today).toBe("2026-11-25");
  });

  it("should validate against the live clock, not the server date", () => {
    const time = movableClock("2026-11-24");
    const store = createCloudStore(ready, emptyBrowser(), {}, "2026-11-24", time.clock);
    expect(store.getState().addReceivable(receivable("2026-11-25"))).toBe(false);
    time.set("2026-11-25");
    expect(store.getState().addReceivable(receivable("2026-11-25"))).toBe(true);
  });
});

describe("local store clock", () => {
  it("should accept a clock and use it for validation", () => {
    const time = movableClock("2026-11-24");
    const store = createLocalStore(emptyBrowser(), undefined, time.clock);
    expect(store.getState().addReceivable(receivable("2026-11-25"))).toBe(false);
    time.set("2026-11-25");
    expect(store.getState().addReceivable(receivable("2026-11-25"))).toBe(true);
  });
});

describe("invalidLocalRawJson", () => {
  it("should read the stored text again at click time and fall back to the snapshot when unreadable", () => {
    const store = createFintrackStore(createEmptyState(NOW), persister, {
      invalidLocalRaw: "snapshot", rereadInvalidLocalRaw: vi.fn().mockReturnValueOnce("fresh").mockImplementationOnce(() => { throw new Error("blocked"); }).mockReturnValueOnce(null),
    });
    expect(store.getState().invalidLocalRawJson()).toBe("fresh");
    expect(store.getState().invalidLocalRawJson()).toBe("snapshot");
    expect(store.getState().invalidLocalRawJson()).toBe("snapshot");
  });
});
