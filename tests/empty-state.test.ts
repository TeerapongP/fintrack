import { describe, expect, it } from "vitest";
import { rowsToState, stateToRows } from "@/features/finance/data/mappers";
import { bangkokMonth, bangkokNowISO, bangkokToday } from "@/features/finance/domain/bangkok-time";
import { actualSavings, computeKpis, monthSummary } from "@/features/finance/domain/cashflow";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import {
  applyScenario, buildForecast, debtFreeMonth, EMPTY_SCENARIO, firstMonthReaching,
} from "@/features/finance/domain/forecast";
import { buildInsights } from "@/features/finance/domain/insights";
import { exportJson, parseImport, transactionsToCsv } from "@/features/finance/domain/serialization";
import { runSimulation, type Strategy } from "@/features/finance/domain/simulator";
import { totalDebtBalance } from "@/features/finance/domain/schedule";

const NOW = new Date("2026-11-24T00:00:00Z");
const MONTH = "2026-11";

function nonFinitePaths(value: unknown, path = "$"): string[] {
  if (typeof value === "number") return Number.isFinite(value) ? [] : [`${path}=${value}`];
  if (Array.isArray(value)) return value.flatMap((v, i) => nonFinitePaths(v, `${path}[${i}]`));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => nonFinitePaths(v, `${path}.${k}`));
  }
  return [];
}

describe("createEmptyState", () => {
  it("should contain no personal data when a user starts fresh", () => {
    const s = createEmptyState(NOW);
    expect(s.settings).toMatchObject({
      grossSalarySatang: 0, netSalarySatang: 0, pvdMonthlySatang: 0, openingSavingsSatang: 0,
      minReserveSatang: 0, extraIncomeMonthlySatang: 0, carFullPaymentSatang: 0, baselineDebtSatang: 0,
      planStartMonth: "2026-11",
    });
    expect([s.budgetItems, s.debts, s.payments, s.transactions, s.receivables, s.receivableRepayments].map((l) => l.length))
      .toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("should contain only the product default goals when a user starts fresh", () => {
    const goals = createEmptyState(NOW).goals;
    expect(goals.map((g) => [g.kind, g.targetSatang])).toEqual([
      ["emergency_level", 1_000_000], ["emergency_level", 3_000_000],
      ["emergency_level", 10_000_000], ["emergency_level", 15_000_000], ["debt_free", 0],
    ]);
    expect(goals.map((g) => g.sortOrder)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(goals.map((g) => g.id)).size).toBe(5);
  });

  it("should use the Bangkok month when the device clock is still in the previous month", () => {
    expect(createEmptyState(new Date("2026-10-31T18:30:00Z")).settings.planStartMonth).toBe("2026-11");
    expect(createEmptyState(new Date("2026-10-31T16:59:00Z")).settings.planStartMonth).toBe("2026-10");
  });
});

describe("empty state calculations", () => {
  const empty = createEmptyState(NOW);

  it("should keep every KPI finite and zero when there is no income", () => {
    const k = computeKpis(empty, MONTH);
    expect(nonFinitePaths(k)).toEqual([]);
    expect(k).toMatchObject({ income: 0, savingsRatePct: 0, dtiPct: 0, totalDebt: 0, shortTermDebt: 0 });
  });

  it("should keep the month summary finite when there are no budget items", () => {
    expect(nonFinitePaths(monthSummary(empty, MONTH))).toEqual([]);
    expect(actualSavings(empty, MONTH)).toBe(0);
    expect(totalDebtBalance(empty)).toBe(0);
  });

  it("should produce a finite 36 month forecast and no debt-free month when there are no debts", () => {
    const rows = buildForecast(empty, { months: 36, currentMonth: MONTH });
    expect(rows).toHaveLength(36);
    expect(nonFinitePaths(rows)).toEqual([]);
    expect(rows.every((r) => r.income === 0 && r.debtBalance === 0 && r.savings === 0)).toBe(true);
    expect(debtFreeMonth(empty)).toBeNull();
    expect(firstMonthReaching(rows, 1_000_000)).toBeNull();
  });

  it("should build insights without NaN or Infinity text when the state is empty", () => {
    const rows = buildForecast(empty, { months: 36, currentMonth: MONTH });
    const text = buildInsights(empty, MONTH, MONTH, rows).map((i) => i.text).join("\n");
    expect(text).not.toMatch(/NaN|Infinity|undefined/);
  });

  it.each<Strategy>(["snowball", "avalanche", "cashflow", "custom"])(
    "should simulate the %s strategy without crashing when there are no debts",
    (strategy) => {
      const r = runSimulation(empty, {
        strategy, lumpSumSatang: 500000, extraMonthlySatang: 100000, reserveSatang: 0,
        candidateIds: [], customIds: [], discounts: {}, currentMonth: MONTH,
      });
      expect(nonFinitePaths({ ...r, items: [] })).toEqual([]);
      expect(r.items).toEqual([]);
      expect(r.approximate).toBe(false);
    },
  );

  it("should apply an empty scenario and a salary scenario without NaN", () => {
    expect(nonFinitePaths(buildForecast(applyScenario(empty, EMPTY_SCENARIO(MONTH)), { months: 12, currentMonth: MONTH }))).toEqual([]);
    const sc = { ...EMPTY_SCENARIO(MONTH), salaryDelta: 3_000_000, rentDelta: 500_000, fuelMonthly: 100_000, carFullPayment: true };
    expect(nonFinitePaths(buildForecast(applyScenario(empty, sc), { months: 12, currentMonth: MONTH }))).toEqual([]);
  });

  it("should export, import, serialize rows and export CSV when the state is empty", () => {
    const parsed = parseImport(exportJson(empty));
    expect(parsed.ok).toBe(true);
    expect(rowsToState(stateToRows(empty, "00000000-0000-4000-8000-000000000001"))).toEqual(empty);
    expect(transactionsToCsv(empty)).toContain("date,time,type");
  });
});

describe("bangkok time", () => {
  it("should format Bangkok wall-clock when the device is in another zone", () => {
    const instant = new Date("2026-11-24T17:30:00Z");
    expect(bangkokNowISO(instant)).toBe("2026-11-25T00:30");
    expect(bangkokToday(instant)).toBe("2026-11-25");
    expect(bangkokMonth(new Date("2026-11-30T17:00:00Z"))).toBe("2026-12");
  });

  it("should print midnight as 00 and not 24 when the hour is zero", () => {
    expect(bangkokNowISO(new Date("2026-11-24T17:00:00Z"))).toBe("2026-11-25T00:00");
  });
});
