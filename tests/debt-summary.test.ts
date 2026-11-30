import { describe, expect, it } from "vitest";
import { buildDebtOverview, UNCATEGORIZED_LABEL } from "@/features/finance/components/debt-summary";
import { summarizeDebt } from "@/features/finance/domain/schedule";
import type { Debt } from "@/features/finance/domain/types";

const debt = (id: string, provider: string, monthlyBaht: number, remaining: number): Debt => ({
  id, code: id.toUpperCase(), name: id, provider, group: "other",
  monthlyPaymentSatang: monthlyBaht * 100, remainingInstallments: remaining, totalInstallments: null,
  firstDueMonth: "2026-11", dueDay: null, aprPercent: null, allowPartial: false, shortTerm: true, paidOnBehalf: false, createdAt: "2026-11-01T00:00:00.000Z",
});

describe("buildDebtOverview", () => {
  it("should separate long-term from short-term debts, even for the same provider", () => {
    const car = { ...debt("car", "ไฟแนนซ์", 5908, 43), shortTerm: false };
    const dadCar = { ...debt("dad", "ไฟแนนซ์", 5908, 43), shortTerm: false };
    const o = buildDebtOverview({ debts: [car, dadCar, debt("pn", "PayNext", 1000, 6), debt("fin", "ไฟแนนซ์", 100, 2)], payments: [] });
    expect(o.byTerm.long).toEqual({ balance: 2 * 5908 * 43 * 100, monthly: 2 * 590800, count: 2 });
    expect(o.byTerm.short).toEqual({ balance: 600000 + 20000, monthly: 110000, count: 2 });
    expect(o.groups.filter((g) => g.label === "ไฟแนนซ์").map((g) => g.term).sort()).toEqual(["long", "short"]);
    expect(o.totalBalance).toBe(o.byTerm.long.balance + o.byTerm.short.balance);
  });

  it("should merge providers case-insensitively and compute totals from the debts", () => {
    const o = buildDebtOverview({ debts: [debt("a", "PayNext", 1000, 6), debt("b", " paynext ", 500, 2), debt("c", "SPayLater", 500, 4)], payments: [] });
    expect(o.groups.map((g) => [g.label, g.items.length, g.balance])).toEqual([["PayNext", 2, 700000], ["SPayLater", 1, 200000]]);
    expect(o.totalBalance).toBe(900000);
    expect(o.totalMonthly).toBe(200000);
    expect(o.activeCount).toBe(3);
  });

  it("should label empty and dash providers as uncategorized and share the total to 100%", () => {
    const o = buildDebtOverview({ debts: [debt("a", "", 100, 1), debt("b", "-", 300, 1), debt("c", "Central The 1", 600, 1)], payments: [] });
    const un = o.groups.find((g) => g.label === UNCATEGORIZED_LABEL);
    expect(un?.items).toHaveLength(2);
    expect(un?.accent).toBe("amber");
    expect(o.groups.find((g) => g.label === "Central The 1")?.accent).toBe("rose");
    expect(o.groups.reduce((a, g) => a + g.share, 0)).toBeCloseTo(100, 6);
  });

  it("should return no groups when every debt is paid off", () => {
    const o = buildDebtOverview({ debts: [debt("a", "PayNext", 100, 0)], payments: [] });
    expect(o.groups).toEqual([]);
    expect(o.totalBalance).toBe(0);
  });

  describe("paid on behalf", () => {
    const onBehalf = (id: string, monthlyBaht: number, remaining: number): Debt => ({ ...debt(id, "ไฟแนนซ์", monthlyBaht, remaining), shortTerm: false, paidOnBehalf: true });

    it("should split own and on-behalf aggregates while totals keep everything the user pays", () => {
      const own = { ...debt("own", "ไฟแนนซ์", 5908, 43), shortTerm: false };
      const o = buildDebtOverview({ debts: [own, onBehalf("dad", 5908, 43), debt("pn", "PayNext", 1000, 6)], payments: [] });
      expect(o.mine).toEqual({ balance: 5908 * 43 * 100 + 600000, monthly: 590800 + 100000, count: 2 });
      expect(o.onBehalf).toEqual({ balance: 5908 * 43 * 100, monthly: 590800, count: 1 });
      expect(o.totalMonthly).toBe(o.mine.monthly + o.onBehalf.monthly);
      expect(o.totalBalance).toBe(o.mine.balance + o.onBehalf.balance);
      expect(o.activeCount).toBe(3);
    });

    it("should report an empty on-behalf aggregate when no debt is flagged", () => {
      const o = buildDebtOverview({ debts: [debt("a", "PayNext", 1000, 6)], payments: [] });
      expect(o.onBehalf).toEqual({ balance: 0, monthly: 0, count: 0 });
      expect(o.mine).toEqual({ balance: o.totalBalance, monthly: o.totalMonthly, count: 1 });
    });

    it("should not count a paid-off on-behalf debt when the balance is zero", () => {
      const o = buildDebtOverview({ debts: [onBehalf("dad", 5908, 0), debt("a", "PayNext", 1000, 6)], payments: [] });
      expect(o.onBehalf.count).toBe(0);
      expect(o.mine.count).toBe(1);
    });
  });

  describe("blank provider fallback", () => {
    const blank = (id: string, provider: string, group: Debt["group"], code = id.toUpperCase()): Debt => ({ ...debt(id, provider, 100, 2), group, code });

    it("should merge a blank provider with group paynext into the PayNext provider group", () => {
      const o = buildDebtOverview({ debts: [debt("a", "PayNext", 100, 2), blank("b", "", "paynext")], payments: [] });
      expect(o.groups.map((g) => [g.label, g.items.length])).toEqual([["PayNext", 2]]);
    });

    it("should merge a dash provider with code prefix PN- case-insensitively when the group is other", () => {
      const o = buildDebtOverview({ debts: [debt("a", " paynext ", 100, 2), blank("b", "-", "other", "pn-011"), blank("c", "", "other", "PN-009")], payments: [] });
      expect(o.groups).toHaveLength(1);
      expect(o.groups[0].items).toHaveLength(3);
      expect(o.groups[0].accent).toBe("indigo");
    });

    it("should map SPL- and SP- prefixes to SPayLater", () => {
      const o = buildDebtOverview({ debts: [blank("a", "", "other", "SPL-CPU"), blank("b", "-", "other", "sp-1"), debt("c", "SPayLater", 100, 2)], payments: [] });
      expect(o.groups.map((g) => [g.label, g.items.length])).toEqual([["SPayLater", 3]]);
    });

    it("should stay uncategorized when the group is other and the code has no known prefix", () => {
      const o = buildDebtOverview({ debts: [blank("a", "", "other", "XYZ-1"), blank("b", "-", "other", "XYZ-2")], payments: [] });
      expect(o.groups.map((g) => [g.label, g.items.length])).toEqual([[UNCATEGORIZED_LABEL, 2]]);
    });

    it("should show the canonical label in either debt order when explicit providers differ in case", () => {
      const a = debt("a", "PAYNEXT ", 100, 2);
      const b = blank("b", "", "paynext");
      const labels = [[a, b], [b, a]].map((debts) => buildDebtOverview({ debts, payments: [] }).groups.map((g) => g.label));
      expect(labels).toEqual([["PayNext"], ["PayNext"]]);
    });

    it("should treat a minus sign or en dash provider as blank", () => {
      const o = buildDebtOverview({ debts: [blank("a", "\u2212", "other", "XYZ-1"), blank("b", " \u2013 ", "other", "XYZ-2")], payments: [] });
      expect(o.groups.map((g) => g.label)).toEqual([UNCATEGORIZED_LABEL]);
    });

    it("should keep short and long term separate when blank-provider debts resolve to PayNext", () => {
      const o = buildDebtOverview({ debts: [blank("a", "", "paynext"), { ...blank("b", "-", "paynext"), shortTerm: false }], payments: [] });
      expect(o.groups.map((g) => [g.label, g.term]).sort()).toEqual([["PayNext", "long"], ["PayNext", "short"]]);
    });
  });
});

