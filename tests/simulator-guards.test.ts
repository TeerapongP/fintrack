import { describe, expect, it } from "vitest";
import { applyScenario, EMPTY_SCENARIO, scenarioErrors } from "@/features/finance/domain/forecast";
import { debtBalance } from "@/features/finance/domain/schedule";
import {
  optimizeCashFlow, runSimulation, solveBranchAndBound, solveCashFlow, type SimInput, type SimItem,
} from "@/features/finance/domain/simulator";
import type { Debt } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";

const NOW = new Date("2026-11-24T00:00:00Z");
const MONTH = "2026-11";

const item = (id: string, cost: number, relief: number): SimItem => ({
  debt: { id } as Debt, balanceSatang: cost, discountSatang: 0, costSatang: cost, reliefSatang: relief,
});
const reliefOf = (items: SimItem[]) => items.reduce((a, i) => a + i.reliefSatang, 0);

const input = (over: Partial<SimInput>): SimInput => ({
  strategy: "snowball", lumpSumSatang: 5_000_000, extraMonthlySatang: 0, reserveSatang: 0,
  candidateIds: [], customIds: [], discounts: {}, currentMonth: MONTH, ...over,
});

describe("discount that is not smaller than the balance", () => {
  const state = createNov2026State(NOW);
  const debt = state.debts[0];
  const balance = debtBalance(debt, state.payments);

  it.each(["snowball", "cashflow", "custom"] as const)(
    "should exclude the debt and report an error when the %s discount equals the balance",
    (strategy) => {
      const r = runSimulation(state, input({
        strategy, candidateIds: [debt.id], customIds: [debt.id], discounts: { [debt.id]: balance },
      }));
      expect(r.items).toEqual([]);
      expect(r.costSatang).toBe(0);
      expect(r.closedCount).toBe(0);
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]).toContain(debt.name);
    },
  );

  it("should exclude the debt when the discount exceeds the balance", () => {
    const r = runSimulation(state, input({ candidateIds: [debt.id], discounts: { [debt.id]: balance + 1 } }));
    expect(r.items).toEqual([]);
    expect(r.errors).toHaveLength(1);
  });

  it("should keep the debt and report no error when the discount is one satang below the balance", () => {
    const r = runSimulation(state, input({ candidateIds: [debt.id], discounts: { [debt.id]: balance - 1 } }));
    expect(r.errors).toEqual([]);
    expect(r.items.map((i) => i.costSatang)).toEqual([1]);
  });

  it("should not create a free payoff in a scenario when the discount equals the balance", () => {
    const sc = { ...EMPTY_SCENARIO(MONTH), payoffDebtIds: [debt.id], payoffDiscounts: { [debt.id]: balance } };
    expect(applyScenario(state, sc).payments).toHaveLength(state.payments.length);
    expect(scenarioErrors(state, sc)).toHaveLength(1);
    const ok = { ...sc, payoffDiscounts: { [debt.id]: balance - 1 } };
    expect(applyScenario(state, ok).payments).toHaveLength(state.payments.length + 1);
    expect(scenarioErrors(state, ok)).toEqual([]);
  });
});

describe("branch and bound", () => {
  it("should stay exact when cost and relief products exceed the safe integer range", () => {
    let seed = 99;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 10; round++) {
      const items = Array.from({ length: 12 }, (_, i) => item(`b${i}`, 1_000_000_000 + rand(9_000_000_000), 1_000_000_000 + rand(9_000_000_000)));
      const budget = 15_000_000_000 + rand(20_000_000_000);
      const exact = reliefOf(optimizeCashFlow(items, budget));
      const bnb = solveBranchAndBound(items.filter((i) => i.costSatang <= budget), budget);
      expect(bnb.approximate).toBe(false);
      expect(reliefOf(bnb.items)).toBe(exact);
    }
  });

  it("should flag the result as approximate when the node cap is hit", () => {
    const items = Array.from({ length: 30 }, (_, i) => item(`n${i}`, 1000 + i * 7, 100 + (i % 5)));
    const capped = solveBranchAndBound(items, 12_000, 50);
    expect(capped.approximate).toBe(true);
    expect(capped.items.reduce((a, i) => a + i.costSatang, 0)).toBeLessThanOrEqual(12_000);
  });

  it("should not flag the result as approximate when the search finishes under the cap", () => {
    const items = Array.from({ length: 25 }, (_, i) => item(`n${i}`, 101, 10));
    const solved = solveCashFlow(items, 101 * 25 - 1);
    expect(solved.approximate).toBe(false);
    expect(solved.items).toHaveLength(24);
  });

  it("should surface the approximate flag in the simulation result when more than 20 candidates hit the node cap", () => {
    const base = createNov2026State(NOW);
    const debts = Array.from({ length: 25 }, (_, i): Debt => ({
      ...base.debts[0], id: `many-${i}`, code: `PN-${i}`, name: `หนี้ ${i}`,
      monthlyPaymentSatang: 100_000 + (i % 7) * 1_000, remainingInstallments: 10 + i, totalInstallments: 40, firstDueMonth: MONTH,
    }));
    const state = { ...base, debts, payments: [] };
    const run = (nodeBudget?: number) => runSimulation(state, input({
      strategy: "cashflow", lumpSumSatang: 20_000_000, candidateIds: debts.map((d) => d.id), nodeBudget,
    }));
    const capped = run(40);
    expect(capped.approximate).toBe(true);
    expect(capped.warnings.some((w) => w.includes("ผลลัพธ์อาจไม่ใช่ชุดที่ดีที่สุด"))).toBe(true);
    expect(capped.costSatang).toBeLessThanOrEqual(capped.budgetSatang);
    expect(run().approximate).toBe(false);
  });

  it("should not flag a small simulation as approximate", () => {
    const state = createNov2026State(NOW);
    const r = runSimulation(state, input({ strategy: "cashflow", candidateIds: state.debts.map((d) => d.id) }));
    expect(r.approximate).toBe(false);
  });

  it("should return the same pick when the same inputs are solved twice", () => {
    const items = Array.from({ length: 14 }, (_, i) => item(`c${i}`, 500 + i * 37, 40 + ((i * 13) % 90)));
    const first = optimizeCashFlow(items, 3000).map((i) => i.debt.id);
    expect(optimizeCashFlow(items, 3000).map((i) => i.debt.id)).toEqual(first);
  });
});
