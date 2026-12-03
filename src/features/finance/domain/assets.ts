import Decimal from "decimal.js";
import { tryToBangkokWallClock } from "./bangkok-time";
import { addMonths, monthDiff, monthRange, type MonthKey } from "./dates";
import { MAX_SATANG } from "./limits";
import { sumSatang, type Satang } from "./money";
import type { AppState, Asset, AssetCategory, AssetValuePoint } from "./types";

export type AssetGroup = "liquid" | "investment" | "personal";

export interface AssetCategoryInfo {
  id: AssetCategory;
  label: string;
  group: AssetGroup;
  liquid: boolean;
}

export const ASSET_GROUPS: readonly { id: AssetGroup; label: string }[] = [
  { id: "liquid", label: "สินทรัพย์สภาพคล่อง" },
  { id: "investment", label: "สินทรัพย์เพื่อการลงทุน" },
  { id: "personal", label: "สินทรัพย์ส่วนตัว" },
];

export const ASSET_CATEGORIES: readonly AssetCategoryInfo[] = [
  { id: "cash", label: "เงินสด", group: "liquid", liquid: true },
  { id: "deposit", label: "บัญชีเงินฝาก/ออมทรัพย์", group: "liquid", liquid: true },
  { id: "money_market", label: "กองทุนตลาดเงิน/ตราสารหนี้", group: "liquid", liquid: true },
  { id: "equity_fund", label: "หุ้น/กองทุนรวม", group: "investment", liquid: false },
  { id: "retirement_fund", label: "กองทุนรวมเพื่อการเกษียณ (RMF/SSF/กบข./PVD)", group: "investment", liquid: false },
  { id: "life_insurance", label: "ประกันชีวิต/กรมธรรม์ (มูลค่าเวนคืน)", group: "investment", liquid: false },
  { id: "gold", label: "ทองคำ", group: "investment", liquid: false },
  { id: "crypto", label: "คริปโต", group: "investment", liquid: false },
  { id: "investment_other", label: "การลงทุนอื่นๆ", group: "investment", liquid: false },
  { id: "real_estate", label: "บ้าน/ที่ดิน", group: "personal", liquid: false },
  { id: "vehicle", label: "รถยนต์", group: "personal", liquid: false },
  { id: "personal_other", label: "สินทรัพย์ส่วนตัวอื่นๆ", group: "personal", liquid: false },
];

export const ASSET_CATEGORY_IDS = ASSET_CATEGORIES.map((c) => c.id) as [AssetCategory, ...AssetCategory[]];

export const MAX_ASSET_NAME_LENGTH = 200;
export const MAX_ASSET_NOTE_LENGTH = 1000;
export const MAX_ASSET_HISTORY = 120;

const CATEGORY_BY_ID = new Map(ASSET_CATEGORIES.map((c) => [c.id, c]));

export function categoryInfo(category: AssetCategory): AssetCategoryInfo {
  return CATEGORY_BY_ID.get(category) ?? ASSET_CATEGORIES[ASSET_CATEGORIES.length - 1];
}

export const isAssetCategory = (value: string): value is AssetCategory => CATEGORY_BY_ID.has(value as AssetCategory);

export interface AssetInput {
  name: string;
  category: AssetCategory;
  valueSatang: Satang;
  note: string;
}

export type AssetField = "name" | "category" | "value" | "note" | "general";
export type AssetResult = { ok: true; state: AppState; asset: Asset } | { ok: false; error: string; field: AssetField };

export function validateAssetInput(input: AssetInput): { field: AssetField; error: string } | null {
  const name = input.name.trim();
  if (!name) return { field: "name", error: "ใส่ชื่อสินทรัพย์" };
  if (name.length > MAX_ASSET_NAME_LENGTH) return { field: "name", error: `ชื่อยาวได้ไม่เกิน ${MAX_ASSET_NAME_LENGTH} ตัวอักษร` };
  if (!isAssetCategory(input.category)) return { field: "category", error: "เลือกหมวดหมู่" };
  if (!Number.isSafeInteger(input.valueSatang) || input.valueSatang < 0) return { field: "value", error: "มูลค่าต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป" };
  if (input.valueSatang > MAX_SATANG) return { field: "value", error: "มูลค่าเกินที่ระบบรองรับ" };
  if (input.note.trim().length > MAX_ASSET_NOTE_LENGTH) return { field: "note", error: `หมายเหตุยาวได้ไม่เกิน ${MAX_ASSET_NOTE_LENGTH} ตัวอักษร` };
  return null;
}

export function normalizeHistory(history: readonly AssetValuePoint[]): AssetValuePoint[] {
  const byMonth = new Map<MonthKey, AssetValuePoint>();
  for (const point of history) byMonth.set(point.month, { month: point.month, valueSatang: point.valueSatang });
  return [...byMonth.values()].sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
}

export function recordValue(history: AssetValuePoint[], month: MonthKey, valueSatang: Satang): AssetValuePoint[] {
  const next = normalizeHistory([...history, { month, valueSatang }]);
  return next.slice(Math.max(0, next.length - MAX_ASSET_HISTORY));
}

