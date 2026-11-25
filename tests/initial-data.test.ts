import { describe, expect, it } from "vitest";
import { computeKpis, monthSummary } from "@/features/finance/domain/cashflow";
import { markInstallmentPaid, partialPay, payOffDebt, undoPayment } from "@/features/finance/domain/commands";
import { buildForecast, applyScenario, EMPTY_SCENARIO } from "@/features/finance/domain/forecast";
import { formatTHB, toSatang } from "@/features/finance/domain/money";
import { createNov2026State } from "./fixtures/nov-2026";
import { debtBalance, totalDebtBalance, totalDebtOutflow } from "@/features/finance/domain/schedule";

const NOW = new Date("2026-11-24T10:00:00");
const NOV = "2026-11";

describe("initial financial data", () => {
  const state = createNov2026State(NOW);

  it("should keep the net salary as the income base when computing November income", () => {
    expect(monthSummary(state, NOV).incomeSatang).toBe(toSatang("39115.75"));
  });

  it("should total PayNext at 23,456.68", () => {
    const total = state.debts.filter((d) => d.group === "paynext").reduce((a, d) => a + debtBalance(d, state.payments), 0);
    expect(total).toBe(toSatang("23456.68"));
  });

  it("should total SPayLater at 3,219.92", () => {
    const total = state.debts.filter((d) => d.group === "spaylater").reduce((a, d) => a + debtBalance(d, state.payments), 0);
    expect(total).toBe(toSatang("3219.92"));
  });

  it("should total other installments at 21,351.00", () => {
    const total = state.debts
      .filter((d) => !["paynext", "spaylater"].includes(d.group))
      .reduce((a, d) => a + debtBalance(d, state.payments), 0);
    expect(total).toBe(toSatang("21351"));
  });

  it("should total short-term debt at 48,027.60", () => {
    expect(totalDebtBalance(state, { shortTermOnly: true })).toBe(toSatang("48027.60"));
    expect(state.settings.baselineDebtSatang).toBe(toSatang("48027.60"));
  });

  it("should have a first-month debt burden of 13,902.78", () => {
    expect(totalDebtOutflow(state, NOV)).toBe(toSatang("13902.78"));
  });

  it("should leave 6,304.97 after expenses, living budget and debts", () => {
    const s = monthSummary(state, NOV);
    expect(s.plannedFreeSatang).toBe(toSatang("6304.97"));
    expect(s.availableSatang).toBe(toSatang("6304.97"));
  });

  it("should format money with two decimals", () => {
    expect(formatTHB(toSatang("48027.6"))).toBe("฿48,027.60");
  });

  it("should expose KPIs without hardcoded values", () => {
    const k = computeKpis(state, NOV);
    expect(k.debtBurden).toBe(toSatang("13902.78"));
    expect(k.actualExpense).toBe(0);
    expect(k.actualSavings).toBe(0);
    expect(k.dtiPct).toBe(35.5);
  });
});

describe("debt payments", () => {
  const base = createNov2026State(NOW);
  const pn1 = base.debts.find((d) => d.code === "PN-001")!;

  it("should reduce the balance when an installment is marked paid", () => {
    const r = markInstallmentPaid(base, pn1.id, NOV, NOW.toISOString());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(debtBalance(pn1, r.state.payments)).toBe(toSatang("4252"));
  });

  it("should refuse to pay the same installment twice", () => {
    const first = markInstallmentPaid(base, pn1.id, NOV, NOW.toISOString());
    if (!first.ok) throw new Error("setup");
    const second = markInstallmentPaid(first.state, pn1.id, NOV, NOW.toISOString());
    expect(second.ok).toBe(false);
  });

  it("should restore the balance when a payment is undone", () => {
    const paid = markInstallmentPaid(base, pn1.id, NOV, NOW.toISOString());
    if (!paid.ok || !paid.payment) throw new Error("setup");
    const undone = undoPayment(paid.state, paid.payment.id, NOW.toISOString());
    if (!undone.ok) throw new Error("setup");
    expect(debtBalance(pn1, undone.state.payments)).toBe(toSatang("5315"));
    // and the installment can be paid again
    expect(markInstallmentPaid(undone.state, pn1.id, NOV, NOW.toISOString()).ok).toBe(true);
  });

  it("should close one PayNext debt without touching the others", () => {
    const r = payOffDebt(base, pn1.id, NOV, NOW.toISOString());
    if (!r.ok) throw new Error("setup");
    expect(debtBalance(pn1, r.state.payments)).toBe(0);
    expect(totalDebtBalance(r.state, { shortTermOnly: true })).toBe(toSatang("48027.60") - toSatang("5315"));
    // November cash-out for that debt is the payoff amount, later months are zero
    expect(totalDebtOutflow(r.state, "2026-12")).toBe(totalDebtOutflow(base, "2026-12") - toSatang("1063"));
  });

  it("should allow partial payment only on debts that support it and never go negative", () => {
    const cpu = base.debts.find((d) => d.code === "SPL-CPU")!;
    expect(partialPay(base, pn1.id, NOV, 100, NOW.toISOString()).ok).toBe(false);
    const half = partialPay(base, cpu.id, NOV, toSatang("1000"), NOW.toISOString());
    if (!half.ok) throw new Error("setup");
    expect(debtBalance(cpu, half.state.payments)).toBe(toSatang("1251.57"));
    expect(partialPay(half.state, cpu.id, NOV, toSatang("5000"), NOW.toISOString()).ok).toBe(false);
  });
});

describe("forecast", () => {
  const state = createNov2026State(NOW);
  const rows = buildForecast(state, { months: 24, currentMonth: NOV });

  it("should produce 24 months", () => {
    expect(rows).toHaveLength(24);
  });

  it("should stop generating installments once each debt ends", () => {
    // PN-008 (2 left) ends Dec; SPayLater is Nov only; PN-003..006 end Feb; PN-001/2/7 end Mar
    expect(rows[0].spaylater).toBe(toSatang("3219.92"));
    expect(rows[1].spaylater).toBe(0);
    expect(rows[0].paynext).toBe(toSatang("5483.86"));
    expect(rows[2].paynext).toBe(toSatang("5483.86") - toSatang("515"));
    expect(rows[5].paynext).toBe(0); // after March, only April+ ... all PayNext done
  });

  it("should reach zero debt and then expense equals fixed + living only", () => {
    const last = rows[rows.length - 1];
    expect(last.debtBalance).toBe(0);
    expect(last.debtTotal).toBe(0);
    expect(last.totalExpense).toBe(toSatang("18908"));
  });

  it("should accumulate savings from monthly leftover", () => {
    let acc = 0;
    for (const r of rows) {
      acc += r.remaining;
      expect(r.savings).toBe(acc);
    }
  });

  it("should not change the real state when a scenario is applied", () => {
    const sc = { ...EMPTY_SCENARIO(NOV), salaryDelta: toSatang("5000"), carFullPayment: true };
    const modified = applyScenario(state, sc);
    expect(monthSummary(modified, NOV).incomeSatang).toBe(toSatang("44115.75"));
    expect(monthSummary(state, NOV).incomeSatang).toBe(toSatang("39115.75"));
    expect(monthSummary(modified, NOV).budgetedFixedSatang).toBe(toSatang("6000") + toSatang("11816"));
  });
});
