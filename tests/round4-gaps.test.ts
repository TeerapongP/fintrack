import { describe, expect, it, vi } from "vitest";
import { tryToBangkokWallClock, toBangkokWallClock } from "@/features/finance/domain/bangkok-time";
import { transactionErrorField, TX_AMOUNT_ERROR, validateTransaction } from "@/features/finance/domain/commands";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import { receiveRepayment } from "@/features/finance/domain/receivables";
import { exportJson, parseImport } from "@/features/finance/domain/serialization";
import { DEFAULT_NODE_BUDGET, STRATEGIES } from "@/features/finance/domain/simulator";
import type { AppState, Receivable, Transaction } from "@/features/finance/domain/types";
import { LOCAL_KEY, type Persister } from "@/features/finance/data/persist-storage";
import { createLocalStore, type BrowserDeps } from "@/features/finance/store/create-stores";
import { createFintrackStore } from "@/features/finance/store/store";
import { createNov2026State } from "./fixtures/nov-2026";

const NOW = new Date("2026-11-24T00:00:00Z");
const TODAY = "2026-11-24";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const receivable = (over: Partial<Receivable> = {}): Receivable => ({
  id: ID(1), person: "เปา", description: "", principalSatang: 50000, lentOn: "2026-11-20", dueDate: null,
  createdAt: "2026-11-20T00:00:00.000Z", ...over,
});

function stubPersister(accepts = true) {
  const persist = vi.fn((): boolean => accepts);
  const persister: Persister = { persist, flush: async () => true };
  return { persister, persist };
}

describe("store.addReceivable", () => {
  it("should return false, toast the Thai error and persist nothing when the domain rejects the receivable", () => {
    const { persister, persist } = stubPersister();
    const store = createFintrackStore(createEmptyState(NOW), () => persister, { today: TODAY });
    expect(store.getState().addReceivable(receivable({ principalSatang: 0 }))).toBe(false);
    expect(persist).not.toHaveBeenCalled();
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "error", text: "จำนวนเงินต้องมากกว่า 0" });
    expect(store.getState().state.receivables).toHaveLength(0);
  });

  it("should return true and persist an edit when the receivable is valid", () => {
    const { persister, persist } = stubPersister();
    const store = createFintrackStore(createEmptyState(NOW), () => persister, { today: TODAY });
    expect(store.getState().addReceivable(receivable({ lentOn: "2026-01-01" }))).toBe(true);
    expect(persist).toHaveBeenCalledWith(store.getState().state, "edit");
    expect(store.getState().state.receivables).toHaveLength(1);
  });

  it("should return false without changing the screen when the persister refuses the edit", () => {
    const { persister } = stubPersister(false);
    const store = createFintrackStore(createEmptyState(NOW), () => persister, { today: TODAY });
    expect(store.getState().addReceivable(receivable({ lentOn: "2026-01-01" }))).toBe(false);
    expect(store.getState().state.receivables).toHaveLength(0);
  });
});

describe("transaction amount error mapping", () => {
  const base = { type: "expense", categoryId: "food", source: "web" } as const;

  it.each([0, -1, 10.5, Number.NaN])("should report the amount error for an amount of %s", (amountSatang) => {
    expect(validateTransaction({ ...base, amountSatang })).toBe(TX_AMOUNT_ERROR);
  });

  it("should put the amount error under the amount field and every other error under the category field", () => {
    expect(transactionErrorField(TX_AMOUNT_ERROR)).toBe("amount");
    const debtError = validateTransaction({ ...base, categoryId: "debt_payment", amountSatang: 100 });
    expect(debtError).not.toBeNull();
    expect(transactionErrorField(debtError!)).toBe("categoryId");
  });

  it("should accept a positive whole-satang amount", () => {
    expect(validateTransaction({ ...base, amountSatang: 1 })).toBeNull();
  });

  it("should let the store hand the amount error back from upsertTransaction without persisting", () => {
    const { persister, persist } = stubPersister();
    const store = createFintrackStore(createEmptyState(NOW), () => persister, { today: TODAY });
    const tx: Transaction = {
      id: ID(2), type: "expense", amountSatang: 0, occurredAt: "2026-11-24T10:00", categoryId: "food", paymentMethod: "",
      note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web",
    };
    expect(store.getState().upsertTransaction(tx)).toBe(TX_AMOUNT_ERROR);
    expect(persist).not.toHaveBeenCalled();
  });
});

