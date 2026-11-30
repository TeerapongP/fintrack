import { describe, expect, it } from "vitest";
import { buildDebtOverview, UNCATEGORIZED_LABEL } from "@/features/finance/components/debt-summary";
import type { Debt } from "@/features/finance/domain/types";

const debt = (id: string, provider: string, monthlyBaht: number, remaining: number): Debt => ({
  id, code: id.toUpperCase(), name: id, provider, group: "other",
  monthlyPaymentSatang: monthlyBaht * 100, remainingInstallments: remaining, totalInstallments: null,
  firstDueMonth: "2026-11", dueDay: null, aprPercent: null, allowPartial: false, shortTerm: true, createdAt: "2026-11-01T00:00:00.000Z",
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
});
