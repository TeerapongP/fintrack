import { describe, expect, it } from "vitest";
import {
  addAsset, ASSET_CATEGORIES, ASSET_GROUPS, assetHistorySeries, assetValueAt, categoryInfo, financialRatios, groupAssets, liquidAssets,
  MAX_ASSET_HISTORY, normalizeHistory, ownMonthlyOutflow, recordValue, removeAsset, sharePct, summarizeNetWorth, totalAssets, updateAsset, validateAssetInput,
  type AssetInput, type RatioInput,
} from "@/features/finance/domain/assets";
import { monthSummary } from "@/features/finance/domain/cashflow";
import { MAX_SATANG } from "@/features/finance/domain/limits";
import { totalDebtBalance } from "@/features/finance/domain/schedule";
import type { AppState, Asset, AssetCategory } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";

const NOW = "2026-11-24T03:00:00.000Z";
const LATER = "2026-12-05T03:00:00.000Z";
const A1 = "30000000-0000-4000-8000-000000000001";
const A2 = "30000000-0000-4000-8000-000000000002";

const asset = (id: string, category: AssetCategory, valueSatang: number, over: Partial<Asset> = {}): Asset => ({
  id, name: `asset ${id.slice(-2)}`, category, valueSatang, note: "", history: [{ month: "2026-11", valueSatang }],
  createdAt: NOW, updatedAt: NOW, ...over,
});

const input = (over: Partial<AssetInput> = {}): AssetInput => ({ name: "บัญชีออมทรัพย์", category: "deposit", valueSatang: 1_000_000, note: "", ...over });

const baseState = (assets: Asset[] = []): AppState => ({ ...createNov2026State(new Date(NOW)), assets });

const ratioInput = (over: Partial<RatioInput> = {}): RatioInput => ({
  liquidAssetsSatang: 0, totalAssetsSatang: 0, debtSatang: 0, netWorthSatang: 0, monthlyOutflowSatang: 0, savingsRatePct: null, ...over,
});

describe("asset categories", () => {
  it("should list every sheet category once with a Thai label and a known group when the canonical list is read", () => {
    const ids = ASSET_CATEGORIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(12);
    for (const c of ASSET_CATEGORIES) {
      expect(c.label.length).toBeGreaterThan(0);
      expect(ASSET_GROUPS.map((g) => g.id)).toContain(c.group);
    }
  });

  it("should mark only cash, deposits and money market funds as liquid when the liquid flag is read", () => {
    expect(ASSET_CATEGORIES.filter((c) => c.liquid).map((c) => c.id)).toEqual(["cash", "deposit", "money_market"]);
    expect(ASSET_CATEGORIES.filter((c) => c.liquid).every((c) => c.group === "liquid")).toBe(true);
  });

  it("should return the matching label when a category id is looked up", () => {
    expect(categoryInfo("gold").label).toBe("ทองคำ");
    expect(categoryInfo("retirement_fund").label).toContain("RMF");
  });
});

describe("validateAssetInput", () => {
  it("should accept a valid asset when every field is in range", () => {
    expect(validateAssetInput(input())).toBeNull();
  });

  it("should accept a zero value when the asset is worth nothing", () => {
    expect(validateAssetInput(input({ valueSatang: 0 }))).toBeNull();
  });

  it("should accept the largest safe satang value when the value is at the limit", () => {
    expect(validateAssetInput(input({ valueSatang: MAX_SATANG }))).toBeNull();
  });

  it("should reject the name when it is blank after trimming", () => {
    expect(validateAssetInput(input({ name: "   " }))?.field).toBe("name");
  });

  it("should reject the name when it is longer than 200 characters", () => {
    expect(validateAssetInput(input({ name: "ก".repeat(201) }))?.field).toBe("name");
    expect(validateAssetInput(input({ name: "ก".repeat(200) }))).toBeNull();
  });

  it("should reject the value when it is negative", () => {
    expect(validateAssetInput(input({ valueSatang: -1 }))?.field).toBe("value");
  });

  it("should reject the value when it is not whole satang", () => {
    expect(validateAssetInput(input({ valueSatang: 10.5 }))?.field).toBe("value");
  });

  it("should reject the value when it is past the safe integer range", () => {
    expect(validateAssetInput(input({ valueSatang: MAX_SATANG + 2 }))?.field).toBe("value");
  });

  it("should reject the category when it is not in the canonical list", () => {
    expect(validateAssetInput(input({ category: "stamps" as AssetCategory }))?.field).toBe("category");
  });

  it("should reject the note when it is longer than 1000 characters", () => {
    expect(validateAssetInput(input({ note: "x".repeat(1001) }))?.field).toBe("note");
  });
});

