import { type Page } from "@playwright/test";
import { financialRatios, ownMonthlyOutflow, summarizeNetWorth } from "@/features/finance/domain/assets";
import { computeKpis, monthSummary } from "@/features/finance/domain/cashflow";
import { formatTHB, toSatang } from "@/features/finance/domain/money";
import { totalOutstanding } from "@/features/finance/domain/receivables";
import { totalDebtBalance } from "@/features/finance/domain/schedule";
import type { AppState, Asset } from "@/features/finance/domain/types";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { E2E_NOW } from "../helpers";
import { expect, rgbOf, setTheme, shot, storedState, test } from "./support";

const FLOW = "net-worth";
const MONTH = "2026-11";
const A_DEPOSIT = "30000000-0000-4000-8000-000000000001";
const A_GOLD = "30000000-0000-4000-8000-000000000002";
const A_CAR = "30000000-0000-4000-8000-000000000003";
const R1 = "10000000-0000-4000-8000-000000000001";

const asset = (id: string, name: string, category: Asset["category"], baht: string, history: [string, string][]): Asset => ({
  id, name, category, valueSatang: toSatang(baht), note: "",
  history: history.map(([month, value]) => ({ month, valueSatang: toSatang(value) })),
  createdAt: "2026-09-01T03:00:00.000Z", updatedAt: "2026-11-20T03:00:00.000Z",
});

function emptyScenario(): AppState {
  return createNov2026State(new Date("2026-11-24T00:00:00Z"));
}

function richScenario(): AppState {
  const base = emptyScenario();
  return {
    ...base,
    assets: [
      asset(A_DEPOSIT, "ออมทรัพย์ KBank", "deposit", "120000", [["2026-09", "90000"], ["2026-10", "100000"], [MONTH, "120000"]]),
      asset(A_GOLD, "ทองคำแท่ง 2 บาท", "gold", "85000.50", [["2026-10", "80000"], [MONTH, "85000.50"]]),
      asset(A_CAR, "รถยนต์ Yaris", "vehicle", "350000", [["2026-09", "380000"], [MONTH, "350000"]]),
    ],
    receivables: [{ id: R1, person: "เปา", description: "ยืมค่าเทอม", principalSatang: toSatang("5000"), lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00.000Z" }],
  };
}

async function seed(page: Page, state: AppState) {
  await page.context().clock.setFixedTime(E2E_NOW);
  const payload = JSON.stringify({ state: { state }, version: 1 });
  await page.addInitScript(([key, value]) => { if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value); }, ["fintrack:v1", payload] as const);
  await page.goto("/net-worth");
  await expect(page.getByTestId("month-label")).toBeVisible();
  await expect(page.getByRole("heading", { name: "ความมั่งคั่งสุทธิ", level: 1 })).toBeVisible();
}

async function noHorizontalOverflow(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `scrollWidth ${scroll} must not exceed viewport ${client}`).toBeLessThanOrEqual(client);
}

const expected = (state: AppState) =>
  summarizeNetWorth({ assets: state.assets, debtSatang: totalDebtBalance(state), receivablesSatang: totalOutstanding(state) });

test("[M] empty state shows net worth from debts only and the add call to action", async ({ page }) => {
  const state = emptyScenario();
  await seed(page, state);
  await setTheme(page, "light");
  await expect(page.getByText("ยังไม่มีสินทรัพย์")).toBeVisible();
  await expect(page.getByTestId("net-worth-value")).toHaveText(formatTHB(-totalDebtBalance(state)));
  await expect(page.getByRole("button", { name: "เพิ่มสินทรัพย์รายการแรก" })).toBeVisible();
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "01-empty", "light");
  await setTheme(page, "dark");
  await shot(page, FLOW, "01-empty", "dark");
});

test("[M] add an asset through the modal and the hero updates and persists", async ({ page }) => {
  const state = emptyScenario();
  await seed(page, state);
  await setTheme(page, "light");
  await page.getByRole("button", { name: "เพิ่มสินทรัพย์", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "เพิ่มสินทรัพย์" });
  await expect(dialog).toBeVisible();
  const save = dialog.getByRole("button", { name: "บันทึก" });
  expect((await rgbOf(save, "color")).rgb).toBe("rgb(255, 255, 255)");
  await save.click();
  await expect(dialog.getByText("ใส่ชื่อสินทรัพย์")).toBeVisible();
  await expect(dialog.getByText("กรอกมูลค่าเป็นตัวเลข (บาท) ตั้งแต่ 0 ขึ้นไป")).toBeVisible();
  await shot(page, FLOW, "02-modal-errors", "light");

  await dialog.getByLabel("ชื่อสินทรัพย์").fill("กองทุนตลาดเงิน K-CASH");
  await dialog.getByLabel("หมวดหมู่").selectOption("money_market");
  await dialog.getByLabel("มูลค่าปัจจุบัน (บาท)").fill("25,000.75");
  await dialog.getByLabel("หมายเหตุ (ถ้ามี)").fill("เงินสำรองฉุกเฉิน");
  await shot(page, FLOW, "03-modal-filled", "light");
  await save.click();
  await expect(dialog).toBeHidden();

  const stored = await storedState(page);
  expect(stored.assets).toHaveLength(1);
  expect(stored.assets[0]).toMatchObject({ name: "กองทุนตลาดเงิน K-CASH", category: "money_market", valueSatang: 2_500_075, note: "เงินสำรองฉุกเฉิน" });
  expect(stored.assets[0].history).toEqual([{ month: MONTH, valueSatang: 2_500_075 }]);
  await expect(page.getByTestId("net-worth-value")).toHaveText(formatTHB(2_500_075 - totalDebtBalance(state)));
  await expect(page.getByText("อัปเดต 24/11/2026")).toBeVisible();
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "04-after-add", "light");

  await page.reload();
  await expect(page.getByText("กองทุนตลาดเงิน K-CASH")).toBeVisible();
});

