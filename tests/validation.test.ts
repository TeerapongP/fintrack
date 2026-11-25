import { describe, expect, it } from "vitest";
import { computeKpis, monthSummary } from "@/features/finance/domain/cashflow";
import { buildForecast } from "@/features/finance/domain/forecast";
import { markInstallmentPaid, partialPay, payOffDebt, undoPayment } from "@/features/finance/domain/commands";
import { toSatang } from "@/features/finance/domain/money";
import { createNov2026State } from "./fixtures/nov-2026";
import { debtBalance, totalDebtBalance } from "@/features/finance/domain/schedule";
import { optimizeCashFlow, runSimulation } from "@/features/finance/domain/simulator";

const M = "2026-11";
const seed = () => createNov2026State(new Date("2026-11-24T00:00:00Z"));
const byGroup = (s: ReturnType<typeof seed>, g: string) =>
  totalDebtBalance({ debts: s.debts.filter((d) => d.group === g), payments: s.payments });

describe("initial validation (Nov 2026)", () => {
  it("should match PayNext balance 23,456.68", () => expect(byGroup(seed(), "paynext")).toBe(toSatang("23456.68")));
  it("should match SPayLater balance 3,219.92", () => expect(byGroup(seed(), "spaylater")).toBe(toSatang("3219.92")));
  it("should match short-term debt 48,027.60", () =>
    expect(totalDebtBalance(seed(), { shortTermOnly: true })).toBe(toSatang("48027.60")));
  it("should match first-month debt burden 13,902.78", () =>
    expect(monthSummary(seed(), M).debtBurdenSatang).toBe(toSatang("13902.78")));
  it("should match leftover 6,304.97", () => expect(monthSummary(seed(), M).availableSatang).toBe(toSatang("6304.97")));
  it("should store baseline debt equal to computed total", () =>
    expect(seed().settings.baselineDebtSatang).toBe(toSatang("48027.60")));
});

describe("initial validation, computed from the fixture rows without the production functions", () => {
  const owedBy = (pick: (group: string) => boolean) =>
    seed().debts.filter((d) => pick(d.group)).reduce((sum, d) => sum + d.monthlyPaymentSatang * d.remainingInstallments, 0);

  it("should owe 23,456.68 to PayNext, 3,219.92 to SPayLater and 21,351.00 to everything else", () => {
    expect(owedBy((g) => g === "paynext")).toBe(2_345_668);
    expect(owedBy((g) => g === "spaylater")).toBe(321_992);
    expect(owedBy((g) => g !== "paynext" && g !== "spaylater")).toBe(2_135_100);
    expect(owedBy(() => true)).toBe(4_802_760);
  });

  it("should agree with the production balances", () => {
    expect(byGroup(seed(), "paynext")).toBe(2_345_668);
    expect(byGroup(seed(), "spaylater")).toBe(321_992);
  });
});

describe("debt commands", () => {
  it("should reduce balance and refuse double payment", () => {
    const s = seed();
    const d = s.debts[0];
    const r = markInstallmentPaid(s, d.id, M, "2026-11-25T10:00");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(debtBalance(d, r.state.payments)).toBe(toSatang("4252"));
    expect(markInstallmentPaid(r.state, d.id, M, "2026-11-25T10:00").ok).toBe(false);
  });
  it("should restore balance after undo", () => {
    const s = seed();
    const r = markInstallmentPaid(s, s.debts[0].id, M, "x");
    if (!r.ok || !r.payment) throw new Error("fail");
    const u = undoPayment(r.state, r.payment.id, "y");
    if (!u.ok) throw new Error("fail");
    expect(totalDebtBalance(u.state, { shortTermOnly: true })).toBe(toSatang("48027.60"));
  });
  it("should zero balance on payoff and never go negative", () => {
    const s = seed();
    const r = payOffDebt(s, s.debts[0].id, M, "x");
    if (!r.ok) throw new Error("fail");
    expect(debtBalance(s.debts[0], r.state.payments)).toBe(0);
    expect(payOffDebt(r.state, s.debts[0].id, M, "x").ok).toBe(false);
  });
  it("should reject partial on non-partial debts and over-balance amounts", () => {
    const s = seed();
    expect(partialPay(s, s.debts[0].id, M, 100, "x").ok).toBe(false);
    const spl = s.debts.find((d) => d.code === "SPL-CPU")!;
    expect(partialPay(s, spl.id, M, toSatang("999999"), "x").ok).toBe(false);
    const ok = partialPay(s, spl.id, M, toSatang("1000"), "x");
    if (!ok.ok) throw new Error("fail");
    expect(debtBalance(spl, ok.state.payments)).toBe(toSatang("1251.57"));
  });
});

describe("forecast", () => {
  it("should stop installments when debts end and be debt-free", () => {
    const rows = buildForecast(seed(), { months: 24, currentMonth: M });
    expect(rows).toHaveLength(24);
    expect(rows[0].debtTotal).toBe(toSatang("13902.78"));
    expect(rows[1].spaylater).toBe(0);
    expect(rows[8].debtTotal).toBe(0);
    expect(rows[23].debtBalance).toBe(0);
  });
});

describe("simulator", () => {
  it("should choose the brute-force optimal knapsack set when budget is 5000 baht", () => {
    const s = seed();
    const items = s.debts.map((d) => ({
      debt: d, balanceSatang: debtBalance(d, s.payments), discountSatang: 0,
      costSatang: debtBalance(d, s.payments), reliefSatang: d.monthlyPaymentSatang,
    }));
    const budget = toSatang("5000");
    const pick = optimizeCashFlow(items, budget);
    expect(pick.reduce((a, i) => a + i.costSatang, 0)).toBeLessThanOrEqual(budget);
    const relief = pick.reduce((a, i) => a + i.reliefSatang, 0);

    let optimum = 0;
    for (let mask = 0; mask < 1 << items.length; mask++) {
      let cost = 0, gain = 0;
      for (let i = 0; i < items.length; i++) if (mask & (1 << i)) { cost += items[i].costSatang; gain += items[i].reliefSatang; }
      if (cost <= budget && gain > optimum) optimum = gain;
    }
    expect(relief).toBe(optimum);
  });
  it("should not claim interest savings without confirmed discounts", () => {
    const s = seed();
    const r = runSimulation(s, {
      strategy: "snowball", lumpSumSatang: toSatang("5000"), extraMonthlySatang: 0, reserveSatang: 0,
      candidateIds: s.debts.map((d) => d.id), customIds: [], discounts: {}, currentMonth: M,
    });
    expect(r.interestSavedSatang).toBeNull();
  });
  it("should block avalanche without APR", () => {
    const s = seed();
    const r = runSimulation(s, {
      strategy: "avalanche", lumpSumSatang: toSatang("5000"), extraMonthlySatang: 0, reserveSatang: 0,
      candidateIds: s.debts.map((d) => d.id), customIds: [], discounts: {}, currentMonth: M,
    });
    expect(r.error).not.toBeNull();
  });
});

describe("kpis", () => {
  it("should compute DTI from debt burden / income", () => {
    const k = computeKpis(seed(), M);
    expect(k.dtiPct).toBe(35.5);
  });
});