describe("addAsset", () => {
  it("should append a trimmed asset with a first history point when the input is valid", () => {
    const res = addAsset(baseState(), A1, input({ name: "  กองทุน  ", note: " ระยะยาว " }), "2026-11", NOW);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state.assets).toHaveLength(1);
    expect(res.asset).toMatchObject({ id: A1, name: "กองทุน", note: "ระยะยาว", valueSatang: 1_000_000, createdAt: NOW, updatedAt: NOW });
    expect(res.asset.history).toEqual([{ month: "2026-11", valueSatang: 1_000_000 }]);
  });

  it("should leave the state untouched when the input is invalid", () => {
    const state = baseState();
    const res = addAsset(state, A1, input({ name: "" }), "2026-11", NOW);
    expect(res).toMatchObject({ ok: false, field: "name" });
    expect(state.assets).toEqual([]);
  });

  it("should refuse a second add when the id already exists", () => {
    const res = addAsset(baseState([asset(A1, "cash", 100)]), A1, input(), "2026-11", NOW);
    expect(res).toMatchObject({ ok: false, field: "general" });
  });
});

describe("updateAsset", () => {
  it("should add a snapshot for the new month when the value changes in a later month", () => {
    const res = updateAsset(baseState([asset(A1, "deposit", 1_000_000)]), A1, input({ valueSatang: 1_250_000 }), "2026-12", LATER);
    if (!res.ok) throw new Error(res.error);
    expect(res.asset.history).toEqual([{ month: "2026-11", valueSatang: 1_000_000 }, { month: "2026-12", valueSatang: 1_250_000 }]);
    expect(res.asset.updatedAt).toBe(LATER);
    expect(res.asset.createdAt).toBe(NOW);
  });

  it("should overwrite the snapshot of the same month when the value changes twice in one month", () => {
    const once = updateAsset(baseState([asset(A1, "deposit", 1_000_000)]), A1, input({ valueSatang: 900_000 }), "2026-11", LATER);
    if (!once.ok) throw new Error(once.error);
    const twice = updateAsset(once.state, A1, input({ valueSatang: 800_000 }), "2026-11", LATER);
    if (!twice.ok) throw new Error(twice.error);
    expect(twice.asset.history).toEqual([{ month: "2026-11", valueSatang: 800_000 }]);
  });

  it("should keep the history when only the name or note changes in a month that already has a snapshot", () => {
    const original = asset(A1, "deposit", 1_000_000);
    const res = updateAsset(baseState([original]), A1, input({ name: "ใหม่", note: "n", valueSatang: 1_000_000 }), "2026-11", LATER);
    if (!res.ok) throw new Error(res.error);
    expect(res.asset.history).toBe(original.history);
    expect(res.asset.name).toBe("ใหม่");
  });

  it("should report not found when the id is unknown", () => {
    expect(updateAsset(baseState(), A1, input(), "2026-11", LATER)).toMatchObject({ ok: false, field: "general" });
  });

  it("should reject a negative value without changing the asset when the edit is invalid", () => {
    const state = baseState([asset(A1, "deposit", 1_000_000)]);
    expect(updateAsset(state, A1, input({ valueSatang: -5 }), "2026-11", LATER)).toMatchObject({ ok: false, field: "value" });
    expect(state.assets[0].valueSatang).toBe(1_000_000);
  });
});

describe("removeAsset", () => {
  it("should drop only the chosen asset when it exists", () => {
    const res = removeAsset(baseState([asset(A1, "cash", 1), asset(A2, "gold", 2)]), A1);
    if (!res.ok) throw new Error(res.error);
    expect(res.state.assets.map((a) => a.id)).toEqual([A2]);
  });

  it("should fail when the asset does not exist", () => {
    expect(removeAsset(baseState(), A1).ok).toBe(false);
  });
});