describe("buildDebtOverview group progress", () => {
  const withTotal = (d: Debt, total: number): Debt => ({ ...d, totalInstallments: total });
  const progressOf = (debts: Debt[]) => buildDebtOverview({ debts, payments: [] }).groups.map((g) => g.progress);

  it("should give about 26.7 progress when a single debt has 16 of 60 installments paid", () => {
    const [progress] = progressOf([withTotal(debt("a", "PayNext", 1000, 44), 60)]);
    expect(progress).toBeCloseTo(26.67, 1);
  });

  it("should weight progress by monthly amount when a group mixes debts", () => {
    // 1000/mo: 5 of 10 paid; 3000/mo: 1 of 10 paid -> (5*1000 + 1*3000) / (10*1000 + 10*3000) = 20%
    const [progress] = progressOf([withTotal(debt("a", "PayNext", 1000, 5), 10), withTotal(debt("b", "PayNext", 3000, 9), 10)]);
    expect(progress).toBeCloseTo(20, 6);
  });

  it("should give 0 progress when nothing has been paid", () => {
    expect(progressOf([withTotal(debt("a", "PayNext", 1000, 12), 12)])).toEqual([0]);
    expect(progressOf([debt("b", "PayNext", 1000, 12)])).toEqual([0]);
  });

  it("should never exceed 100 when the remaining count is inconsistent with the total", () => {
    const [progress] = progressOf([withTotal(debt("a", "PayNext", 1000, 1), 0)]);
    expect(progress).toBeLessThanOrEqual(100);
    expect(progress).toBeGreaterThanOrEqual(0);
  });

  it("should keep shares summing to 100 across groups when progress differs per group", () => {
    const o = buildDebtOverview({ debts: [withTotal(debt("a", "PayNext", 1000, 5), 10), withTotal(debt("b", "SPayLater", 500, 4), 8), debt("c", "Central", 300, 3)], payments: [] });
    expect(o.groups.reduce((a, g) => a + g.share, 0)).toBeCloseTo(100, 6);
  });

  it("should agree with summarizeDebt progressPct when a group has a single debt", () => {
    const d = withTotal(debt("a", "PayNext", 1000, 44), 60);
    const [progress] = progressOf([d]);
    expect(Math.round(progress)).toBe(summarizeDebt(d, []).progressPct);
  });
});