test("[M] dashboard: breakdown, history chart, comparison, ratios and receivables line", async ({ page }) => {
  const state = richScenario();
  await seed(page, state);
  const sum = expected(state);
  const month = monthSummary(state, MONTH);
  const kpis = computeKpis(state, MONTH);
  const ratios = financialRatios({
    liquidAssetsSatang: sum.liquidAssetsSatang, totalAssetsSatang: sum.totalAssetsSatang, debtSatang: sum.debtSatang,
    netWorthSatang: sum.netWorthSatang, monthlyOutflowSatang: ownMonthlyOutflow(month), savingsRatePct: kpis.income > 0 ? kpis.savingsRatePct : null,
  });

  await expect(page.getByTestId("net-worth-value")).toHaveText(formatTHB(sum.netWorthSatang));
  const hero = page.getByRole("region", { name: "สรุปความมั่งคั่งสุทธิ" });
  await expect(hero).toContainText(formatTHB(sum.totalAssetsSatang));
  await expect(hero).toContainText(formatTHB(sum.debtSatang));
  await expect(hero).toContainText("ลูกหนี้ค้างรับ");
  await expect(hero).toContainText(formatTHB(toSatang("5000")));
  await expect(hero).toContainText(formatTHB(sum.netWorthWithReceivablesSatang));
  for (const r of ratios) await expect(page.getByTestId(`ratio-${r.id}`)).toContainText(r.display);
  await expect(page.getByText("มูลค่าสินทรัพย์รวมย้อนหลัง")).toBeVisible();
  await expect(page.locator(".recharts-line")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "สินทรัพย์สภาพคล่อง" })).toContainText("ออมทรัพย์ KBank");
  await expect(page.getByRole("region", { name: "สินทรัพย์ส่วนตัว" })).toContainText("รถยนต์ Yaris");
  await noHorizontalOverflow(page);
  await setTheme(page, "light");
  await shot(page, FLOW, "05-dashboard", "light");
  await setTheme(page, "dark");
  await shot(page, FLOW, "05-dashboard", "dark");
});

test("[M] edit keeps a monthly snapshot and delete asks for confirmation", async ({ page }) => {
  const state = richScenario();
  await seed(page, state);
  await setTheme(page, "light");
  await page.getByRole("button", { name: "แก้ไขสินทรัพย์ ทองคำแท่ง 2 บาท" }).click();
  const dialog = page.getByRole("dialog", { name: "แก้ไขสินทรัพย์" });
  await expect(dialog.getByLabel("มูลค่าปัจจุบัน (บาท)")).toHaveValue("85000.50");
  await dialog.getByLabel("มูลค่าปัจจุบัน (บาท)").fill("90000");
  await shot(page, FLOW, "06-edit-modal", "light");
  await dialog.getByRole("button", { name: "บันทึก" }).click();
  await expect(dialog).toBeHidden();
  const gold = (await storedState(page)).assets.find((a: Asset) => a.id === A_GOLD);
  expect(gold.valueSatang).toBe(toSatang("90000"));
  expect(gold.history).toEqual([{ month: "2026-10", valueSatang: toSatang("80000") }, { month: MONTH, valueSatang: toSatang("90000") }]);

  await page.getByRole("button", { name: "ลบสินทรัพย์ รถยนต์ Yaris" }).click();
  const confirm = page.getByRole("dialog", { name: "ลบสินทรัพย์" });
  await expect(confirm).toContainText("ไม่สามารถกู้คืนได้");
  await shot(page, FLOW, "07-delete-confirm", "light");
  await confirm.getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(page.getByText("รถยนต์ Yaris")).toHaveCount(0);
  expect((await storedState(page)).assets.map((a: Asset) => a.id).sort()).toEqual([A_DEPOSIT, A_GOLD]);
  await shot(page, FLOW, "08-after-delete", "light");
});

test("sidebar links to the net worth page", async ({ page }) => {
  await page.context().clock.setFixedTime(E2E_NOW);
  await page.goto("/debts");
  await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("link", { name: "ความมั่งคั่งสุทธิ" }).click();
  await expect(page).toHaveURL(/\/net-worth$/);
  await expect(page.getByRole("heading", { name: "ความมั่งคั่งสุทธิ", level: 1 })).toBeVisible();
  await shot(page, FLOW, "09-sidebar");
});

test("keyboard: closing the asset modal returns focus to the button that opened it", async ({ page }) => {
  await seed(page, richScenario());
  const add = page.getByRole("button", { name: "เพิ่มสินทรัพย์", exact: true });
  await add.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "เพิ่มสินทรัพย์" });
  await expect(dialog.getByLabel("ชื่อสินทรัพย์")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  const edit = page.getByRole("button", { name: "แก้ไขสินทรัพย์ ทองคำแท่ง 2 บาท" });
  await edit.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "แก้ไขสินทรัพย์" }).getByRole("button", { name: "ยกเลิก" }).click();
  await expect(edit).toBeFocused();
  const remove = page.getByRole("button", { name: "ลบสินทรัพย์ รถยนต์ Yaris" });
  await remove.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "ลบสินทรัพย์" }).getByRole("button", { name: "ยกเลิก" }).click();
  await expect(remove).toBeFocused();
});