describe("receiveRepayment date validation", () => {
  const state = (): AppState => ({ ...createEmptyState(NOW), receivables: [receivable()] });
  const receive = (on: string) => receiveRepayment(state(), ID(1), 100, on, "web", TODAY);

  it.each(["2026-13-01", "2026-02-30", "26-11-01", "2026-11-1", "24/11/2026", "", "2026-11-24T10:00"])(
    "should reject the malformed or impossible date %j",
    (on) => {
      expect(receive(on)).toEqual({ ok: false, error: "วันที่ได้รับไม่ถูกต้อง" });
    },
  );

  it("should reject a date after today and accept today and the past", () => {
    expect(receive("2026-11-25")).toEqual({ ok: false, error: "วันที่ได้รับต้องไม่เป็นวันในอนาคต" });
    expect(receive(TODAY).ok).toBe(true);
    expect(receive("2026-11-20").ok).toBe(true);
  });

  it("should check the amount before the date", () => {
    expect(receiveRepayment(state(), ID(1), 0, "bad", "web", TODAY)).toEqual({ ok: false, error: "จำนวนเงินไม่ถูกต้อง" });
  });
});

describe("simulator strategy hints", () => {
  it("should describe the cash flow search budget with the number the solver really uses", () => {
    const hint = STRATEGIES.find((s) => s.id === "cashflow")?.hint ?? "";
    expect(hint).toContain(`${DEFAULT_NODE_BUDGET.toLocaleString("en-US")} โหนด`);
    expect(hint).toContain("คำเตือน");
  });

  it("should offer every strategy once with a non-empty hint", () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual(["snowball", "avalanche", "cashflow", "custom"]);
    expect(STRATEGIES.every((s) => s.hint.length > 0)).toBe(true);
    expect(STRATEGIES.find((s) => s.id === "avalanche")?.hint).toContain("APR");
  });
});

describe("watchExternal", () => {
  it("should replace the state and bump the replace epoch so forms remount, without persisting it back", () => {
    let push: (s: AppState) => void = () => {};
    const persist = vi.fn((): boolean => true);
    const store = createFintrackStore(createEmptyState(NOW), () => ({
      persist,
      flush: async () => true,
      watchExternal: (onState) => {
        push = onState;
        return () => {};
      },
    }), { today: TODAY });
    store.subscribe(() => {});
    const epoch = store.getState().replaceEpoch;
    const theirs = createNov2026State(NOW);
    push(theirs);
    expect(store.getState().state).toBe(theirs);
    expect(store.getState().replaceEpoch).toBe(epoch + 1);
    push(createEmptyState(NOW));
    expect(store.getState().replaceEpoch).toBe(epoch + 2);
    expect(persist).not.toHaveBeenCalled();
  });
});