describe("recordValue", () => {
  it("should keep the points sorted by month when an older month is recorded", () => {
    const history = recordValue([{ month: "2026-11", valueSatang: 2 }], "2026-09", 1);
    expect(history.map((p) => p.month)).toEqual(["2026-09", "2026-11"]);
  });

  it("should drop the oldest point when the history is full", () => {
    const full = Array.from({ length: MAX_ASSET_HISTORY }, (_, i) => ({ month: `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`, valueSatang: i }));
    const next = recordValue(full, "2030-01", 999);
    expect(next).toHaveLength(MAX_ASSET_HISTORY);
    expect(next[0].month).toBe("2000-02");
    expect(next.at(-1)).toEqual({ month: "2030-01", valueSatang: 999 });
  });
});

describe("totals and grouping", () => {
  const assets = [
    asset(A1, "cash", 333_333),
    asset(A2, "deposit", 666_667),
    asset("30000000-0000-4000-8000-000000000003", "gold", 1_000_000),
    asset("30000000-0000-4000-8000-000000000004", "real_estate", 0),
  ];

  it("should add integer satang exactly when totals are computed", () => {
    expect(totalAssets(assets)).toBe(2_000_000);
    expect(liquidAssets(assets)).toBe(1_000_000);
  });

  it("should return zero totals when there are no assets", () => {
    expect(totalAssets([])).toBe(0);
    expect(liquidAssets([])).toBe(0);
    expect(groupAssets([])).toEqual([]);
  });

  it("should group by sheet group in order and skip empty groups when assets are grouped", () => {
    const groups = groupAssets(assets);
    expect(groups.map((g) => g.id)).toEqual(["liquid", "investment", "personal"]);
    expect(groups[0]).toMatchObject({ totalSatang: 1_000_000, sharePct: 50 });
    expect(groups[0].categories.map((c) => c.category.id)).toEqual(["cash", "deposit"]);
    expect(groups[2]).toMatchObject({ totalSatang: 0, sharePct: 0 });
    expect(groupAssets([asset(A1, "gold", 5)]).map((g) => g.id)).toEqual(["investment"]);
  });

  it("should round a share to one decimal when the share is a repeating fraction", () => {
    expect(groupAssets(assets)[0].categories[0].sharePct).toBe(16.7);
    expect(sharePct(1, 3)).toBe(33.3);
  });

  it("should return a zero share when the whole is zero", () => {
    expect(sharePct(0, 0)).toBe(0);
    expect(sharePct(5, 0)).toBe(0);
  });
});

describe("summarizeNetWorth", () => {
  it("should subtract the remaining slot-based debt balance from total assets when net worth is computed", () => {
    const state = baseState([asset(A1, "deposit", 50_000_000), asset(A2, "vehicle", 30_000_000)]);
    const debt = totalDebtBalance(state);
    expect(debt).toBeGreaterThan(0);
    const summary = summarizeNetWorth({ assets: state.assets, debtSatang: debt, receivablesSatang: 0 });
    expect(summary.totalAssetsSatang).toBe(80_000_000);
    expect(summary.liquidAssetsSatang).toBe(50_000_000);
    expect(summary.netWorthSatang).toBe(80_000_000 - debt);
  });

  it("should keep receivables out of net worth and show them only in the with-receivables figure", () => {
    const summary = summarizeNetWorth({ assets: [asset(A1, "cash", 1_000)], debtSatang: 400, receivablesSatang: 250 });
    expect(summary.netWorthSatang).toBe(600);
    expect(summary.receivablesSatang).toBe(250);
    expect(summary.netWorthWithReceivablesSatang).toBe(850);
  });

  it("should go negative when debt is larger than assets", () => {
    expect(summarizeNetWorth({ assets: [], debtSatang: 12_345, receivablesSatang: 0 }).netWorthSatang).toBe(-12_345);
  });

  it("should be zero when there are no assets and no debt", () => {
    expect(summarizeNetWorth({ assets: [], debtSatang: 0, receivablesSatang: 0 })).toMatchObject({ netWorthSatang: 0, netWorthWithReceivablesSatang: 0 });
  });
});

