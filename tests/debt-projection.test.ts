import { describe, expect, it } from "vitest";
import { buildDebtOverview } from "@/features/finance/components/debt-summary";
import { summarizeDebt, totalDebtBalance } from "@/features/finance/domain/schedule";
import type { Debt, DebtPayment } from "@/features/finance/domain/types";

const debt: Debt = {
  id: "a", code: "A", name: "a", provider: "PayNext", group: "other",
  monthlyPaymentSatang: 100_000, remainingInstallments: 5, totalInstallments: null,
  firstDueMonth: "2026-12", dueDay: null, aprPercent: null, allowPartial: true, shortTerm: true, paidOnBehalf: false, createdAt: "2026-12-01T00:00:00.000Z",
};

const partial: DebtPayment = {
  id: "p", debtId: "a", kind: "partial", month: "2026-12", amountSatang: 150_000,
  paidAt: "2026-12-10T10:00:00+07:00", source: "web", voidedAt: null, discountSatang: 0, note: "",
};

describe("projected debt balance", () => {
  it("should drop one installment per month assumed paid", () => {
    const balances = ["2026-12", "2027-01", "2027-04", "2027-09"].map((m) => summarizeDebt(debt, [], m).balance);
    expect(balances).toEqual([400_000, 300_000, 0, 0]);
  });

  it("should keep the actual balance when no month is assumed paid", () => {
    expect(summarizeDebt(debt, []).balance).toBe(500_000);
  });

  it("should not subtract a partial payment twice", () => {
    const balances = ["2027-01", "2027-02", "2027-03"].map((m) => summarizeDebt(debt, [partial], m).balance);
    expect(balances).toEqual([150_000, 50_000, 0]);
  });

  it("should project the header total and the overview the same way", () => {
    const state = { debts: [debt], payments: [] };
    expect(totalDebtBalance(state, { assumePaidThrough: "2027-01" })).toBe(300_000);
    expect(buildDebtOverview(state, "2027-01").totalBalance).toBe(300_000);
    expect(buildDebtOverview(state, "2027-05").groups).toEqual([]);
  });

  it("should still count the installment in the month a debt is due to finish", () => {
    const overview = buildDebtOverview({ debts: [debt], payments: [] }, "2027-04");
    expect([overview.totalBalance, overview.totalMonthly, overview.activeCount]).toEqual([0, 100_000, 1]);
  });
});
