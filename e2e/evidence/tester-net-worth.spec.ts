import { type Locator, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import type { AppState, Asset, Debt } from "@/features/finance/domain/types";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { E2E_NOW } from "../helpers";
import { expect, projectName, rgbOf, setTheme, shot, storedState, test, type Theme } from "./support";

const FLOW = "net-worth-tester";
const CHUNK = /\/_next\/static\/chunks\/.*\.js/;
const NOV = "2026-11";
const PAGE_URL = "/net-worth";
const DOWNLOADS = path.resolve(__dirname, "../../evidence", FLOW, "downloads");

const money = (satang: number) => {
  const abs = Math.abs(satang);
  const baht = Math.trunc(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = String(abs % 100).padStart(2, "0");
  return `${satang < 0 ? "-" : ""}฿${baht}.${cents}`;
};

let seq = 0;
const uid = (prefix: string) => `${prefix}0000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

function debtOf(over: Partial<Debt> & Pick<Debt, "code" | "name" | "monthlyPaymentSatang" | "remainingInstallments">): Debt {
  const proto = createNov2026State(new Date("2026-11-24T00:00:00Z")).debts[0];
  return { ...proto, id: uid("d"), provider: "-", group: "other", totalInstallments: null, firstDueMonth: NOV, dueDay: null, aprPercent: null, allowPartial: false, shortTerm: true, paidOnBehalf: false, ...over };
}

const OWN_DEBT_BALANCE = 100_000 * 10;
const BEHALF_DEBT_BALANCE = 590_800 * 4;
const TOTAL_DEBT = OWN_DEBT_BALANCE + BEHALF_DEBT_BALANCE;

function assetOf(name: string, category: Asset["category"], satang: number, history: [string, number][] = [[NOV, satang]], note = ""): Asset {
  return {
    id: uid("a"), name, category, valueSatang: satang, note,
    history: history.map(([month, valueSatang]) => ({ month, valueSatang })),
    createdAt: "2026-09-01T03:00:00.000Z", updatedAt: "2026-11-20T03:00:00.000Z",
  };
}

function scenario(over: { salary?: number; assets?: Asset[]; onBehalfOnly?: boolean; receivable?: boolean; repaid?: number } = {}): AppState {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  const debts = over.onBehalfOnly
    ? [debtOf({ code: "BH-1", name: "จ่ายแทนพ่อ", monthlyPaymentSatang: 590_800, remainingInstallments: 4, shortTerm: false, paidOnBehalf: true })]
    : [
        debtOf({ code: "OWN-1", name: "ผ่อนของฉัน", monthlyPaymentSatang: 100_000, remainingInstallments: 10 }),
        debtOf({ code: "BH-1", name: "จ่ายแทนพ่อ", monthlyPaymentSatang: 590_800, remainingInstallments: 4, shortTerm: false, paidOnBehalf: true }),
      ];
  const receivableId = uid("c");
  return {
    ...base,
    settings: { ...base.settings, netSalarySatang: over.salary ?? 4_000_000, extraIncomeMonthlySatang: 0, openingSavingsSatang: 0 },
    budgetItems: [],
    transactions: [],
    payments: [],
    debts,
    assets: over.assets ?? [],
    receivables: over.receivable ? [{ id: receivableId, person: "เปา", description: "ยืมค่าเทอม", principalSatang: 500_000, lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00.000Z" }] : [],
    receivableRepayments: over.receivable && over.repaid ? [{ id: uid("e"), receivableId, amountSatang: over.repaid, receivedOn: "2026-11-10", note: "", voidedAt: null, source: "web" }] : [],
  };
}

async function putState(page: Page, state: AppState) {
  await page.evaluate(([key, value]) => window.localStorage.setItem(key, value), ["fintrack:v1", JSON.stringify({ state: { state }, version: 1 })] as const);
}

async function seed(page: Page, state: AppState, opts: { path?: string; at?: Date } = {}) {
  await page.context().clock.setFixedTime(opts.at ?? E2E_NOW);
  await page.addInitScript(
    ([key, value]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    },
    ["fintrack:v1", JSON.stringify({ state: { state }, version: 1 })] as const,
  );
  await page.addInitScript(() => {
    const w = window as unknown as { __cls: { total: number }; __clsObserver: PerformanceObserver };
    w.__cls = { total: 0 };
    try {
      w.__clsObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!entry.hadRecentInput) w.__cls.total += entry.value;
      });
      w.__clsObserver.observe({ type: "layout-shift", buffered: true });
    } catch {
      w.__cls.total = -1;
    }
  });
  await page.goto(opts.path ?? PAGE_URL);
  await expect(page.getByTestId("month-label")).toBeVisible();
}

async function reseed(page: Page, state: AppState) {
  await putState(page, state);
  await page.reload();
  await expect(page.getByTestId("month-label")).toBeVisible();
  await expect(page.getByRole("heading", { name: "ความมั่งคั่งสุทธิ", level: 1 })).toBeVisible();
}

const hero = (page: Page) => page.getByRole("region", { name: "สรุปความมั่งคั่งสุทธิ" });
const netWorth = (page: Page) => page.getByTestId("net-worth-value");
const group = (page: Page, label: string) => page.getByRole("region", { name: label });
const modal = (page: Page, name: string) => page.getByRole("dialog", { name });
const ratio = (page: Page, id: string) => page.getByTestId(`ratio-${id}`);

async function noOverflow(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `scrollWidth ${scroll} must not exceed viewport ${client}`).toBeLessThanOrEqual(client);
}

async function openAdd(page: Page) {
  await page.getByRole("button", { name: "เพิ่มสินทรัพย์", exact: true }).click();
  const dialog = modal(page, "เพิ่มสินทรัพย์");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function fillAsset(dialog: Locator, input: { name?: string; category?: string; value?: string; note?: string }) {
  if (input.name !== undefined) await dialog.getByLabel("ชื่อสินทรัพย์").fill(input.name);
  if (input.category !== undefined) await dialog.getByLabel("หมวดหมู่").selectOption(input.category);
  if (input.value !== undefined) await dialog.getByLabel("มูลค่าปัจจุบัน (บาท)").fill(input.value);
  if (input.note !== undefined) await dialog.getByLabel("หมายเหตุ (ถ้ามี)").fill(input.note);
}

async function addViaUi(page: Page, input: { name: string; category: string; value: string; note?: string }) {
  const dialog = await openAdd(page);
  await fillAsset(dialog, input);
  await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog).toBeHidden();
}

const storedAssets = async (page: Page): Promise<Asset[]> => (await storedState(page)).assets;

function luminance(rgb: string) {
  const [r, g, b] = rgb.match(/\d+(\.\d+)?/g)!.map(Number);
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const RICH_ASSETS = () => [
  assetOf("เงินสดในกระเป๋า", "cash", 300_050),
  assetOf("ออมทรัพย์ KBank", "deposit", 2_000_000),
  assetOf("K-CASH", "money_market", 100_000),
  assetOf("ทองคำแท่ง", "gold", 5_000_000),
  assetOf("กองทุน SET50", "equity_fund", 1_200_025),
  assetOf("RMF กองทุนหุ้น", "retirement_fund", 10_000_000),
  assetOf("Bitcoin", "crypto", 50_000),
  assetOf("รถยนต์ Yaris", "vehicle", 20_000_000),
  assetOf("คอนโด", "real_estate", 150_000_000),
];
const RICH_TOTAL = 300_050 + 2_000_000 + 100_000 + 5_000_000 + 1_200_025 + 10_000_000 + 50_000 + 20_000_000 + 150_000_000;

test("[M] empty state: net worth is minus the debt balance, call to action, no ratios or charts, light and dark", async ({ page }) => {
  await seed(page, scenario());
  await setTheme(page, "light");
  await expect(page.getByText("ยังไม่มีสินทรัพย์")).toBeVisible();
  await expect(netWorth(page)).toHaveText(money(-TOTAL_DEBT));
  expect(TOTAL_DEBT, "hand calc: 1000x10 + 5908x4").toBe(3_363_200);
  await expect(netWorth(page)).toHaveText("-฿33,632.00");
  await expect(hero(page)).toContainText("หนี้มากกว่าสินทรัพย์");
  await expect(hero(page)).toContainText("0 รายการ");
  await expect(hero(page)).toContainText("2 รายการที่ยังผ่อนอยู่");
  await expect(page.getByRole("button", { name: "เพิ่มสินทรัพย์รายการแรก" })).toBeVisible();
  await expect(page.getByTestId("ratio-liquidity")).toHaveCount(0);
  await expect(page.locator(".recharts-wrapper")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "ความมั่งคั่งสุทธิ", level: 1 })).toBeVisible();
  await noOverflow(page);
  await shot(page, FLOW, "01-empty", "light");
  await setTheme(page, "dark");
  await shot(page, FLOW, "01-empty", "dark");
  await setTheme(page, "light");
});

test("[M] subtitle says as-of-now with the clock date and ignores the header month selector", async ({ page }) => {
  await seed(page, scenario({ assets: RICH_ASSETS(), receivable: true }));
  const subtitle = page.locator("h1 + p");
  const subtitleBlock = page.locator("h1").locator("xpath=..");
  await expect(subtitle).toHaveText("ณ เดือนปัจจุบัน · วันที่ 24/11/2026");
  await expect(subtitleBlock).toContainText("ไม่ขึ้นกับเดือนที่เลือกด้านบน");
  const before = {
    nw: await netWorth(page).innerText(),
    heroText: await hero(page).innerText(),
    ratios: await page.getByTestId("ratio-liquidity").innerText(),
    subtitle: await subtitleBlock.innerText(),
  };
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "เดือนถัดไป" }).click();
  await expect(page.getByTestId("month-label")).toHaveText("กุมภาพันธ์ 2027");
  expect(await netWorth(page).innerText(), "net worth ignores the month selector").toBe(before.nw);
  expect(await hero(page).innerText()).toBe(before.heroText);
  expect(await page.getByTestId("ratio-liquidity").innerText()).toBe(before.ratios);
  expect(await subtitleBlock.innerText()).toBe(before.subtitle);
  for (let i = 0; i < 6; i++) await page.getByRole("button", { name: "เดือนก่อนหน้า" }).click();
  await expect(page.getByTestId("month-label")).toHaveText("สิงหาคม 2026");
  expect(await netWorth(page).innerText()).toBe(before.nw);
  expect(await subtitleBlock.innerText()).toBe(before.subtitle);
  await shot(page, FLOW, "02-subtitle-month-selector-ignored");
});

test("[M] adding an asset in every category lands in the right group with exact totals and shares", async ({ page }) => {
  await seed(page, scenario());
  const categories: [string, string, string][] = [
    ["cash", "เงินสด", "สินทรัพย์สภาพคล่อง"],
    ["deposit", "บัญชีเงินฝาก/ออมทรัพย์", "สินทรัพย์สภาพคล่อง"],
    ["money_market", "กองทุนตลาดเงิน/ตราสารหนี้", "สินทรัพย์สภาพคล่อง"],
    ["equity_fund", "หุ้น/กองทุนรวม", "สินทรัพย์เพื่อการลงทุน"],
    ["retirement_fund", "กองทุนรวมเพื่อการเกษียณ (RMF/SSF/กบข./PVD)", "สินทรัพย์เพื่อการลงทุน"],
    ["life_insurance", "ประกันชีวิต/กรมธรรม์ (มูลค่าเวนคืน)", "สินทรัพย์เพื่อการลงทุน"],
    ["gold", "ทองคำ", "สินทรัพย์เพื่อการลงทุน"],
    ["crypto", "คริปโต", "สินทรัพย์เพื่อการลงทุน"],
    ["investment_other", "การลงทุนอื่นๆ", "สินทรัพย์เพื่อการลงทุน"],
    ["real_estate", "บ้าน/ที่ดิน", "สินทรัพย์ส่วนตัว"],
    ["vehicle", "รถยนต์", "สินทรัพย์ส่วนตัว"],
    ["personal_other", "สินทรัพย์ส่วนตัวอื่นๆ", "สินทรัพย์ส่วนตัว"],
  ];
  let runningBaht = 0;
  for (const [index, [id, label, groupLabel]] of categories.entries()) {
    const value = (index + 1) * 1000;
    runningBaht += value;
    await addViaUi(page, { name: `รายการ-${id}`, category: id, value: String(value) });
    const card = group(page, groupLabel).locator("div.rounded-xl", { hasText: `รายการ-${id}` });
    await expect(card, `asset ${id} appears inside group ${groupLabel}`).toHaveCount(1);
    await expect(card).toContainText(label);
    await expect(card).toContainText(money(value * 100));
    await expect(netWorth(page)).toHaveText(money(runningBaht * 100 - TOTAL_DEBT));
  }
  expect(runningBaht, "hand sum 1000+...+12000").toBe(78_000);
  await expect(netWorth(page)).toHaveText("฿44,368.00");
  await expect(group(page, "สินทรัพย์สภาพคล่อง")).toContainText("฿6,000.00");
  await expect(group(page, "สินทรัพย์สภาพคล่อง")).toContainText("(7.7%)");
  await expect(group(page, "สินทรัพย์เพื่อการลงทุน")).toContainText("฿39,000.00");
  await expect(group(page, "สินทรัพย์เพื่อการลงทุน")).toContainText("(50%)");
  await expect(group(page, "สินทรัพย์ส่วนตัว")).toContainText("฿33,000.00");
  await expect(group(page, "สินทรัพย์ส่วนตัว")).toContainText("(42%)");
  await expect(hero(page)).toContainText("฿78,000.00");
  await expect(hero(page)).toContainText("12 รายการ");
  await expect(hero(page).locator("p", { hasText: "สินทรัพย์สภาพคล่อง" }).locator("xpath=following-sibling::p[1]")).toHaveText("฿6,000.00");
  const stored = await storedAssets(page);
  expect(stored.map((a) => a.category).sort()).toEqual(categories.map((c) => c[0]).sort());
  expect(stored.every((a) => a.history.length === 1 && a.history[0].month === NOV)).toBe(true);
  await noOverflow(page);
  await setTheme(page, "light");
  await shot(page, FLOW, "03-all-categories", "light");
  await setTheme(page, "dark");
  await shot(page, FLOW, "03-all-categories", "dark");
});

test("[M] net worth, receivables line and every figure match the hand calculation", async ({ page }) => {
  const state = scenario({ assets: RICH_ASSETS(), receivable: true, repaid: 100_000 });
  await seed(page, state);
  expect(RICH_TOTAL, "hand sum of assets").toBe(188_650_075);
  const netWorthSatang = RICH_TOTAL - TOTAL_DEBT;
  expect(netWorthSatang).toBe(185_286_875);
  await expect(netWorth(page)).toHaveText("฿1,852,868.75");
  await expect(hero(page)).toContainText("฿1,886,500.75");
  await expect(hero(page)).toContainText("฿33,632.00");
  await expect(hero(page)).toContainText("฿24,000.50");
  await expect(hero(page)).toContainText("ลูกหนี้ค้างรับ");
  await expect(hero(page)).toContainText("฿4,000.00");
  await expect(hero(page)).toContainText("฿1,856,868.75");
  await expect(hero(page)).toContainText("ไม่นับรวมในสินทรัพย์");
  await expect(hero(page)).toContainText("เป็นบวก");
  const comparison = page.locator("div.rounded-xl", { hasText: "สินทรัพย์เทียบหนี้สิน" }).last();
  await expect(comparison).toContainText("฿1,886,500.75");
  await expect(comparison).toContainText("฿33,632.00");
  await expect(comparison.locator("p", { hasText: "หนี้ระยะสั้น" })).toContainText("฿10,000.00");
  await expect(comparison.locator("p", { hasText: "หนี้ระยะยาว" })).toContainText("฿23,632.00");
  const bars = comparison.locator("div.h-2\\.5 > div");
  await expect(bars.nth(0)).toHaveAttribute("style", /width:\s*100%/);
  const debtWidth = Number(((await bars.nth(1).getAttribute("style")) ?? "").match(/width:\s*([\d.]+)%/)![1]);
  expect(debtWidth, "hand: 33632/1886500.75 = 1.78%").toBeCloseTo(1.7827, 2);
  await expect(ratio(page, "liquidity")).toContainText("24.0 เดือน");
  await expect(ratio(page, "liquidity")).toContainText("ดี");
  await expect(ratio(page, "debt_to_asset")).toContainText("1.8%");
  await expect(ratio(page, "debt_to_asset")).toContainText("ดี");
  await expect(ratio(page, "savings")).toContainText("97.5%");
  await expect(ratio(page, "savings")).toContainText("ดี");
  await expect(ratio(page, "net_worth")).toContainText("เป็นบวก");
  await expect(group(page, "สินทรัพย์สภาพคล่อง")).toContainText("(1.3%)");
  await expect(group(page, "สินทรัพย์เพื่อการลงทุน")).toContainText("(8.6%)");
  await expect(group(page, "สินทรัพย์ส่วนตัว")).toContainText("(90%)");
  await noOverflow(page);
  await setTheme(page, "light");
  await shot(page, FLOW, "04-hand-calc-dashboard", "light");
  await setTheme(page, "dark");
  await shot(page, FLOW, "04-hand-calc-dashboard", "dark");
});

test("[M] liquidity uses only own outflow: the on-behalf instalment is excluded", async ({ page }) => {
  await seed(page, scenario({ assets: RICH_ASSETS() }));
  const text = await ratio(page, "liquidity").innerText();
  expect(text).toContain("24.0 เดือน");
  expect(text, "24000.50 / (1000 + 5908) would be 3.5 months if the on-behalf instalment were counted").not.toContain("3.5 เดือน");
  await expect(ratio(page, "liquidity")).toContainText("ไม่รวมค่างวดที่จ่ายแทนคนอื่น");
});

test("[M] warning scenario: negative net worth, ratios flagged and the receivable line", async ({ page }) => {
  await seed(page, scenario({ assets: [assetOf("เงินสด", "cash", 200_000)], receivable: true }));
  await expect(netWorth(page)).toHaveText("-฿31,632.00");
  await expect(hero(page)).toContainText("หนี้มากกว่าสินทรัพย์");
  await expect(hero(page)).toContainText("-฿26,632.00");
  await expect(ratio(page, "liquidity")).toContainText("2.0 เดือน");
  await expect(ratio(page, "liquidity")).toContainText("ควรปรับปรุง");
  await expect(ratio(page, "debt_to_asset")).toContainText("1681.6%");
  await expect(ratio(page, "debt_to_asset")).toContainText("ควรปรับปรุง");
  await expect(ratio(page, "net_worth")).toContainText("ติดลบ");
  await expect(ratio(page, "net_worth")).toContainText("ควรปรับปรุง");
  const danger = await rgbOf(netWorth(page), "color");
  const background = await rgbOf(page.locator("body"), "backgroundColor");
  expect(contrast(danger.rgb, background.rgb), `negative net worth colour ${danger.rgb} on ${background.rgb}`).toBeGreaterThanOrEqual(4.5);
  await noOverflow(page);
  await shot(page, FLOW, "05-warning-negative", "light");
});

test("[M] zero denominators show a dash and no data status; zero net worth reads as zero", async ({ page }) => {
  await seed(page, scenario({ salary: 0, onBehalfOnly: true, assets: [assetOf("บัญชีว่าง", "deposit", 0)] }));
  await expect(netWorth(page)).toHaveText(money(-BEHALF_DEBT_BALANCE));
  await expect(ratio(page, "liquidity")).toContainText("-");
  await expect(ratio(page, "liquidity")).toContainText("ยังไม่มีข้อมูล");
  await expect(ratio(page, "debt_to_asset")).toContainText("ยังไม่มีข้อมูล");
  await expect(ratio(page, "savings")).toContainText("ยังไม่มีข้อมูล");
  for (const id of ["liquidity", "debt_to_asset", "savings"]) {
    const value = await ratio(page, id).locator("p.text-xl").innerText();
    expect(value, `ratio ${id} shows a dash`).toBe("-");
  }
  await expect(page.locator("body")).not.toContainText("NaN");
  await expect(page.locator("body")).not.toContainText("Infinity");
  await shot(page, FLOW, "06-zero-denominators", "light");
  await reseed(page, scenario({ assets: [assetOf("เงินสด", "cash", 300_000), assetOf("ทอง", "gold", 3_063_200)] }));
  await expect(netWorth(page)).toHaveText("฿0.00");
  await expect(hero(page)).toContainText("เท่ากับศูนย์");
  await expect(ratio(page, "net_worth")).toContainText("เท่ากับศูนย์");
  await expect(ratio(page, "net_worth")).toContainText("พอใช้");
  await expect(ratio(page, "liquidity")).toContainText("3.0 เดือน");
  await expect(ratio(page, "liquidity")).toContainText("พอใช้");
  await expect(ratio(page, "debt_to_asset")).toContainText("100.0%");
  await shot(page, FLOW, "06-zero-net-worth", "light");
});

test("[M] liquidity and ok-band statuses at their exact boundaries", async ({ page }) => {
  await seed(page, scenario({ assets: [assetOf("เงินสด", "cash", 290_000)] }));
  const cases: [number, string, string][] = [
    [290_000, "2.9 เดือน", "ควรปรับปรุง"],
    [300_000, "3.0 เดือน", "พอใช้"],
    [590_000, "5.9 เดือน", "พอใช้"],
    [600_000, "6.0 เดือน", "ดี"],
  ];
  for (const [satang, display, badge] of cases) {
    await reseed(page, scenario({ assets: [assetOf("เงินสด", "cash", satang)] }));
    const card = ratio(page, "liquidity");
    await expect(card, `liquid ${satang}`).toContainText(display);
    await expect(card).toContainText(badge);
  }
  await reseed(page, scenario({ salary: 110_000, assets: [assetOf("เงินสด", "cash", 400_000), assetOf("ทอง", "gold", 8_000_000)] }));
  await expect(ratio(page, "debt_to_asset")).toContainText("40.0%");
  await expect(ratio(page, "debt_to_asset")).toContainText("พอใช้");
  await expect(ratio(page, "savings")).toContainText("9.1%");
  await expect(ratio(page, "savings")).toContainText("พอใช้");
  await expect(ratio(page, "liquidity")).toContainText("4.0 เดือน");
});

test("[M] history chart needs two months and keeps a fixed-height note otherwise", async ({ page }) => {
  const single = scenario({ assets: [assetOf("เงินสด", "cash", 500_000)] });
  await seed(page, single);
  const note = page.getByText("กราฟจะแสดงเมื่อมีข้อมูลตั้งแต่ 2");
  await expect(note).toBeVisible();
  await expect(page.locator(".recharts-line")).toHaveCount(0);
  const noteBox = await note.evaluate((el) => el.getBoundingClientRect().height);
  await shot(page, FLOW, "07-history-single-month", "light");

  const multi = scenario({
    assets: [
      assetOf("ออมทรัพย์", "deposit", 12_000_000, [["2026-09", 9_000_000], ["2026-10", 10_000_000], [NOV, 12_000_000]]),
      assetOf("ทอง", "gold", 8_500_050, [["2026-10", 8_000_000], [NOV, 8_500_050]]),
      assetOf("รถ", "vehicle", 35_000_000, [["2026-09", 38_000_000], [NOV, 35_000_000]]),
    ],
  });
  await reseed(page, multi);
  await expect(page.locator(".recharts-line")).toHaveCount(1);
  await expect(page.getByText("กราฟจะแสดงเมื่อมีข้อมูลตั้งแต่ 2")).toHaveCount(0);
  const dots = page.locator(".recharts-line-dot");
  await expect(dots, "Sep, Oct, Nov").toHaveCount(3);
  const chartBox = await page.locator(".recharts-wrapper").first().evaluate((el) => (el.parentElement as HTMLElement).getBoundingClientRect().height);
  const lineWrapper = await page.locator(".recharts-line").evaluate((el) => (el.closest(".recharts-wrapper")!.parentElement as HTMLElement).getBoundingClientRect().height);
  console.log(`history area height [${projectName()}]: note ${noteBox}, chart ${lineWrapper}, first wrapper ${chartBox}`);
  expect(lineWrapper, "chart area is 200px high").toBe(200);
  expect(noteBox, "placeholder keeps the same height as the chart").toBe(200);
  await dots.last().hover();
  await expect(page.locator(".recharts-line").locator("xpath=ancestor::div[contains(@class,'recharts-wrapper')]").locator(".recharts-tooltip-wrapper")).toContainText("฿555,000.50");
  await shot(page, FLOW, "07-history-three-months", "light");
  await setTheme(page, "dark");
  await shot(page, FLOW, "07-history-three-months", "dark");
  await setTheme(page, "light");
});

test("[M] editing value adds a snapshot for the new month, overwrites in the same month, and name-only edits keep history", async ({ page }) => {
  const original = assetOf("ออมทรัพย์", "deposit", 10_000_000, [["2026-10", 10_000_000]], "เดิม");
  await seed(page, scenario({ assets: [original] }));
  await expect(page.getByText("กราฟจะแสดงเมื่อมีข้อมูลตั้งแต่ 2")).toHaveCount(0);
  await expect(page.locator(".recharts-line-dot"), "Oct snapshot carried forward to the current month").toHaveCount(2);
  const editButton = page.getByRole("button", { name: "แก้ไขสินทรัพย์ ออมทรัพย์" });

  await editButton.click();
  let dialog = modal(page, "แก้ไขสินทรัพย์");
  await expect(dialog.getByLabel("มูลค่าปัจจุบัน (บาท)")).toHaveValue("100000.00");
  await expect(dialog.getByLabel("ชื่อสินทรัพย์")).toHaveValue("ออมทรัพย์");
  await expect(dialog.getByLabel("หมายเหตุ (ถ้ามี)")).toHaveValue("เดิม");
  await fillAsset(dialog, { value: "110000" });
  await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog).toBeHidden();
  let stored = (await storedAssets(page))[0];
  expect(stored.valueSatang).toBe(11_000_000);
  expect(stored.history, "Nov point appended").toEqual([{ month: "2026-10", valueSatang: 10_000_000 }, { month: NOV, valueSatang: 11_000_000 }]);
  await expect(page.locator(".recharts-line")).toHaveCount(1);
  await expect(page.locator(".recharts-line-dot")).toHaveCount(2);
  await shot(page, FLOW, "08-edit-new-month-point", "light");

  await editButton.click();
  dialog = modal(page, "แก้ไขสินทรัพย์");
  await fillAsset(dialog, { value: "130000.55" });
  await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog).toBeHidden();
  stored = (await storedAssets(page))[0];
  expect(stored.history, "same month overwritten, still two points").toEqual([{ month: "2026-10", valueSatang: 10_000_000 }, { month: NOV, valueSatang: 13_000_055 }]);
  await expect(page.locator(".recharts-line-dot")).toHaveCount(2);
  await expect(netWorth(page)).toHaveText(money(13_000_055 - TOTAL_DEBT));

  const beforeNameEdit = JSON.stringify((await storedAssets(page))[0].history);
  await editButton.click();
  dialog = modal(page, "แก้ไขสินทรัพย์");
  await fillAsset(dialog, { name: "ออมทรัพย์ ธ.กรุงไทย", note: "เปลี่ยนชื่อ" });
  await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog).toBeHidden();
  stored = (await storedAssets(page))[0];
  expect(JSON.stringify(stored.history), "name-only edit leaves history untouched").toBe(beforeNameEdit);
  expect(stored.valueSatang).toBe(13_000_055);
  expect(stored.name).toBe("ออมทรัพย์ ธ.กรุงไทย");
  expect(stored.note).toBe("เปลี่ยนชื่อ");
  await expect(group(page, "สินทรัพย์สภาพคล่อง")).toContainText("ออมทรัพย์ ธ.กรุงไทย");
  await expect(group(page, "สินทรัพย์สภาพคล่อง")).toContainText("เปลี่ยนชื่อ");
  await shot(page, FLOW, "08-edit-name-only", "light");
});

test("[M] changing the category moves the asset between groups and the liquid total", async ({ page }) => {
  await seed(page, scenario({ assets: [assetOf("ก้อนเงิน", "cash", 1_000_000)] }));
  await expect(group(page, "สินทรัพย์สภาพคล่อง")).toContainText("ก้อนเงิน");
  await page.getByRole("button", { name: "แก้ไขสินทรัพย์ ก้อนเงิน" }).click();
  const dialog = modal(page, "แก้ไขสินทรัพย์");
  await expect(dialog).toContainText("นับเป็นสินทรัพย์สภาพคล่อง");
  await fillAsset(dialog, { category: "gold" });
  await expect(dialog).toContainText("ไม่นับเป็นสินทร");
  await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(group(page, "สินทรัพย์เพื่อการลงทุน")).toContainText("ก้อนเงิน");
  await expect(group(page, "สินทรัพย์สภาพคล่อง")).toHaveCount(0);
  await expect(hero(page).locator("p", { hasText: "สินทรัพย์สภาพคล่อง" }).locator("xpath=following-sibling::p[1]")).toHaveText("฿0.00");
  await expect(ratio(page, "liquidity")).toContainText("0.0 เดือน");
  await expect(ratio(page, "liquidity")).toContainText("ควรปรับปรุง");
});

test("[M] delete asks for confirmation, cancel and Escape keep the asset, confirm removes it", async ({ page }) => {
  await seed(page, scenario({ assets: [assetOf("รถยนต์ Yaris", "vehicle", 20_000_000), assetOf("เงินสด", "cash", 100_000)] }));
  const trigger = page.getByRole("button", { name: "ลบสินทรัพย์ รถยนต์ Yaris" });
  await trigger.click();
  let confirm = modal(page, "ลบสินทรัพย์");
  await expect(confirm).toContainText("รถยนต์ Yaris");
  await expect(confirm).toContainText("฿200,000.00");
  await expect(confirm).toContainText("ไม่สามารถกู้คืนได้");
  await shot(page, FLOW, "09-delete-confirm", "light");
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  expect(await storedAssets(page)).toHaveLength(2);
  await trigger.click();
  confirm = modal(page, "ลบสินทรัพย์");
  await confirm.getByRole("button", { name: "ยกเลิก" }).click();
  await expect(confirm).toBeHidden();
  expect(await storedAssets(page)).toHaveLength(2);
  await trigger.click();
  confirm = modal(page, "ลบสินทรัพย์");
  await confirm.getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(page.getByText("รถยนต์ Yaris")).toHaveCount(0);
  expect((await storedAssets(page)).map((a) => a.name)).toEqual(["เงินสด"]);
  await expect(netWorth(page)).toHaveText(money(100_000 - TOTAL_DEBT));
  await page.getByRole("button", { name: "ลบสินทรัพย์ เงินสด" }).click();
  await modal(page, "ลบสินทรัพย์").getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(page.getByText("ยังไม่มีสินทรัพย์")).toBeVisible();
  expect(await storedAssets(page)).toEqual([]);
  await shot(page, FLOW, "09-after-delete-all", "light");
});

test("[M] validation: empty name, blank, negative, junk, zero, huge values and length limits", async ({ page }) => {
  await seed(page, scenario());
  let dialog = await openAdd(page);
  const save = dialog.getByRole("button", { name: "บันทึก", exact: true });
  await save.click();
  await expect(dialog.getByText("ใส่ชื่อสินทรัพย์")).toBeVisible();
  await expect(dialog.getByText("กรอกมูลค่าเป็นตัวเลข (บาท) ตั้งแต่ 0 ขึ้นไป")).toBeVisible();
  await shot(page, FLOW, "10-validation-empty", "light");
  await fillAsset(dialog, { name: "x" });
  await expect(dialog.getByText("ใส่ชื่อสินทรัพย์")).toHaveCount(0);
  await expect(dialog.getByText("กรอกมูลค่าเป็นตัวเลข (บาท) ตั้งแต่ 0 ขึ้นไป")).toBeVisible();

  for (const bad of ["-5", "-0.01", "abc", "1e3", "12.345", "1,2,3x", "   "]) {
    await fillAsset(dialog, { value: bad });
    await save.click();
    await expect(dialog, `value "${bad}" must not save`).toBeVisible();
    await expect(dialog.getByText("กรอกมูลค่าเป็นตัวเลข (บาท) ตั้งแต่ 0 ขึ้นไป"), `value "${bad}" shows the number error`).toBeVisible();
  }
  expect(await storedAssets(page)).toEqual([]);

  await fillAsset(dialog, { value: "99999999999999999999" });
  await save.click();
  await expect(dialog, "value far above the limit must not save").toBeVisible();
  const hugeError = await dialog.locator("span.text-danger-text, [role=alert]").allInnerTexts();
  console.log(`huge value error [${projectName()}]: ${JSON.stringify(hugeError)}`);
  expect(hugeError.length, "an error message is shown for a huge value").toBeGreaterThan(0);
  expect(await storedAssets(page)).toEqual([]);
  await shot(page, FLOW, "10-validation-huge", "light");

  await fillAsset(dialog, { value: "90071992547409.92" });
  await save.click();
  await expect(dialog, "one satang above MAX_SAFE_INTEGER must not save").toBeVisible();
  expect(await storedAssets(page)).toEqual([]);

  await fillAsset(dialog, { name: "a".repeat(201), value: "10", note: "n".repeat(1001) });
  expect((await dialog.getByLabel("ชื่อสินทรัพย์").inputValue()).length, "name input is capped at 200 characters, so the length error is unreachable from the UI").toBe(200);
  expect((await dialog.getByLabel("หมายเหตุ (ถ้ามี)").inputValue()).length, "note input is capped at 1000 characters").toBe(1000);
  await dialog.getByLabel("ชื่อสินทรัพย์").fill("");
  await dialog.getByLabel("ชื่อสินทรัพย์").pressSequentially("ข".repeat(230));
  expect((await dialog.getByLabel("ชื่อสินทรัพย์").inputValue()).length, "typing is capped at 200 characters").toBe(200);
  await dialog.getByLabel("หมายเหตุ (ถ้ามี)").fill("");
  await dialog.getByLabel("หมายเหตุ (ถ้ามี)").evaluate((el) => (el as HTMLInputElement).focus());
  await page.keyboard.insertText("m".repeat(1100));
  expect((await dialog.getByLabel("หมายเหตุ (ถ้ามี)").inputValue()).length, "pasted note is capped at 1000 characters").toBe(1000);
  await shot(page, FLOW, "10-validation-lengths-capped", "light");
  await save.click();
  await expect(dialog).toBeHidden();
  const [first] = await storedAssets(page);
  expect(first.name.length).toBe(200);
  expect(first.note.length).toBe(1000);
  expect(first.valueSatang).toBe(1000);
  await expect(page.locator("body")).not.toContainText("NaN");
  await noOverflow(page);
  await shot(page, FLOW, "10-long-name-note-card", "light");

  dialog = await openAdd(page);
  await fillAsset(dialog, { name: "ศูนย์", value: "0" });
  await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog, "zero value is accepted").toBeHidden();
  expect((await storedAssets(page)).find((a) => a.name === "ศูนย์")?.valueSatang).toBe(0);

  dialog = await openAdd(page);
  await fillAsset(dialog, { name: "สูงสุด", value: "90071992547409.91" });
  await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  const accepted = await dialog.isHidden();
  console.log(`max safe value accepted [${projectName()}]: ${accepted}`);
  await expect(page.locator("body")).not.toContainText("NaN");
  await expect(page.locator("body")).not.toContainText("Infinity");
  await noOverflow(page);
  await shot(page, FLOW, "10-max-value-layout", "light");
});

test("[M] modal is centred with margin and scrolls internally on a short viewport", async ({ page }) => {
  await seed(page, scenario());
  const original = page.viewportSize()!;
  const width = original.width;
  await page.setViewportSize({ width, height: 380 });
  const dialog = await openAdd(page);
  await fillAsset(dialog, { name: "x" });
  const geometry = await dialog.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const scroller = Array.from(el.querySelectorAll<HTMLElement>("*")).find((child) => getComputedStyle(child).overflowY === "auto");
    return {
      top: r.top, bottom: window.innerHeight - r.bottom, left: r.left, right: window.innerWidth - r.right, height: r.height, vh: window.innerHeight,
      scrollable: scroller ? scroller.scrollHeight > scroller.clientHeight : false,
      hasScroller: Boolean(scroller),
      bodyScrolls: document.documentElement.scrollHeight > document.documentElement.clientHeight,
    };
  });
  console.log(`modal geometry [${projectName()}] ${JSON.stringify(geometry)}`);
  expect(geometry.top, "top margin").toBeGreaterThanOrEqual(15);
  expect(geometry.bottom, "bottom margin").toBeGreaterThanOrEqual(15);
  expect(geometry.left, "left margin").toBeGreaterThanOrEqual(15);
  expect(geometry.right, "right margin").toBeGreaterThanOrEqual(15);
  expect(Math.abs(geometry.top - geometry.bottom), "vertically centred").toBeLessThanOrEqual(1);
  expect(geometry.height).toBeLessThanOrEqual(geometry.vh - 32);
  expect(geometry.hasScroller && geometry.scrollable, "content scrolls inside the dialog").toBe(true);
  await shot(page, FLOW, "11-modal-short-viewport-top", "light");
  const save = dialog.getByRole("button", { name: "บันทึก", exact: true });
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
  await shot(page, FLOW, "11-modal-short-viewport-scrolled", "light");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.setViewportSize(original);
});

test("[M] primary buttons keep white text in the light theme", async ({ page }) => {
  await seed(page, scenario());
  await setTheme(page, "light");
  const add = page.getByRole("button", { name: "เพิ่มสินทรัพย์", exact: true });
  const first = page.getByRole("button", { name: "เพิ่มสินทรัพย์รายการแรก" });
  for (const button of [add, first]) {
    const colour = await rgbOf(button, "color");
    const background = await rgbOf(button, "backgroundColor");
    expect(colour.rgb, "label colour").toBe("rgb(255, 255, 255)");
    expect(contrast(colour.rgb, background.rgb), `white on ${background.rgb}`).toBeGreaterThanOrEqual(4.5);
  }
  await add.click();
  const save = modal(page, "เพิ่มสินทรัพย์").getByRole("button", { name: "บันทึก", exact: true });
  expect((await rgbOf(save, "color")).rgb).toBe("rgb(255, 255, 255)");
  expect(contrast("rgb(255, 255, 255)", (await rgbOf(save, "backgroundColor")).rgb)).toBeGreaterThanOrEqual(4.5);
  await shot(page, FLOW, "12-primary-buttons-white-text", "light");
  await page.keyboard.press("Escape");
  await setTheme(page, "dark");
  await shot(page, FLOW, "12-primary-buttons", "dark");
  await setTheme(page, "light");
});

test("[M] guest mode keeps assets across reload and a fresh page in the same browser", async ({ page, context }) => {
  await seed(page, scenario());
  await addViaUi(page, { name: "เงินฝากถาวร", category: "deposit", value: "1234.56", note: "ทดสอบรีโหลด" });
  await page.reload();
  await expect(group(page, "สินทรัพย์สภาพคล่อง")).toContainText("เงินฝากถาวร");
  await expect(netWorth(page)).toHaveText(money(123_456 - TOTAL_DEBT));
  const second = await context.newPage();
  await second.goto(PAGE_URL);
  await expect(second.getByTestId("month-label")).toBeVisible();
  await expect(second.getByText("เงินฝากถาวร")).toBeVisible();
  await expect(second.getByText("ทดสอบรีโหลด")).toBeVisible();
  await second.close();
  await shot(page, FLOW, "13-persisted-after-reload", "light");
});

test("[M] export then import round-trips assets with history", async ({ page }) => {
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  const assets = [
    assetOf("ออมทรัพย์", "deposit", 12_000_000, [["2026-09", 9_000_000], [NOV, 12_000_000]], "บัญชีหลัก"),
    assetOf("ทอง", "gold", 8_500_050, [["2026-10", 8_000_000], [NOV, 8_500_050]]),
  ];
  const state = scenario({ assets });
  await seed(page, state, { path: "/settings" });
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "ส่งออก JSON", exact: true }).click();
  const download = await downloadPromise;
  const file = path.join(DOWNLOADS, `${projectName()}-${download.suggestedFilename()}`);
  await download.saveAs(file);
  const exported = JSON.parse(fs.readFileSync(file, "utf8"));
  const exportedAssets: Asset[] = exported.assets ?? exported.state?.assets ?? exported.data?.assets;
  expect(exportedAssets, "export contains assets").toBeTruthy();
  expect(exportedAssets.map((a) => [a.name, a.valueSatang, a.history.length])).toEqual([["ออมทรัพย์", 12_000_000, 2], ["ทอง", 8_500_050, 2]]);

  await page.goto(PAGE_URL);
  await expect(page.getByTestId("month-label")).toBeVisible();
  for (const name of ["ออมทรัพย์", "ทอง"]) {
    await page.getByRole("button", { name: `ลบสินทรัพย์ ${name}` }).click();
    await modal(page, "ลบสินทรัพย์").getByRole("button", { name: "ลบ", exact: true }).click();
  }
  await expect(page.getByText("ยังไม่มีสินทรัพย์")).toBeVisible();

  await page.goto("/settings");
  await expect(page.getByTestId("month-label")).toBeVisible();
  await page.locator('input[type="file"]').first().setInputFiles(file);
  const confirm = page.getByRole("dialog", { name: /แทนที่ข้อมูลทั้งหมด|นำเข้า/ });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "นำเข้า", exact: true }).click();
  await expect(confirm).toBeHidden();

  await page.goto(PAGE_URL);
  await expect(page.getByTestId("month-label")).toBeVisible();
  await expect(group(page, "สินทรัพย์สภาพคล่อง")).toContainText("ออมทรัพย์");
  await expect(group(page, "สินทรัพย์เพื่อการลงทุน")).toContainText("ทอง");
  await expect(netWorth(page)).toHaveText(money(12_000_000 + 8_500_050 - TOTAL_DEBT));
  const restored = await storedAssets(page);
  expect(restored.map((a) => ({ name: a.name, category: a.category, value: a.valueSatang, note: a.note, history: a.history })).sort((a, b) => a.name.localeCompare(b.name, "th"))).toEqual(
    assets.map((a) => ({ name: a.name, category: a.category, value: a.valueSatang, note: a.note, history: a.history })).sort((a, b) => a.name.localeCompare(b.name, "th")),
  );
  await expect(page.locator(".recharts-line")).toHaveCount(1);
  await shot(page, FLOW, "14-import-roundtrip", "light");
});

test("sidebar entry is visible on desktop, active on the page and the page is reachable by keyboard", async ({ page }) => {
  await seed(page, scenario({ assets: RICH_ASSETS() }), { path: "/debts" });
  const nav = page.getByRole("navigation", { name: "เมนูหลัก" });
  const link = nav.getByRole("link", { name: "ความมั่งคั่งสุทธิ" });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "/net-worth");
  const inactive = await rgbOf(link, "color");
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/net-worth$/);
  const activeColour = await rgbOf(nav.getByRole("link", { name: "ความมั่งคั่งสุทธิ" }), "color");
  console.log(`nav colour inactive ${inactive.rgb} active ${activeColour.rgb}`);
  expect(activeColour.rgb, "active item is styled differently from an inactive one").not.toBe(inactive.rgb);
  await expect(page.getByRole("heading", { name: "ความมั่งคั่งสุทธิ", level: 1 })).toBeVisible();
  await shot(page, FLOW, "15-sidebar-entry");
});

test("[M] mobile navigation: report whether the net worth page is reachable from the bottom bar", async ({ page }) => {
  await seed(page, scenario(), { path: "/debts" });
  const visibleLinks = page.locator('a[href="/net-worth"]:visible');
  const count = await visibleLinks.count();
  console.log(`visible links to /net-worth on ${projectName()} viewport: ${count}`);
  if (projectName() === "desktop") expect(count).toBeGreaterThan(0);
  await shot(page, FLOW, "15-nav-visibility");
});

test("[M] accessibility: labelled fields, Escape closes without saving, focus is trapped, one status region, labelled icon buttons", async ({ page }) => {
  await seed(page, scenario({ assets: RICH_ASSETS() }));
  await expect(page.locator('[role="status"]:visible')).toHaveCount(1);
  const liveRegions = await page.locator("main [aria-live]").evaluateAll((els) => els.map((el) => `${el.tagName}.${el.className}`));
  console.log(`aria-live inside main [${projectName()}]: ${JSON.stringify(liveRegions)}`);
  expect(liveRegions.filter((entry) => !entry.includes("recharts")), "no page-authored aria-live regions in main").toEqual([]);
  const unlabeled = await page.locator("main button").evaluateAll((buttons) => buttons.filter((b) => !(b.textContent ?? "").trim() && !b.getAttribute("aria-label")).length);
  expect(unlabeled, "icon-only buttons in main have aria-labels").toBe(0);
  await expect(page.getByRole("img", { name: /สัดส่วนสินทรัพย์/ })).toHaveCount(1);

  const trigger = page.getByRole("button", { name: "เพิ่มสินทรัพย์", exact: true });
  await trigger.click();
  const dialog = modal(page, "เพิ่มสินทรัพย์");
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  for (const label of ["ชื่อสินทรัพย์", "หมวดหมู่", "มูลค่าปัจจุบัน (บาท)", "หมายเหตุ (ถ้ามี)"]) await expect(dialog.getByLabel(label)).toBeVisible();
  await dialog.getByLabel("ชื่อสินทรัพย์").fill("ไม่ควรถูกบันทึก");
  await dialog.getByLabel("มูลค่าปัจจุบัน (บาท)").fill("999");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await storedAssets(page)).toHaveLength(RICH_ASSETS().length);
  const focusedAfterClose = await page.evaluate(() => document.activeElement?.tagName ?? "");
  console.log(`focus after Escape [${projectName()}]: ${focusedAfterClose}`);

  await trigger.click();
  const reopened = modal(page, "เพิ่มสินทรัพย์");
  await expect(reopened.getByLabel("ชื่อสินทรัพย์")).toHaveValue("");
  await expect(reopened.getByLabel("ชื่อสินทรัพย์"), "modal opens with focus on the name field").toBeFocused();
  const order: string[] = [];
  for (let i = 0; i < 9; i++) {
    order.push(await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return `${el?.tagName}:${el?.getAttribute("aria-label") ?? el?.textContent?.trim().slice(0, 12) ?? ""}`;
    }));
    await page.keyboard.press("Tab");
  }
  console.log(`tab order [${projectName()}]: ${order.join(" > ")}`);
  const inside = await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
  expect(inside, "focus never leaves the dialog while tabbing").toBe(true);
  await page.keyboard.press("Escape");
  await expect(reopened).toBeHidden();

  await trigger.click();
  const cycle = modal(page, "เพิ่มสินทรัพย์");
  const name = cycle.getByLabel("ชื่อสินทรัพย์");
  await expect(name).toBeFocused();
  const sequence = ["หมวดหมู่", "มูลค่าปัจจุบัน (บาท)", "หมายเหตุ (ถ้ามี)"];
  for (const label of sequence) {
    await page.keyboard.press("Tab");
    await expect(cycle.getByLabel(label), `Tab reaches ${label}`).toBeFocused();
  }
  await page.keyboard.press("Tab");
  await expect(cycle.getByRole("button", { name: "ยกเลิก" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cycle.getByRole("button", { name: "บันทึก", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cycle.getByRole("button", { name: "ปิด" }), "Tab continues to the close button").toBeFocused();
  await page.keyboard.press("Tab");
  await expect(name, "Tab wraps back to the first field").toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(cycle.getByRole("button", { name: "ปิด" }), "Shift+Tab from the name field reaches the close button").toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(cycle.getByRole("button", { name: "บันทึก", exact: true }), "Shift+Tab wraps to the last control").toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(cycle.getByRole("button", { name: "ยกเลิก" })).toBeFocused();
  await name.focus();
  await name.fill("พิมพ์แล้วกด Escape");
  await page.keyboard.press("Escape");
  await expect(cycle).toBeHidden();
  expect(await storedAssets(page)).toHaveLength(RICH_ASSETS().length);

  await page.getByRole("button", { name: "แก้ไขสินทรัพย์ คอนโด" }).click();
  const edit = modal(page, "แก้ไขสินทรัพย์");
  await expect(edit.getByLabel("ชื่อสินทรัพย์"), "edit modal also focuses the name field").toBeFocused();
  await expect(edit.getByLabel("ชื่อสินทรัพย์")).toHaveValue("คอนโด");
  await shot(page, FLOW, "18-modal-focus-name", "light");
  await page.keyboard.press("Escape");
  await expect(edit).toBeHidden();

  await page.getByRole("button", { name: "ลบสินทรัพย์ คอนโด" }).click();
  await expect(modal(page, "ลบสินทรัพย์")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal(page, "ลบสินทรัพย์")).toBeHidden();
  expect(await storedAssets(page)).toHaveLength(RICH_ASSETS().length);

  await page.getByRole("button", { name: "เพิ่มสินทรัพย์", exact: true }).click();
  const form = modal(page, "เพิ่มสินทรัพย์");
  await form.getByLabel("ชื่อสินทรัพย์").fill("กดเอนเตอร์");
  await form.getByLabel("มูลค่าปัจจุบัน (บาท)").fill("10");
  await form.getByLabel("มูลค่าปัจจุบัน (บาท)").press("Enter");
  await expect(form).toBeHidden();
  expect((await storedAssets(page)).some((a) => a.name === "กดเอนเตอร์")).toBe(true);
});

test("[M] light and dark dashboards stay free of horizontal overflow and text keeps 4.5:1 contrast", async ({ page }) => {
  await seed(page, scenario({ assets: RICH_ASSETS(), receivable: true }));
  for (const theme of ["light", "dark"] as Theme[]) {
    await setTheme(page, theme);
    await noOverflow(page);
    const background = await rgbOf(page.locator("body"), "backgroundColor");
    const muted = await rgbOf(page.locator("h1 + p"), "color");
    const ratioText = await rgbOf(ratio(page, "liquidity").locator("p.text-xs").first(), "color");
    const cardBg = await rgbOf(ratio(page, "liquidity"), "backgroundColor");
    console.log(`contrast ${theme} [${projectName()}]: subtitle ${contrast(muted.rgb, background.rgb).toFixed(2)}, ratio explanation ${contrast(ratioText.rgb, cardBg.rgb).toFixed(2)}`);
    expect(contrast(muted.rgb, background.rgb)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(ratioText.rgb, cardBg.rgb)).toBeGreaterThanOrEqual(4.5);
    for (const id of ["liquidity", "debt_to_asset", "savings", "net_worth"]) {
      const badge = ratio(page, id).locator("span").first();
      const fg = await rgbOf(badge, "color");
      const bg = await rgbOf(badge, "backgroundColor");
      const effectiveBg = bg.rgb.startsWith("rgba") ? cardBg : bg;
      console.log(`badge ${id} ${theme}: ${fg.rgb} on ${effectiveBg.rgb} = ${contrast(fg.rgb, effectiveBg.rgb).toFixed(2)}`);
    }
    await shot(page, FLOW, "16-theme-sweep", theme);
  }
});

async function installGate(page: Page) {
  let armed = false;
  let open: () => void = () => {};
  let current: Promise<void> = Promise.resolve();
  await page.route(CHUNK, async (route) => {
    if (!armed) {
      await route.continue().catch(() => {});
      return;
    }
    const waiting = current;
    await waiting;
    await route.continue().catch(() => {});
  });
  return {
    arm() {
      armed = true;
      current = new Promise<void>((resolve) => {
        open = resolve;
      });
    },
    release() {
      armed = false;
      open();
    },
  };
}

test("[M] skeleton while the route chunk is slow, then loaded layout: CLS and position deltas", async ({ page }) => {
  const gate = await installGate(page);
  const state = scenario({ assets: [assetOf("ออมทรัพย์", "deposit", 12_000_000, [["2026-09", 9_000_000], [NOV, 12_000_000]]), assetOf("รถ", "vehicle", 35_000_000, [["2026-09", 38_000_000], [NOV, 35_000_000]])], receivable: true });
  await seed(page, state, { path: "/" });
  gate.arm();
  await page.waitForTimeout(900);
  const clsBefore = await page.evaluate(() => {
    const w = window as unknown as { __cls: { total: number }; __clsObserver: PerformanceObserver };
    w.__clsObserver.takeRecords();
    return w.__cls.total;
  });
  const link = page.locator('a[href="/net-worth"]:visible').first();
  if ((await link.count()) > 0) await link.click();
  else await page.locator('a[href="/net-worth"]').first().dispatchEvent("click");
  const region = page.locator('[role="status"]').filter({ hasText: "กำลังโหลดข้อมูล" });
  await expect(region).toHaveCount(1, { timeout: 5000 });
  await expect.poll(() => region.evaluate((el) => Number(getComputedStyle(el).opacity)), { timeout: 4000 }).toBe(1);
  await expect(region).toHaveAttribute("aria-busy", "true");
  expect(await page.evaluate(() => /\d+\s?%/.test(document.querySelector('[role="status"].animate-reveal')?.textContent ?? "")), "no fake percent").toBe(false);
  const measure = () =>
    page.evaluate(() => {
      const rect = (el: Element | null) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round((r.top + window.scrollY) * 10) / 10, left: Math.round(r.left * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 };
      };
      const root = document.querySelector("main > div");
      const cards = Array.from(document.querySelectorAll("main .rounded-xl"));
      const grids = Array.from(document.querySelectorAll("main div.grid")).map((el) => ({ cols: getComputedStyle(el).gridTemplateColumns.split(" ").length, rect: rect(el) }));
      return { root: rect(root), firstCard: rect(cards[0]), metrics: rect(document.querySelector("main div.border-t.grid")), grids, cardCount: cards.length, pageHeight: document.documentElement.scrollHeight };
    });
  const skeleton = await measure();
  await shot(page, FLOW, "17-skeleton", "light");
  gate.release();
  await expect(page.getByRole("heading", { name: "ความมั่งคั่งสุทธิ", level: 1 })).toBeVisible({ timeout: 10000 });
  await expect(region).toHaveCount(0);
  await page.waitForTimeout(500);
  const loaded = await measure();
  await shot(page, FLOW, "17-loaded", "light");
  const clsAfter = await page.evaluate(() => {
    const w = window as unknown as { __cls: { total: number }; __clsObserver: PerformanceObserver };
    for (const entry of w.__clsObserver.takeRecords() as unknown as { value: number; hadRecentInput: boolean }[]) if (!entry.hadRecentInput) w.__cls.total += entry.value;
    return w.__cls.total;
  });
  const cls = clsAfter - clsBefore;
  const lines = [
    `net-worth [${projectName()}] CLS delta=${cls.toFixed(4)}`,
    `  root left/width ${skeleton.root?.left}/${skeleton.root?.width} -> ${loaded.root?.left}/${loaded.root?.width}`,
    `  first card top ${skeleton.firstCard?.top} -> ${loaded.firstCard?.top}, height ${skeleton.firstCard?.height} -> ${loaded.firstCard?.height}, width ${skeleton.firstCard?.width} -> ${loaded.firstCard?.width}`,
    `  hero metrics grid top ${skeleton.metrics?.top} -> ${loaded.metrics?.top}`,
    `  grids (cols,top): skeleton ${JSON.stringify(skeleton.grids.map((g) => [g.cols, g.rect?.top]))} loaded ${JSON.stringify(loaded.grids.map((g) => [g.cols, g.rect?.top]))}`,
    `  page height ${skeleton.pageHeight} -> ${loaded.pageHeight}`,
  ];
  console.log(lines.join("\n"));
  expect(cls, `CLS ${cls}`).toBeLessThan(0.1);
  expect(Math.abs(skeleton.root!.left - loaded.root!.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(skeleton.root!.width - loaded.root!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(skeleton.firstCard!.top - loaded.firstCard!.top), "first card top within 8px").toBeLessThanOrEqual(8);
  expect(Math.abs(skeleton.firstCard!.width - loaded.firstCard!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(skeleton.firstCard!.height - loaded.firstCard!.height), "hero card height within 24px").toBeLessThanOrEqual(24);
  expect(Math.abs(skeleton.metrics!.top - loaded.metrics!.top), "hero metrics grid top within 8px").toBeLessThanOrEqual(8);
  expect(skeleton.grids[0].cols).toBe(loaded.grids[0].cols);
});

for (const width of [320, 375, 414]) {
  test(`[M] subtitle stays on two single lines and never wraps at ${width}px`, async ({ page }) => {
    await seed(page, scenario({ assets: RICH_ASSETS() }));
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByRole("heading", { name: "ความมั่งคั่งสุทธิ", level: 1 })).toBeVisible();
    const lines = await page.locator("h1").locator("xpath=..").evaluate((block) => {
      const lineCount = (el: Element) => {
        const style = getComputedStyle(el);
        const lineHeight = parseFloat(style.lineHeight);
        return { height: el.getBoundingClientRect().height, lineHeight, lines: Math.round(el.getBoundingClientRect().height / lineHeight), overflow: el.scrollWidth > el.clientWidth };
      };
      const button = document.querySelector("main button") as HTMLElement;
      const blockRect = block.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      return {
        h1: lineCount(block.querySelector("h1")!),
        subtitles: Array.from(block.querySelectorAll("p")).map((p) => ({ text: p.textContent, ...lineCount(p) })),
        blockRight: blockRect.right,
        buttonLeft: buttonRect.left,
        buttonRight: buttonRect.right,
        vw: window.innerWidth,
      };
    });
    console.log(`subtitle ${width}px [${projectName()}]: ${JSON.stringify(lines)}`);
    expect(lines.subtitles.length).toBe(2);
    for (const line of lines.subtitles) {
      expect(line.lines, `"${line.text}" occupies one line at ${width}px`).toBe(1);
      expect(line.overflow, `"${line.text}" does not overflow at ${width}px`).toBe(false);
    }
    expect(lines.h1.lines).toBe(1);
    expect(lines.blockRight, "text block does not run under the add button").toBeLessThanOrEqual(lines.buttonLeft + 0.5);
    expect(lines.buttonRight, "add button stays inside the viewport").toBeLessThanOrEqual(lines.vw);
    const addButton = page.getByRole("button", { name: "เพิ่มสินทรัพย์" }).first();
    await expect(addButton, "add button keeps accessible name").toBeVisible();
    const box = (await addButton.boundingBox())!;
    console.log(`add button ${width}px [${projectName()}]: ${box.width}x${box.height}`);
    expect(box.height, "add button touch height").toBeGreaterThanOrEqual(40);
    expect(box.width, "add button touch width").toBeGreaterThanOrEqual(40);
    if (width < 360) {
      expect(await addButton.evaluate((el) => (el.textContent ?? "").trim().length > 0 && el.querySelector("svg") !== null), "icon plus label in DOM").toBe(true);
      const visibleLabel = await addButton.locator("span").first().evaluate((el) => el.getBoundingClientRect().width);
      expect(visibleLabel, "label visually hidden below 360px").toBeLessThanOrEqual(1);
    }
    await noOverflow(page);
    await shot(page, FLOW, `19-subtitle-${width}`, "light");
    await setTheme(page, "dark");
    await shot(page, FLOW, `19-subtitle-${width}`, "dark");
  });
}