describe("financialRatios", () => {
  const byId = (input: RatioInput) => Object.fromEntries(financialRatios(input).map((r) => [r.id, r]));

  it("should show a dash and no status when every denominator is zero", () => {
    const r = byId(ratioInput());
    expect(r.liquidity).toMatchObject({ value: null, display: "-", status: "na" });
    expect(r.debt_to_asset).toMatchObject({ value: null, display: "-", status: "na" });
    expect(r.savings).toMatchObject({ value: null, display: "-", status: "na" });
    for (const ratio of financialRatios(ratioInput())) {
      expect(ratio.display).not.toMatch(/NaN|Infinity/);
      expect(ratio.explanation.length).toBeGreaterThan(0);
    }
  });

  it("should count months of cover when liquid assets and outflow are known", () => {
    expect(byId(ratioInput({ liquidAssetsSatang: 9_000_000, monthlyOutflowSatang: 3_000_000 })).liquidity).toMatchObject({ value: 3, display: "3.0 เดือน", status: "ok" });
    expect(byId(ratioInput({ liquidAssetsSatang: 6_000_000, monthlyOutflowSatang: 1_000_000 })).liquidity.status).toBe("good");
    expect(byId(ratioInput({ liquidAssetsSatang: 2_999_999, monthlyOutflowSatang: 1_000_000 })).liquidity).toMatchObject({ value: 3, status: "ok" });
    expect(byId(ratioInput({ liquidAssetsSatang: 2_940_000, monthlyOutflowSatang: 1_000_000 })).liquidity).toMatchObject({ value: 2.9, status: "warn" });
  });

  it("should show zero months when there are no liquid assets but there is outflow", () => {
    expect(byId(ratioInput({ monthlyOutflowSatang: 100 })).liquidity).toMatchObject({ value: 0, display: "0.0 เดือน", status: "warn" });
  });

  it("should rate debt to asset against the 50 percent line", () => {
    expect(byId(ratioInput({ totalAssetsSatang: 1000, debtSatang: 500 })).debt_to_asset).toMatchObject({ value: 50, display: "50.0%", status: "ok" });
    expect(byId(ratioInput({ totalAssetsSatang: 1000, debtSatang: 501 })).debt_to_asset.status).toBe("warn");
    expect(byId(ratioInput({ totalAssetsSatang: 1000, debtSatang: 299 })).debt_to_asset.status).toBe("good");
    expect(byId(ratioInput({ totalAssetsSatang: 1000, debtSatang: 0 })).debt_to_asset).toMatchObject({ value: 0, status: "good" });
  });

  it("should show a dash for debt to asset when there is debt but no assets", () => {
    expect(byId(ratioInput({ debtSatang: 1000 })).debt_to_asset).toMatchObject({ value: null, display: "-" });
  });

  it("should rate the savings rate against the 10 percent line when it is known", () => {
    expect(byId(ratioInput({ savingsRatePct: 10 })).savings).toMatchObject({ display: "10.0%", status: "good" });
    expect(byId(ratioInput({ savingsRatePct: 4.2 })).savings.status).toBe("ok");
    expect(byId(ratioInput({ savingsRatePct: -3 })).savings.status).toBe("warn");
    expect(byId(ratioInput({ savingsRatePct: Number.NaN })).savings).toMatchObject({ display: "-", status: "na" });
  });

  it("should flag the net worth sign", () => {
    expect(byId(ratioInput({ netWorthSatang: 1 })).net_worth).toMatchObject({ status: "good", display: "เป็นบวก" });
    expect(byId(ratioInput({ netWorthSatang: 0 })).net_worth.status).toBe("ok");
    expect(byId(ratioInput({ netWorthSatang: -1 })).net_worth).toMatchObject({ status: "warn", display: "ติดลบ" });
  });
});