export function addAsset(state: AppState, id: string, input: AssetInput, month: MonthKey, nowIso: string): AssetResult {
  const invalid = validateAssetInput(input);
  if (invalid) return { ok: false, ...invalid };
  if (state.assets.some((a) => a.id === id)) return { ok: false, error: "รายการนี้ถูกบันทึกแล้ว", field: "general" };
  const asset: Asset = {
    id,
    name: input.name.trim(),
    category: input.category,
    valueSatang: input.valueSatang,
    note: input.note.trim(),
    history: [{ month, valueSatang: input.valueSatang }],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return { ok: true, asset, state: { ...state, assets: [...state.assets, asset] } };
}

export function updateAsset(state: AppState, id: string, input: AssetInput, month: MonthKey, nowIso: string): AssetResult {
  const current = state.assets.find((a) => a.id === id);
  if (!current) return { ok: false, error: "ไม่พบรายการ", field: "general" };
  const invalid = validateAssetInput(input);
  if (invalid) return { ok: false, ...invalid };
  const valueChanged = current.valueSatang !== input.valueSatang;
  const hasMonth = current.history.some((p) => p.month === month);
  const asset: Asset = {
    ...current,
    name: input.name.trim(),
    category: input.category,
    valueSatang: input.valueSatang,
    note: input.note.trim(),
    history: valueChanged || !hasMonth ? recordValue(historyOf(current), month, input.valueSatang) : current.history,
    updatedAt: nowIso,
  };
  return { ok: true, asset, state: { ...state, assets: state.assets.map((a) => (a.id === id ? asset : a)) } };
}

export function removeAsset(state: AppState, id: string): { ok: true; state: AppState } | { ok: false; error: string } {
  if (!state.assets.some((a) => a.id === id)) return { ok: false, error: "ไม่พบรายการ" };
  return { ok: true, state: { ...state, assets: state.assets.filter((a) => a.id !== id) } };
}

const createdMonthOf = (asset: Asset): MonthKey | null => tryToBangkokWallClock(asset.createdAt)?.slice(0, 7) ?? null;

function historyOf(asset: Asset): AssetValuePoint[] {
  if (asset.history.length > 0) return normalizeHistory(asset.history);
  const month = createdMonthOf(asset);
  return month ? [{ month, valueSatang: asset.valueSatang }] : [];
}

export function assetValueAt(asset: Asset, month: MonthKey): Satang {
  let value = 0;
  for (const point of historyOf(asset)) {
    if (point.month > month) break;
    value = point.valueSatang;
  }
  return value;
}

export const totalAssets = (assets: readonly Asset[]): Satang => sumSatang(assets.map((a) => a.valueSatang));

export const liquidAssets = (assets: readonly Asset[]): Satang =>
  sumSatang(assets.filter((a) => categoryInfo(a.category).liquid).map((a) => a.valueSatang));

export function sharePct(part: Satang, whole: Satang): number {
  if (whole <= 0) return 0;
  return new Decimal(part).div(whole).times(100).toDecimalPlaces(1).toNumber();
}

export interface CategoryBreakdown {
  category: AssetCategoryInfo;
  assets: Asset[];
  totalSatang: Satang;
  sharePct: number;
}

export interface GroupBreakdown {
  id: AssetGroup;
  label: string;
  categories: CategoryBreakdown[];
  totalSatang: Satang;
  sharePct: number;
}

export function groupAssets(assets: readonly Asset[]): GroupBreakdown[] {
  const total = totalAssets(assets);
  return ASSET_GROUPS.map((group) => {
    const categories = ASSET_CATEGORIES.filter((c) => c.group === group.id)
      .map((category) => {
        const items = assets
          .filter((a) => a.category === category.id)
          .sort((a, b) => b.valueSatang - a.valueSatang || a.name.localeCompare(b.name, "th"));
        const totalSatang = totalAssets(items);
        return { category, assets: items, totalSatang, sharePct: sharePct(totalSatang, total) };
      })
      .filter((c) => c.assets.length > 0);
    const totalSatang = sumSatang(categories.map((c) => c.totalSatang));
    return { id: group.id, label: group.label, categories, totalSatang, sharePct: sharePct(totalSatang, total) };
  }).filter((g) => g.categories.length > 0);
}

export interface NetWorthSummary {
  totalAssetsSatang: Satang;
  liquidAssetsSatang: Satang;
  debtSatang: Satang;
  receivablesSatang: Satang;
  netWorthSatang: Satang;
  netWorthWithReceivablesSatang: Satang;
}

export function summarizeNetWorth(input: { assets: readonly Asset[]; debtSatang: Satang; receivablesSatang: Satang }): NetWorthSummary {
  const totalAssetsSatang = totalAssets(input.assets);
  const netWorthSatang = totalAssetsSatang - input.debtSatang;
  return {
    totalAssetsSatang,
    liquidAssetsSatang: liquidAssets(input.assets),
    debtSatang: input.debtSatang,
    receivablesSatang: input.receivablesSatang,
    netWorthSatang,
    netWorthWithReceivablesSatang: netWorthSatang + input.receivablesSatang,
  };
}

export type RatioStatus = "good" | "ok" | "warn" | "na";
export type RatioId = "liquidity" | "debt_to_asset" | "savings" | "net_worth";

export interface FinancialRatio {
  id: RatioId;
  label: string;
  value: number | null;
  display: string;
  status: RatioStatus;
  explanation: string;
  benchmark: string;
}

export interface RatioInput {
  liquidAssetsSatang: Satang;
  totalAssetsSatang: Satang;
  debtSatang: Satang;
  netWorthSatang: Satang;
  monthlyOutflowSatang: Satang;
  savingsRatePct: number | null;
}

const ratio = (numerator: Satang, denominator: Satang, scale: number): number | null => {
  if (denominator <= 0 || !Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  return new Decimal(numerator).times(scale).div(denominator).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toNumber();
};

const fixed1 = (value: number) => new Decimal(value).toFixed(1);

export function financialRatios(input: RatioInput): FinancialRatio[] {
  const liquidity = ratio(input.liquidAssetsSatang, input.monthlyOutflowSatang, 1);
  const debtToAsset = input.totalAssetsSatang > 0 ? ratio(input.debtSatang, input.totalAssetsSatang, 100) : null;
  const savings = input.savingsRatePct !== null && Number.isFinite(input.savingsRatePct) ? input.savingsRatePct : null;
  return [
    {
      id: "liquidity",
      label: "อัตราส่วนสภาพคล่อง",
      value: liquidity,
      display: liquidity === null ? "-" : `${fixed1(liquidity)} เดือน`,
      status: liquidity === null ? "na" : liquidity >= 6 ? "good" : liquidity >= 3 ? "ok" : "warn",
      explanation: "สินทรัพย์สภาพคล่องพอใช้จ่ายได้กี่เดือน ถ้าไม่มีรายได้เข้ามา (สินทรัพย์สภาพคล่อง ÷ รายจ่ายต่อเดือนของตัวเองรวมค่างวด ไม่รวมค่างวดที่จ่ายแทนคนอื่นและได้รับคืน)",
      benchmark: "ควรมีอย่างน้อย 3-6 เดือน",
    },
    {
      id: "debt_to_asset",
      label: "หนี้สินต่อสินทรัพย์",
      value: debtToAsset,
      display: debtToAsset === null ? "-" : `${fixed1(debtToAsset)}%`,
      status: debtToAsset === null ? "na" : debtToAsset < 30 ? "good" : debtToAsset <= 50 ? "ok" : "warn",
      explanation: "ทุก 100 บาทของสินทรัพย์ มีหนี้ค้างอยู่เท่าไร (หนี้สินคงเหลือ ÷ สินทรัพย์รวม)",
      benchmark: "ไม่ควรเกิน 50%",
    },
    {
      id: "savings",
      label: "อัตราการออม",
      value: savings,
      display: savings === null ? "-" : `${fixed1(savings)}%`,
      status: savings === null ? "na" : savings >= 10 ? "good" : savings > 0 ? "ok" : "warn",
      explanation: "ส่วนของรายได้เดือนนี้ที่เหลือเก็บหลังหักค่าใช้จ่ายและค่างวด (เงินคงเหลือ ÷ รายได้)",
      benchmark: "ควรออมอย่างน้อย 10% ของรายได้",
    },
    {
      id: "net_worth",
      label: "ความมั่งคั่งสุทธิ",
      value: input.netWorthSatang,
      display: input.netWorthSatang > 0 ? "เป็นบวก" : input.netWorthSatang < 0 ? "ติดลบ" : "เท่ากับศูนย์",
      status: input.netWorthSatang > 0 ? "good" : input.netWorthSatang === 0 ? "ok" : "warn",
      explanation: "สินทรัพย์ทั้งหมดหักหนี้สินทั้งหมดแล้วเหลือเท่าไร ถ้าติดลบแปลว่าหนี้มากกว่าสิ่งที่มี",
      benchmark: "ควรเป็นบวกและเพิ่มขึ้นทุกปี",
    },
  ];
}

export function ownMonthlyOutflow(summary: { projectedExpenseSatang: Satang; reimbursementSatang: Satang }): Satang {
  return Math.max(0, summary.projectedExpenseSatang - summary.reimbursementSatang);
}

export interface AssetHistoryPoint {
  month: MonthKey;
  totalSatang: Satang;
}

export function assetHistorySeries(assets: readonly Asset[], endMonth: MonthKey, months = 12): AssetHistoryPoint[] {
  if (months <= 0) return [];
  const firstKnown = assets
    .flatMap((a) => historyOf(a).map((p) => p.month))
    .reduce<MonthKey | null>((min, m) => (min === null || m < min ? m : min), null);
  if (firstKnown === null || firstKnown > endMonth) return [];
  const windowStart = addMonths(endMonth, -(months - 1));
  const start = monthDiff(windowStart, firstKnown) > 0 ? firstKnown : windowStart;
  return monthRange(start, monthDiff(start, endMonth) + 1).map((month) => ({ month, totalSatang: sumSatang(assets.map((a) => assetValueAt(a, month))) }));
}