describe("local store storage probe", () => {
  const depsWith = (storage: BrowserDeps["storage"] extends () => infer S ? S : never): BrowserDeps => ({
    storage: () => storage,
    subscribeStorage: () => () => {},
  });

  it("should treat storage that can be read as usable and never write while creating the store", () => {
    const setItem = vi.fn();
    const store = createLocalStore(depsWith({ getItem: vi.fn(() => null), setItem, removeItem: vi.fn() }), TODAY);
    expect(store.getState().persistenceOk).toBe(true);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("should flag storage whose read throws as unusable", () => {
    const getItem = vi.fn(() => {
      throw new Error("denied");
    });
    const store = createLocalStore(depsWith({ getItem, setItem: vi.fn(), removeItem: vi.fn() }), TODAY);
    expect(store.getState().persistenceOk).toBe(false);
  });

  it("should flag a missing storage object as unusable", () => {
    expect(createLocalStore(depsWith(null), TODAY).getState().persistenceOk).toBe(false);
  });

  it("should flip the flag only when a later write really fails", () => {
    const setItem = vi.fn();
    const store = createLocalStore(depsWith({ getItem: vi.fn(() => null), setItem, removeItem: vi.fn() }), TODAY);
    setItem.mockImplementation(() => {
      throw new Error("quota");
    });
    store.getState().updateSettings({ minReserveSatang: 1 });
    expect(store.getState().persistenceOk).toBe(false);
    setItem.mockImplementation(() => undefined);
    store.getState().updateSettings({ minReserveSatang: 2 });
    expect(store.getState().persistenceOk).toBe(true);
    expect(setItem).toHaveBeenLastCalledWith(LOCAL_KEY, expect.any(String));
  });
});

describe("imported debt codes", () => {
  const withCode = (code: string) => {
    const s = createNov2026State(NOW);
    s.debts[0] = { ...s.debts[0], code };
    return parseImport(exportJson(s));
  };

  it("should trim and upper-case a code the way the debt form does", () => {
    const r = withCode("  pn-001 ");
    expect(r.ok && r.state.debts[0].code).toBe("PN-001");
  });

  it("should reject two codes that only differ by case or padding", () => {
    const s = createNov2026State(NOW);
    s.debts[1] = { ...s.debts[1], code: ` ${s.debts[0].code.toLowerCase()}` };
    const r = parseImport(exportJson(s));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("ซ้ำ");
  });
});

describe("tryToBangkokWallClock", () => {
  it.each(["2026-11-24T10:00+0700", "2026-11-24T10:00:00-0500", "not a dateZ", "2026-13-45T10:00:00+07:00", "garbage+07:00"])(
    "should return null for %j",
    (value) => {
      expect(tryToBangkokWallClock(value)).toBeNull();
    },
  );

  it.each([
    ["2026-11-24T03:00:00Z", "2026-11-24T10:00"],
    ["2026-11-24T23:30:00-05:00", "2026-11-25T11:30"],
    ["2026-11-24T10:00:00+07:00", "2026-11-24T10:00"],
    ["2026-11-24T10:00:59", "2026-11-24T10:00"],
    ["2026-11-24", "2026-11-24T00:00"],
    ["2026-11-24T10:00", "2026-11-24T10:00"],
  ])("should convert %s to %s", (value, expected) => {
    expect(tryToBangkokWallClock(value)).toBe(expected);
  });

  it("should throw from the strict variant on a value it cannot use", () => {
    expect(() => toBangkokWallClock("2026-11-24T10:00+0700")).toThrow("Not a usable instant");
    expect(toBangkokWallClock("2026-11-24T03:00:00Z")).toBe("2026-11-24T10:00");
  });
});

describe("import datetime offset rules", () => {
  const payment = (s: AppState, paidAt: string) => ({
    id: ID(901), debtId: s.debts[0].id, month: "2026-11", kind: "installment" as const, amountSatang: 100, discountSatang: 0,
    paidAt, note: "", voidedAt: null, source: "web" as const,
  });
  const importPaidAt = (paidAt: string) => {
    const s = createNov2026State(NOW);
    s.payments = [payment(s, paidAt)];
    return parseImport(exportJson(s));
  };

  it.each(["2026-11-24T10:00+07:00", "2026-11-24T03:00:00Z", "2026-11-24T10:00:00.250+07:00", "2026-11-24T10:00"])(
    "should accept paidAt %s",
    (paidAt) => {
      expect(importPaidAt(paidAt).ok).toBe(true);
    },
  );

  it.each(["2026-11-24T10:00+0700", "2026-11-24T10:00+7", "2026-11-24T10:00+25:00", "2026-11-24T10:00+07:60", "2026-02-30T10:00", "2026-11-24T24:00", "24/11/2026 10:00"])(
    "should reject paidAt %s",
    (paidAt) => {
      const r = importPaidAt(paidAt);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toContain("payments.0.paidAt");
    },
  );

  it("should store an accepted offset time as Bangkok wall-clock", () => {
    const r = importPaidAt("2026-11-24T03:00:00Z");
    expect(r.ok && r.state.payments[0].paidAt).toBe("2026-11-24T10:00");
  });
});