describe("asset history", () => {
  it("should read the latest snapshot at or before a month and zero before the first one", () => {
    const a = asset(A1, "gold", 300, { history: [{ month: "2026-09", valueSatang: 100 }, { month: "2026-11", valueSatang: 300 }] });
    expect(assetValueAt(a, "2026-08")).toBe(0);
    expect(assetValueAt(a, "2026-09")).toBe(100);
    expect(assetValueAt(a, "2026-10")).toBe(100);
    expect(assetValueAt(a, "2026-12")).toBe(300);
  });

  it("should read values by month order when the stored history is unsorted and has a repeated month", () => {
    const a = asset(A1, "gold", 300, { history: [{ month: "2026-11", valueSatang: 300 }, { month: "2026-09", valueSatang: 100 }, { month: "2026-09", valueSatang: 120 }] });
    expect(assetValueAt(a, "2026-08")).toBe(0);
    expect(assetValueAt(a, "2026-10")).toBe(120);
    expect(assetValueAt(a, "2026-12")).toBe(300);
    expect(assetHistorySeries([a], "2026-11").map((p) => p.totalSatang)).toEqual([120, 120, 300]);
  });

  it("should sort by month and keep the last value of a repeated month when history is normalized", () => {
    expect(normalizeHistory([{ month: "2027-01", valueSatang: 3 }, { month: "2026-12", valueSatang: 1 }, { month: "2027-01", valueSatang: 4 }]))
      .toEqual([{ month: "2026-12", valueSatang: 1 }, { month: "2027-01", valueSatang: 4 }]);
    expect(normalizeHistory([])).toEqual([]);
  });

  it("should fall back to the creation month in Bangkok time when an asset has no history", () => {
    const a = asset(A1, "cash", 700, { history: [], createdAt: "2026-10-31T18:00:00.000Z" });
    expect(assetValueAt(a, "2026-10")).toBe(0);
    expect(assetValueAt(a, "2026-11")).toBe(700);
  });

  it("should start the series at the first known month and sum every asset per month", () => {
    const series = assetHistorySeries([
      asset(A1, "gold", 300, { history: [{ month: "2026-09", valueSatang: 100 }, { month: "2026-11", valueSatang: 300 }] }),
      asset(A2, "cash", 50, { history: [{ month: "2026-10", valueSatang: 50 }] }),
    ], "2026-11");
    expect(series).toEqual([
      { month: "2026-09", totalSatang: 100 },
      { month: "2026-10", totalSatang: 150 },
      { month: "2026-11", totalSatang: 350 },
    ]);
  });

  it("should cap the series to the requested window when history is longer", () => {
    const a = asset(A1, "gold", 1, { history: [{ month: "2024-01", valueSatang: 1 }] });
    const series = assetHistorySeries([a], "2026-11", 12);
    expect(series).toHaveLength(12);
    expect(series[0].month).toBe("2025-12");
  });

  it("should return an empty series when there are no assets or no months", () => {
    expect(assetHistorySeries([], "2026-11")).toEqual([]);
    expect(assetHistorySeries([asset(A1, "gold", 1)], "2026-11", 0)).toEqual([]);
    expect(assetHistorySeries([asset(A1, "gold", 1, { history: [{ month: "2027-01", valueSatang: 1 }] })], "2026-11")).toEqual([]);
  });
});

describe("ownMonthlyOutflow", () => {
  it("should subtract installments paid on behalf of others when they are reimbursed", () => {
    expect(ownMonthlyOutflow({ projectedExpenseSatang: 3_000_000, reimbursementSatang: 590_800 })).toBe(2_409_200);
  });

  it("should clamp at zero when the reimbursement is larger than the projected expense", () => {
    expect(ownMonthlyOutflow({ projectedExpenseSatang: 100, reimbursementSatang: 500 })).toBe(0);
  });

  it("should drop the on-behalf debt from the liquidity denominator when a real month summary has one", () => {
    const base = baseState();
    const own = base.debts[0];
    const behalf = { ...own, id: "30000000-0000-4000-8000-0000000000bb", code: "BEHALF-1", monthlyPaymentSatang: 590_800, remainingInstallments: 12, firstDueMonth: "2026-11", paidOnBehalf: true };
    const without = monthSummary(base, "2026-11");
    const withBehalf = monthSummary({ ...base, debts: [...base.debts, behalf] }, "2026-11");
    expect(withBehalf.projectedExpenseSatang - without.projectedExpenseSatang).toBe(590_800);
    expect(ownMonthlyOutflow(withBehalf)).toBe(ownMonthlyOutflow(without));
  });
});
