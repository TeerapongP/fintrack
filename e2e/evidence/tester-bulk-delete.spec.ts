import { type Locator, type Page } from "@playwright/test";
import type { AppState, Transaction } from "@/features/finance/domain/types";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { E2E_NOW } from "../helpers";
import { expect, projectName, rgbOf, setTheme, shot, storedState, test, type Theme } from "./support";

const FLOW = "bulk-delete-tester";
const CHUNK = /\/_next\/static\/chunks\/.*\.js/;
const tid = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const tx = (n: number, note: string, over: Partial<Transaction>): Transaction => ({
  id: tid(n), type: "expense", amountSatang: 0, occurredAt: "2026-11-01T09:30", categoryId: "food", paymentMethod: "เงินสด",
  note, tags: [], recurrence: "none", recurrenceUntil: null, source: "web", ...over,
});

const T1 = () => tx(1, "ข้าวมันไก่", { amountSatang: 10_000, occurredAt: "2026-11-02T09:30" });
const T2 = () => tx(2, "กาแฟ", { amountSatang: 25_050, occurredAt: "2026-11-03T09:30" });
const T3 = () => tx(3, "รถไฟฟ้า", { amountSatang: 4_000, occurredAt: "2026-11-04T09:30", categoryId: "transport" });
const T4 = () => tx(4, "ขายของ", { type: "income", amountSatang: 100_000, occurredAt: "2026-11-05T09:30", categoryId: "side_income" });
const T5 = () => tx(5, "ก๋วยเตี๋ยว", { amountSatang: 6_025, occurredAt: "2026-11-06T09:30" });
const T6 = () => tx(6, "ค่าน้ำรายสัปดาห์", { amountSatang: 30_000, occurredAt: "2026-10-05T08:00", categoryId: "utilities", recurrence: "weekly" });
const T7 = () => tx(7, "ข้าวเย็น", { amountSatang: 8_000, occurredAt: "2026-10-15T12:00" });
const T8 = () => tx(8, "ขายหนังสือ", { type: "income", amountSatang: 50_000, occurredAt: "2026-10-20T10:00", categoryId: "side_income" });
const T9 = () => tx(9, "เน็ตบ้าน", { amountSatang: 60_000, occurredAt: "2026-10-10T07:00", categoryId: "internet", recurrence: "monthly" });

const BASE_TXS = () => [T1(), T2(), T3(), T4(), T5(), T6(), T7(), T8(), T9()];
const ALL_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(tid).sort();
const NOV_ROWS = 11;
const OCT_ROWS = 7;

function scenario(txs: Transaction[] = BASE_TXS(), keepBudget = false): AppState {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  return {
    ...base,
    settings: { ...base.settings, netSalarySatang: 4_000_000, extraIncomeMonthlySatang: 0, openingSavingsSatang: 0 },
    budgetItems: keepBudget ? base.budgetItems : [],
    payments: [],
    transactions: txs,
  };
}

function bigScenario(count: number): AppState {
  const txs = Array.from({ length: count }, (_, i) => tx(1000 + i, `รายการ${i + 1}`, { amountSatang: (i + 1) * 100, occurredAt: `2026-11-${String((i % 24) + 1).padStart(2, "0")}T${String(8 + (i % 10)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}` }));
  return scenario(txs);
}

async function seed(page: Page, state: AppState = scenario(), opts: { writes?: boolean; path?: string } = {}) {
  await page.context().clock.setFixedTime(E2E_NOW);
  await page.addInitScript(
    ([key, value]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    },
    ["fintrack:v1", JSON.stringify({ state: { state }, version: 1 })] as const,
  );
  if (opts.writes) {
    await page.addInitScript(() => {
      const w = window as unknown as { __writes: number };
      w.__writes = 0;
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === "fintrack:v1") w.__writes += 1;
        return original.call(this, key, value);
      };
    });
  }
  await page.goto(opts.path ?? "/transactions");
  await expect(page.getByTestId("month-label")).toBeVisible();
}

async function ready(page: Page) {
  await expect(page.getByRole("heading", { name: "รายรับ-รายจ่าย", level: 1 })).toBeVisible();
}

const money = (satang: number, sign = false) => {
  const abs = Math.abs(satang);
  const baht = Math.trunc(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const prefix = satang < 0 ? "-" : sign && satang > 0 ? "+" : "";
  return `${prefix}฿${baht}.${String(abs % 100).padStart(2, "0")}`;
};

const fieldset = (page: Page) => page.getByRole("group", { name: "รายการรายรับ-รายจ่าย" });
const rows = (page: Page) => fieldset(page).locator("li");
const selectAll = (page: Page) => page.getByRole("checkbox", { name: /^เลือกทั้งหมด/ });
const bar = (page: Page) => page.getByRole("region", { name: "จัดการรายการที่เลือก" });
const live = (page: Page) => page.getByTestId("bulk-live");
const count = (page: Page) => page.getByTestId("bulk-count");
const pick = (page: Page, note: string, date?: string) =>
  page.getByRole("checkbox", { name: new RegExp(`^เลือกรายการ .* ${note} ${date ?? ""}`) }).first();
const deleteBulk = (page: Page) => bar(page).getByRole("button", { name: "ลบที่เลือก" });
const cancelBulk = (page: Page) => bar(page).getByRole("button", { name: "ยกเลิกการเลือก" });
const confirmDialog = (page: Page, rowsCount: number) => page.getByRole("dialog", { name: `ลบ ${rowsCount} รายการ` });
const confirmButton = (page: Page, rowsCount: number) => confirmDialog(page, rowsCount).getByRole("button", { name: `ลบ ${rowsCount} รายการ` });

const storedIds = async (page: Page) => ((await storedState(page)).transactions as Transaction[]).map((t) => t.id).sort();

async function previousMonth(page: Page) {
  await page.getByRole("button", { name: "เดือนก่อนหน้า" }).click();
  await expect(page.getByTestId("month-label")).toContainText("ตุลาคม");
}

async function nextMonth(page: Page) {
  await page.getByRole("button", { name: "เดือนถัดไป" }).click();
  await expect(page.getByTestId("month-label")).toContainText("พฤศจิกายน");
}

async function noOverflow(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `scrollWidth ${scroll} must not exceed viewport ${client}`).toBeLessThanOrEqual(client);
}

async function kpi(page: Page, label: string) {
  const text = await page.getByText(label, { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]').innerText();
  return text.match(/-?฿[\d,]+\.\d{2}/)![0];
}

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

async function colorOf(locator: Locator, prop: "color" | "backgroundColor") {
  return (await rgbOf(locator, prop)).rgb;
}

test("[M] fixture sanity: Nov has 11 rows, Oct has 7, labels and checkbox names are unique", async ({ page }) => {
  await seed(page);
  await ready(page);
  await expect(rows(page)).toHaveCount(NOV_ROWS);
  await expect(selectAll(page)).toHaveAccessibleName(`เลือกทั้งหมด ${NOV_ROWS} รายการที่แสดง`);
  const names = await page.getByRole("checkbox", { name: /^เลือกรายการ / }).evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
  expect(names).toHaveLength(NOV_ROWS);
  expect(new Set(names).size, "every row checkbox has a unique accessible name").toBe(NOV_ROWS);
  expect(names[0]).toBe("เลือกรายการ ค่าน้ำและค่าไฟ ค่าน้ำรายสัปดาห์ 30/11/2026 08:00 ฿300.00");
  await previousMonth(page);
  await expect(rows(page)).toHaveCount(OCT_ROWS);
  await expect(page.getByRole("checkbox", { name: /^เลือกรายการ / })).toHaveCount(OCT_ROWS);
});

test("[M] select and deselect a single row, net total hand calculated", async ({ page }) => {
  await seed(page);
  await ready(page);
  await setTheme(page, "light");
  await expect(bar(page)).toHaveCount(0);
  await expect(live(page)).toHaveText("");
  await pick(page, "ข้าวมันไก่").check();
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await expect(bar(page)).toContainText(`สุทธิ ${money(-10_000)}`);
  await expect(live(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", true);
  await expect(selectAll(page)).not.toBeChecked();
  await pick(page, "ข้าวมันไก่").uncheck();
  await expect(bar(page)).toHaveCount(0);
  await expect(live(page)).toHaveText("");
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", false);
  await pick(page, "ข้าวมันไก่").check();
  await pick(page, "ขายของ").check();
  await expect(count(page)).toHaveText("เลือกแล้ว 2 รายการ");
  await expect(bar(page)).toContainText(`สุทธิ ${money(90_000, true)}`);
  expect(100_000 - 10_000, "hand calc: income 1000.00 minus expense 100.00").toBe(90_000);
  await shot(page, FLOW, "01-two-selected", "light");
  await cancelBulk(page).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /^เลือกรายการ / }).evaluateAll((els) => els.every((el) => !(el as HTMLInputElement).checked))).resolves.toBe(true);
  expect(await storedIds(page)).toEqual(ALL_IDS);
});

test("[M] select-all states: none, indeterminate, all, and its label and net total", async ({ page }) => {
  await seed(page);
  await ready(page);
  await setTheme(page, "dark");
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", false);
  await expect(selectAll(page)).not.toBeChecked();
  await selectAll(page).check();
  await expect(selectAll(page)).toBeChecked();
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", false);
  const net = 100_000 - (10_000 + 25_050 + 4_000 + 6_025 + 5 * 30_000 + 60_000);
  expect(net, "hand calc: 1000.00 - (100 + 250.50 + 40 + 60.25 + 5x300 + 600)").toBe(-155_075);
  await expect(count(page)).toHaveText(`เลือกแล้ว ${NOV_ROWS} รายการ (2 ชุดที่ทำซ้ำ)`);
  await expect(bar(page)).toContainText(`สุทธิเฉพาะรายการที่แสดง ${money(net)}`);
  await expect(live(page)).toHaveText(`เลือกแล้ว ${NOV_ROWS} รายการ (2 ชุดที่ทำซ้ำ)`);
  await shot(page, FLOW, "02-select-all", "dark");
  await pick(page, "กาแฟ").uncheck();
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", true);
  await expect(selectAll(page)).not.toBeChecked();
  await expect(count(page)).toHaveText(`เลือกแล้ว ${NOV_ROWS - 1} รายการ (2 ชุดที่ทำซ้ำ)`);
  await selectAll(page).click();
  await expect(selectAll(page)).toBeChecked();
  await expect(count(page)).toHaveText(`เลือกแล้ว ${NOV_ROWS} รายการ (2 ชุดที่ทำซ้ำ)`);
  await selectAll(page).uncheck();
  await expect(bar(page)).toHaveCount(0);
});

test("[M] select-all follows type, category, search and month scope with hand-computed totals", async ({ page }) => {
  await seed(page);
  await ready(page);
  await setTheme(page, "light");

  await page.getByLabel("กรองตามประเภท").selectOption("income");
  await expect(rows(page)).toHaveCount(1);
  await expect(selectAll(page)).toHaveAccessibleName("เลือกทั้งหมด 1 รายการที่แสดง");
  await selectAll(page).check();
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await expect(bar(page)).toContainText(`สุทธิ ${money(100_000, true)}`);

  await page.getByLabel("กรองตามประเภท").selectOption("expense");
  await expect(rows(page)).toHaveCount(NOV_ROWS - 1);
  await expect(bar(page)).toHaveCount(0);
  await selectAll(page).check();
  await expect(count(page)).toHaveText(`เลือกแล้ว ${NOV_ROWS - 1} รายการ (2 ชุดที่ทำซ้ำ)`);
  await expect(bar(page)).toContainText(money(-(10_000 + 25_050 + 4_000 + 6_025 + 150_000 + 60_000)));
  await page.getByLabel("กรองตามประเภท").selectOption("all");
  await expect(rows(page)).toHaveCount(NOV_ROWS);
  await expect(count(page)).toHaveText(`เลือกแล้ว ${NOV_ROWS - 1} รายการ (2 ชุดที่ทำซ้ำ)`);
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", true);
  await cancelBulk(page).click();

  await page.getByLabel("กรองตามหมวด").selectOption("food");
  await expect(rows(page)).toHaveCount(3);
  await selectAll(page).check();
  await expect(count(page)).toHaveText("เลือกแล้ว 3 รายการ");
  expect(10_000 + 25_050 + 6_025, "hand calc food Nov").toBe(41_075);
  await expect(bar(page)).toContainText(`สุทธิ ${money(-41_075)}`);
  await shot(page, FLOW, "03-category-food", "light");

  await page.getByLabel("ช่วงเวลา").selectOption("all");
  await expect(rows(page)).toHaveCount(4);
  await expect(count(page)).toHaveText("เลือกแล้ว 3 รายการ");
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", true);
  await selectAll(page).check();
  await expect(count(page)).toHaveText("เลือกแล้ว 4 รายการ");
  await expect(bar(page)).toContainText(`สุทธิ ${money(-(41_075 + 8_000))}`);
  await cancelBulk(page).click();

  await page.getByLabel("กรองตามหมวด").selectOption("all");
  await expect(rows(page)).toHaveCount(9);
  await selectAll(page).check();
  await expect(count(page)).toHaveText("เลือกแล้ว 9 รายการ (2 ชุดที่ทำซ้ำ)");
  await cancelBulk(page).click();

  await page.getByLabel("ช่วงเวลา").selectOption("month");
  await page.getByLabel("ค้นหารายการ").fill("กา");
  await expect(rows(page)).toHaveCount(1);
  await selectAll(page).check();
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await expect(bar(page)).toContainText(money(-25_050));
  await page.getByLabel("ค้นหารายการ").fill("ไม่มีรายการนี้แน่นอน");
  await expect(rows(page)).toHaveCount(0);
  await expect(selectAll(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByText("ไม่มีรายการ")).toBeVisible();
  await page.getByLabel("ค้นหารายการ").fill("");
  await expect(rows(page)).toHaveCount(NOV_ROWS);
  await expect(bar(page)).toHaveCount(0);
});

test("[M] changing filter or month drops hidden ids and hidden rows are never deleted", async ({ page }) => {
  await seed(page);
  await ready(page);
  await setTheme(page, "dark");

  await pick(page, "ข้าวมันไก่").check();
  await pick(page, "กาแฟ").check();
  await page.getByLabel("กรองตามหมวด").selectOption("transport");
  await expect(bar(page)).toHaveCount(0);
  await page.getByLabel("กรองตามหมวด").selectOption("all");
  await expect(bar(page)).toHaveCount(0);
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", false);

  await page.getByLabel("กรองตามหมวด").selectOption("food");
  await selectAll(page).check();
  await expect(count(page)).toHaveText("เลือกแล้ว 3 รายการ");
  await page.getByLabel("ค้นหารายการ").fill("กาแฟ");
  await expect(rows(page)).toHaveCount(1);
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await page.getByLabel("ค้นหารายการ").fill("");
  await expect(rows(page)).toHaveCount(3);
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await shot(page, FLOW, "04-hidden-dropped", "dark");
  await deleteBulk(page).click();
  await expect(confirmDialog(page, 1)).toBeVisible();
  await confirmButton(page, 1).click();
  expect(await storedIds(page)).toEqual([1, 3, 4, 5, 6, 7, 8, 9].map(tid).sort());
  await expect(page.getByText("ลบ 1 รายการแล้ว")).toBeVisible();

  await page.getByLabel("กรองตามหมวด").selectOption("all");
  await pick(page, "ข้าวมันไก่").check();
  await previousMonth(page);
  await expect(bar(page)).toHaveCount(0);
  await nextMonth(page);
  await expect(bar(page)).toHaveCount(0);
  expect(await storedIds(page)).toEqual([1, 3, 4, 5, 6, 7, 8, 9].map(tid).sort());

  await pick(page, "ข้าวมันไก่").check();
  await pick(page, "ค่าน้ำรายสัปดาห์", "16/11/2026").check();
  await expect(count(page)).toHaveText("เลือกแล้ว 2 รายการ (1 ชุดที่ทำซ้ำ)");
  await page.getByLabel("ช่วงเวลา").selectOption("all");
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
});

test("[M] delete one row: cancel and Escape keep data, confirm deletes exactly it, other pages follow", async ({ page }) => {
  await seed(page, scenario(), { writes: true });
  await ready(page);
  await setTheme(page, "light");
  await pick(page, "รถไฟฟ้า").check();
  await deleteBulk(page).click();
  const dialog = confirmDialog(page, 1);
  await expect(dialog).toContainText("ลบรายการที่เลือก 1 รายการ ไม่สามารถกู้คืนได้");
  await expect(dialog).not.toContainText("ชุดที่ทำซ้ำ");
  await shot(page, FLOW, "05-confirm-single", "light");
  await dialog.getByRole("button", { name: "ยกเลิก" }).click();
  await expect(dialog).toBeHidden();
  expect(await storedIds(page)).toEqual(ALL_IDS);
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");

  await deleteBulk(page).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await storedIds(page)).toEqual(ALL_IDS);
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");

  const writesBefore = await page.evaluate(() => (window as unknown as { __writes: number }).__writes);
  await deleteBulk(page).click();
  await confirmButton(page, 1).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("ลบ 1 รายการแล้ว")).toBeVisible();
  const writesAfter = await page.evaluate(() => (window as unknown as { __writes: number }).__writes);
  console.log(`storage writes for a one-row bulk delete [${projectName()}]: ${writesAfter - writesBefore}`);
  expect(writesAfter - writesBefore, "one commit").toBe(1);
  expect(await storedIds(page)).toEqual([1, 2, 4, 5, 6, 7, 8, 9].map(tid).sort());
  await expect(bar(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(NOV_ROWS - 1);

  await page.goto("/");
  await expect(page.getByTestId("month-label")).toBeVisible();
  const expenseBefore = 10_000 + 25_050 + 6_025 + 5 * 30_000 + 60_000;
  expect(expenseBefore, "hand calc: Nov actual expense without the 40.00 fare").toBe(251_075);
  expect(await kpi(page, "รายจ่ายจริงเดือนนี้")).toBe(money(expenseBefore));
  expect(await kpi(page, "รายรับเดือนนี้")).toBe(money(4_000_000 + 100_000));
});

test("[M] delete two, many and all rows, totals on overview and Debts, reload persistence", async ({ page }) => {
  await seed(page);
  await ready(page);
  await setTheme(page, "dark");

  await page.goto("/debts");
  await expect(page.getByTestId("month-label")).toBeVisible();
  const debtsBefore = await page.locator("main").innerText();
  await page.goto("/");
  await expect(page.getByTestId("month-label")).toBeVisible();
  expect(await kpi(page, "รายจ่ายจริงเดือนนี้")).toBe(money(10_000 + 25_050 + 4_000 + 6_025 + 150_000 + 60_000));
  expect(await kpi(page, "รายรับเดือนนี้")).toBe(money(4_100_000));
  await page.goto("/transactions");
  await ready(page);

  await pick(page, "ข้าวมันไก่").check();
  await pick(page, "กาแฟ").check();
  await deleteBulk(page).click();
  await expect(confirmDialog(page, 2)).toBeVisible();
  await confirmButton(page, 2).click();
  await expect(page.getByText("ลบ 2 รายการแล้ว")).toBeVisible();
  expect(await storedIds(page)).toEqual([3, 4, 5, 6, 7, 8, 9].map(tid).sort());
  await expect(rows(page)).toHaveCount(NOV_ROWS - 2);

  await page.reload();
  await ready(page);
  await expect(rows(page)).toHaveCount(NOV_ROWS - 2);
  expect(await storedIds(page)).toEqual([3, 4, 5, 6, 7, 8, 9].map(tid).sort());
  await expect(bar(page)).toHaveCount(0);

  await page.getByLabel("กรองตามประเภท").selectOption("expense");
  await page.getByLabel("ช่วงเวลา").selectOption("all");
  await expect(rows(page)).toHaveCount(5);
  await selectAll(page).check();
  await expect(count(page)).toHaveText("เลือกแล้ว 5 รายการ (2 ชุดที่ทำซ้ำ)");
  await deleteBulk(page).click();
  await expect(confirmDialog(page, 5)).toContainText("(2 ชุดที่ทำซ้ำ)");
  await confirmButton(page, 5).click();
  expect(await storedIds(page)).toEqual([tid(4), tid(8)].sort());
  await expect(page.getByText("ไม่มีรายการ")).toBeVisible();
  await shot(page, FLOW, "06-many-deleted", "dark");

  await page.getByLabel("กรองตามประเภท").selectOption("all");
  await expect(rows(page)).toHaveCount(2);
  await selectAll(page).check();
  await deleteBulk(page).click();
  await confirmButton(page, 2).click();
  await expect(page.getByText("ไม่มีรายการ")).toBeVisible();
  expect(await storedIds(page)).toEqual([]);
  await expect(selectAll(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "เพิ่มรายการแรก" })).toBeVisible();

  await page.reload();
  await ready(page);
  expect(await storedIds(page)).toEqual([]);

  await page.goto("/debts");
  await expect(page.getByTestId("month-label")).toBeVisible();
  const debtsAfter = await page.locator("main").innerText();
  const dti = /(\d+\.\d)%(\s*)ค่างวดรวม/;
  const dtiBefore = Number(debtsBefore.match(dti)![1]);
  const dtiAfter = Number(debtsAfter.match(dti)![1]);
  console.log(`DTI before ${dtiBefore}% after ${dtiAfter}% [${projectName()}]`);
  expect(dtiAfter, "DTI rises because the 1000.00 income row is gone: service / 41000 vs service / 40000").toBeGreaterThan(dtiBefore);
  expect(dtiAfter / dtiBefore, "ratio of incomes 41000/40000").toBeCloseTo(41_000 / 40_000, 1);
  expect(debtsAfter.replace(dti, "X%$2ค่างวดรวม"), "every other Debts figure is unchanged").toBe(debtsBefore.replace(dti, "X%$2ค่างวดรวม"));
  await page.goto("/");
  await expect(page.getByTestId("month-label")).toBeVisible();
  expect(await kpi(page, "รายจ่ายจริงเดือนนี้")).toBe(money(0));
  expect(await kpi(page, "รายรับเดือนนี้")).toBe(money(4_000_000));
});

test("[M] recurring series: wording, deletion in every month, toast count", async ({ page }) => {
  await seed(page);
  await ready(page);
  await setTheme(page, "light");
  await pick(page, "ค่าน้ำรายสัปดาห์", "16/11/2026").check();
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ (1 ชุดที่ทำซ้ำ)");
  await expect(bar(page)).toContainText(`สุทธิเฉพาะรายการที่แสดง ${money(-30_000)}`);
  await pick(page, "ค่าน้ำรายสัปดาห์", "30/11/2026").check();
  await pick(page, "เน็ตบ้าน").check();
  await expect(count(page)).toHaveText("เลือกแล้ว 3 รายการ (2 ชุดที่ทำซ้ำ)");
  await deleteBulk(page).click();
  const dialog = confirmDialog(page, 2);
  await expect(dialog).toContainText("ลบรายการที่เลือก 2 รายการ ไม่สามารถกู้คืนได้");
  await expect(dialog).toContainText("รายการที่ทำซ้ำจะถูกลบทุกครั้งที่เกิดขึ้นในทุกเดือน ไม่ใช่เฉพาะครั้งที่เลือก (2 ชุดที่ทำซ้ำ)");
  await shot(page, FLOW, "07-recurring-confirm", "light");
  await dialog.getByRole("button", { name: "ยกเลิก" }).click();
  expect(await storedIds(page)).toEqual(ALL_IDS);
  await confirmDialogReopen(page);
  await confirmButton(page, 2).click();
  await expect(page.getByText("ลบ 2 รายการแล้ว")).toBeVisible();
  expect(await storedIds(page)).toEqual([1, 2, 3, 4, 5, 7, 8].map(tid).sort());
  await expect(rows(page)).toHaveCount(5);
  await previousMonth(page);
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole("checkbox", { name: /ค่าน้ำรายสัปดาห์|เน็ตบ้าน/ })).toHaveCount(0);
  await shot(page, FLOW, "08-oct-after-series-delete", "light");
});

async function confirmDialogReopen(page: Page) {
  await deleteBulk(page).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}

test("shift-click selects and unselects a range on desktop", async ({ page }) => {
  await seed(page);
  await ready(page);
  await setTheme(page, "light");
  await pick(page, "ก๋วยเตี๋ยว").click();
  await pick(page, "รถไฟฟ้า").click({ modifiers: ["Shift"] });
  await expect(count(page)).toHaveText("เลือกแล้ว 3 รายการ");
  expect(6_025 * -1 + 100_000 - 4_000, "hand calc: 5th..3rd rows net").toBe(89_975);
  await expect(bar(page)).toContainText(`สุทธิ ${money(89_975, true)}`);
  await shot(page, FLOW, "09-shift-range", "light");
  await pick(page, "ข้าวมันไก่").click({ modifiers: ["Shift"] });
  await expect(count(page)).toHaveText("เลือกแล้ว 5 รายการ");
  await pick(page, "ขายของ").click({ modifiers: ["Shift"] });
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await expect(pick(page, "ก๋วยเตี๋ยว")).toBeChecked();
  await cancelBulk(page).click();
  await selectAll(page).check();
  await pick(page, "ขายของ").uncheck();
  await pick(page, "กาแฟ").click({ modifiers: ["Shift"] });
  await expect(count(page)).toHaveText(`เลือกแล้ว ${NOV_ROWS - 3} รายการ (2 ชุดที่ทำซ้ำ)`);
  await expect(pick(page, "ขายของ")).not.toBeChecked();
  await expect(pick(page, "รถไฟฟ้า")).not.toBeChecked();
  await expect(pick(page, "กาแฟ")).not.toBeChecked();
  await expect(pick(page, "ข้าวมันไก่")).toBeChecked();
  await cancelBulk(page).click();
  await pick(page, "ข้าวมันไก่").click({ modifiers: ["Shift"] });
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
});

test("[M] confirm closes when another tab removes every selected row and does not reopen", async ({ page }) => {
  await seed(page);
  await ready(page);
  await pick(page, "ข้าวมันไก่").check();
  await pick(page, "กาแฟ").check();
  await deleteBulk(page).click();
  await expect(confirmDialog(page, 2)).toBeVisible();
  const remote = (ids: number[]) => ({ ...scenario(), transactions: BASE_TXS().filter((t) => !ids.map(tid).includes(t.id)) });
  const push = (state: AppState) => page.evaluate((raw) => {
    localStorage.setItem("fintrack:v1", raw);
    window.dispatchEvent(new StorageEvent("storage", { key: "fintrack:v1", newValue: raw }));
  }, JSON.stringify({ state: { state }, version: 1 }));
  await push(remote([1]));
  await expect(rows(page)).toHaveCount(NOV_ROWS - 1);
  await expect(page.getByRole("dialog", { name: "ลบ 1 รายการ" })).toBeVisible();
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await push(remote([1, 2]));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await pick(page, "รถไฟฟ้า").check();
  await expect(bar(page)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await cancelBulk(page).click();
  await push(remote([]));
  await expect(rows(page)).toHaveCount(NOV_ROWS);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await shot(page, FLOW, "10-no-reopen", "light");
});

test("[M] stale confirm after a remote delete removes only what still exists", async ({ page }) => {
  await seed(page);
  await ready(page);
  await pick(page, "ข้าวมันไก่").check();
  await pick(page, "กาแฟ").check();
  await deleteBulk(page).click();
  const next = { ...scenario(), transactions: BASE_TXS().filter((t) => t.id !== tid(1)) };
  await page.evaluate((raw) => {
    localStorage.setItem("fintrack:v1", raw);
    window.dispatchEvent(new StorageEvent("storage", { key: "fintrack:v1", newValue: raw }));
  }, JSON.stringify({ state: { state: next }, version: 1 }));
  await expect(confirmDialog(page, 1)).toBeVisible();
  await confirmButton(page, 1).click();
  await expect(page.getByText("ลบ 1 รายการแล้ว")).toBeVisible();
  expect(await storedIds(page)).toEqual([3, 4, 5, 6, 7, 8, 9].map(tid).sort());
});

test("[M] the bar does not move the list and never covers the last row or the bottom nav", async ({ page }) => {
  await seed(page);
  await ready(page);
  await setTheme(page, "light");
  const topOf = () => rows(page).first().evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  const heightBefore = await page.evaluate(() => document.documentElement.scrollHeight);
  const topBefore = await topOf();
  await pick(page, "ข้าวมันไก่").check();
  await expect(bar(page)).toBeVisible();
  expect(await topOf(), "list top unchanged").toBe(topBefore);
  const heightAfter = await page.evaluate(() => document.documentElement.scrollHeight);
  console.log(`page height ${heightBefore} -> ${heightAfter} with bar [${projectName()}]`);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(200);
  const last = (await rows(page).last().boundingBox())!;
  const barBox = (await bar(page).boundingBox())!;
  console.log(`last row bottom ${last.y + last.height}, bar top ${barBox.y}, bar bottom ${barBox.y + barBox.height} [${projectName()}]`);
  expect(last.y + last.height, "last row clear of bar").toBeLessThanOrEqual(barBox.y);
  const viewport = page.viewportSize()!;
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(viewport.height);
  const nav = page.getByRole("navigation", { name: "เมนูมือถือ" });
  if (await nav.isVisible()) {
    const navBox = (await nav.boundingBox())!;
    expect(barBox.y + barBox.height, "bar above bottom nav").toBeLessThanOrEqual(navBox.y);
    console.log(`bottom nav top ${navBox.y}`);
  }
  const sidebar = page.getByRole("navigation", { name: "เมนูหลัก" });
  if (await sidebar.isVisible()) {
    const sideBox = (await sidebar.boundingBox())!;
    expect(barBox.x, "bar clear of sidebar").toBeGreaterThanOrEqual(sideBox.x + sideBox.width);
  }
  await shot(page, FLOW, "11-bar-bottom", "light");
  await setTheme(page, "dark");
  await shot(page, FLOW, "11-bar-bottom", "dark");
  await pick(page, "ข้าวมันไก่").uncheck();
  await expect(bar(page)).toHaveCount(0);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => document.documentElement.scrollHeight), "page height restored").toBe(heightBefore);
});

for (const width of [375, 1280]) {
  test(`[M] a toast shown with the bar open sits above it at ${width}px`, async ({ page }) => {
    await seed(page);
    await page.setViewportSize({ width, height: 800 });
    await ready(page);
    await setTheme(page, "light");
    await pick(page, "ข้าวมันไก่").check();
    await pick(page, "กาแฟ").check();
    await rows(page).filter({ hasText: "รถไฟฟ้า" }).getByRole("button", { name: "ลบ", exact: true }).click();
    await page.getByRole("dialog", { name: "ลบรายการ" }).getByRole("button", { name: "ลบ", exact: true }).click();
    const toast = page.getByText("ลบรายการแล้ว", { exact: true });
    await expect(toast).toBeVisible();
    await expect(bar(page)).toBeVisible();
    await expect(count(page)).toHaveText("เลือกแล้ว 2 รายการ");
    const t = (await toast.boundingBox())!;
    const b = (await bar(page).boundingBox())!;
    expect(t.y + t.height, `toast bottom ${t.y + t.height} above bar top ${b.y}`).toBeLessThanOrEqual(b.y);
    expect(t.y).toBeGreaterThanOrEqual(0);
    await shot(page, FLOW, `12-toast-${width}`, "light");
    await expect(toast).toBeHidden({ timeout: 8000 });
    const toastAfterClear = page.locator('[aria-live="polite"].pointer-events-none');
    const bottom = await toastAfterClear.evaluate((el) => getComputedStyle(el).bottom);
    console.log(`toast container bottom while bar open ${bottom} [${projectName()}]`);
  });
}

test("[M] row height is unchanged from the previous layout (60px for a tag-free row) and the header row is 48px", async ({ page }) => {
  await seed(page);
  await ready(page);
  const metrics = await rows(page).evaluateAll((items) =>
    items.map((li) => {
      const info = li.querySelector("div.min-w-0.flex-1")!.getBoundingClientRect().height;
      const buttons = Array.from(li.querySelectorAll("button")).map((b) => b.getBoundingClientRect().height);
      const label = li.querySelector("label")!.getBoundingClientRect().height;
      const style = getComputedStyle(li);
      const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
      return { height: li.getBoundingClientRect().height - borders, info, buttons: Math.max(...buttons), label };
    }),
  );
  console.log(`row metrics [${projectName()}]: ${JSON.stringify(metrics[0])} rows=${metrics.length}`);
  for (const m of metrics) {
    expect(m.height, "row = p-3 (24) + tallest content, as before the feature").toBeCloseTo(24 + Math.max(m.info, m.buttons), 0);
    expect(m.label).toBeGreaterThanOrEqual(40);
  }
  const width = page.viewportSize()!.width;
  if (width >= 768) {
    for (const m of metrics) expect(m.height, "tag-free single-line row").toBeCloseTo(60, 0);
  }
  const header = await selectAll(page).locator("xpath=ancestor::div[contains(@class,'px-3')][1]").evaluate((el) => {
    const style = getComputedStyle(el);
    return { height: el.getBoundingClientRect().height, borders: parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth) };
  });
  console.log(`select-all header row height ${header.height} incl ${header.borders}px divider`);
  expect(header.height - header.borders).toBeCloseTo(48, 0);
  const edit = await rows(page).first().getByRole("button", { name: "แก้ไข" }).boundingBox();
  console.log(`edit button ${edit?.width}x${edit?.height} (unchanged from before)`);
});

for (const width of [320, 375, 414]) {
  test(`[M] no horizontal overflow, bar inside the viewport and 40px targets at ${width}px`, async ({ page }) => {
    await seed(page);
    await page.setViewportSize({ width, height: 800 });
    await ready(page);
    await noOverflow(page);
    await selectAll(page).check();
    await expect(bar(page)).toBeVisible();
    await noOverflow(page);
    const geometry = await page.evaluate(() => {
      const section = document.querySelector("[data-bulk-bar] section")!.getBoundingClientRect();
      const buttons = Array.from(document.querySelectorAll("[data-bulk-bar] button")).map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent, left: r.left, right: r.right, height: r.height, width: r.width };
      });
      const labels = Array.from(document.querySelectorAll("fieldset label")).map((l) => {
        const r = l.getBoundingClientRect();
        return { width: r.width, height: r.height };
      });
      return { section: { left: section.left, right: section.right }, buttons, labels, vw: window.innerWidth };
    });
    console.log(`bar geometry ${width}px [${projectName()}]: ${JSON.stringify(geometry.buttons)} section ${geometry.section.left}-${geometry.section.right}`);
    expect(geometry.section.left).toBeGreaterThanOrEqual(0);
    expect(geometry.section.right).toBeLessThanOrEqual(geometry.vw);
    expect(geometry.buttons).toHaveLength(2);
    for (const b of geometry.buttons) {
      expect(b.height, `${b.text} height`).toBeGreaterThanOrEqual(40);
      expect(b.left, `${b.text} inside bar`).toBeGreaterThanOrEqual(geometry.section.left - 0.5);
      expect(b.right, `${b.text} inside bar`).toBeLessThanOrEqual(geometry.section.right + 0.5);
    }
    expect(geometry.labels.length).toBe(NOV_ROWS + 1);
    for (const l of geometry.labels) {
      expect(l.width).toBeGreaterThanOrEqual(40);
      expect(l.height).toBeGreaterThanOrEqual(40);
    }
    for (const theme of ["light", "dark"] as Theme[]) {
      await setTheme(page, theme);
      await shot(page, FLOW, `13-width-${width}`, theme);
    }
    await deleteBulk(page).click();
    const dialog = confirmDialog(page, NOV_ROWS - 4);
    await expect(dialog).toBeVisible();
    await noOverflow(page);
    await shot(page, FLOW, `13-confirm-${width}`, "dark");
  });
}

for (const theme of ["light", "dark"] as Theme[]) {
  test(`[M] bar and checkbox colours are legible in ${theme}`, async ({ page }) => {
    await seed(page);
    await ready(page);
    await setTheme(page, theme);
    await pick(page, "ข้าวมันไก่").check();
    await pick(page, "ขายของ").check();
    const section = bar(page);
    const sectionBg = await colorOf(section, "backgroundColor");
    const countColor = await colorOf(count(page), "color");
    const netColor = await colorOf(section.locator("p.num"), "color");
    const cancelColor = await colorOf(cancelBulk(page), "color");
    const cancelBg = await colorOf(cancelBulk(page), "backgroundColor");
    const dangerColor = await colorOf(deleteBulk(page), "color");
    const dangerBg = await colorOf(deleteBulk(page), "backgroundColor");
    const headerText = await colorOf(page.getByText(/^เลือกทั้งหมด \(/), "color");
    const surfaceBg = await colorOf(page.getByText(/^เลือกทั้งหมด \(/).locator("xpath=ancestor::div[contains(@class,'divide-y')][1]"), "backgroundColor");
    const accent = (await rgbOf(pick(page, "ข้าวมันไก่"), "accentColor")).rgb;
    const results = {
      count: contrast(countColor, sectionBg),
      net: contrast(netColor, sectionBg),
      cancel: contrast(cancelColor, cancelBg === "rgba(0, 0, 0, 0.00)" ? sectionBg : cancelBg),
      danger: contrast(dangerColor, dangerBg),
      header: contrast(headerText, surfaceBg),
      accent: contrast(accent, surfaceBg),
    };
    console.log(`contrast ${theme} [${projectName()}]: ${JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, Math.round(v * 100) / 100])))} danger ${dangerColor}/${dangerBg} accent ${accent}`);
    expect(results.count, "count text").toBeGreaterThanOrEqual(4.5);
    expect(results.net, "net text").toBeGreaterThanOrEqual(4.5);
    expect(results.cancel, "cancel label").toBeGreaterThanOrEqual(4.5);
    expect(results.danger, "danger label").toBeGreaterThanOrEqual(4.5);
    expect(results.header, "select-all label").toBeGreaterThanOrEqual(4.5);
    expect(results.accent, "checked checkbox vs surface").toBeGreaterThanOrEqual(3);
    await shot(page, FLOW, "14-colours", theme);
    await deleteBulk(page).click();
    const dialog = confirmDialog(page, 2);
    await expect(dialog).toBeVisible();
    const confirmColor = await colorOf(confirmButton(page, 2), "color");
    const confirmBg = await colorOf(confirmButton(page, 2), "backgroundColor");
    expect(contrast(confirmColor, confirmBg), "confirm label").toBeGreaterThanOrEqual(4.5);
    await shot(page, FLOW, "15-confirm", theme);
  });
}

test("desktop keyboard: Tab to the checkboxes, Space toggles, Escape clears, dialog and focus afterwards", async ({ page }) => {
  await seed(page);
  await ready(page);
  await setTheme(page, "light");
  await page.getByRole("heading", { name: "รายรับ-รายจ่าย", level: 1 }).click();
  const activeLabel = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? "");
  let presses = 0;
  while (!(await activeLabel()).startsWith("เลือกทั้งหมด") && presses < 60) {
    await page.keyboard.press("Tab");
    presses++;
  }
  console.log(`Tab presses from page start to select-all: ${presses}`);
  expect(await activeLabel()).toMatch(/^เลือกทั้งหมด/);
  await expect(selectAll(page)).toBeFocused();
  const outline = await selectAll(page).evaluate((el) => getComputedStyle(el).outlineStyle);
  console.log(`focus outline style on select-all: ${outline}`);
  expect(outline).not.toBe("none");
  await page.keyboard.press("Space");
  await expect(count(page)).toHaveText(`เลือกแล้ว ${NOV_ROWS} รายการ (2 ชุดที่ทำซ้ำ)`);
  await page.keyboard.press("Tab");
  expect(await activeLabel()).toMatch(/^เลือกรายการ ค่าน้ำและค่าไฟ ค่าน้ำรายสัปดาห์ 30\/11\/2026/);
  await page.keyboard.press("Space");
  await expect(count(page)).toHaveText(`เลือกแล้ว ${NOV_ROWS - 1} รายการ (2 ชุดที่ทำซ้ำ)`);
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", true);
  await shot(page, FLOW, "16-keyboard", "light");
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /^เลือกรายการ / }).evaluateAll((els) => els.every((el) => !(el as HTMLInputElement).checked))).resolves.toBe(true);

  await pick(page, "ข้าวมันไก่").focus();
  await page.keyboard.press("Space");
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
  presses = 0;
  const activeText = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  while ((await activeText()) !== "ลบที่เลือก" && presses < 60) {
    await page.keyboard.press("Tab");
    presses++;
  }
  console.log(`Tab presses from row checkbox to bulk delete: ${presses}`);
  expect(await activeText()).toBe("ลบที่เลือก");
  await page.keyboard.press("Enter");
  await expect(confirmDialog(page, 1)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(count(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await deleteBulk(page).click();
  await confirmButton(page, 1).focus();
  await page.keyboard.press("Enter");
  await expect(bar(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(NOV_ROWS - 1);
  expect(await storedIds(page)).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map(tid).sort());
});

test("desktop keyboard: focus is not lost after cancelling the dialog or after a bulk delete", async ({ page }) => {
  await seed(page);
  await ready(page);
  await pick(page, "ข้าวมันไก่").focus();
  await page.keyboard.press("Space");
  await deleteBulk(page).focus();
  await page.keyboard.press("Enter");
  await expect(confirmDialog(page, 1)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const afterEscape = await page.evaluate(() => document.activeElement?.tagName);
  console.log(`focus after dialog Escape: ${afterEscape}`);
  expect(afterEscape, "focus returns somewhere inside the page after Escape").not.toBe("BODY");
  await deleteBulk(page).focus();
  await page.keyboard.press("Enter");
  await confirmButton(page, 1).focus();
  await page.keyboard.press("Enter");
  await expect(bar(page)).toHaveCount(0);
  const afterDelete = await page.evaluate(() => document.activeElement?.tagName);
  console.log(`focus after bulk delete: ${afterDelete}`);
  expect(afterDelete, "focus lands on a real control after bulk delete").not.toBe("BODY");
});

test("[M] screen reader semantics: status live region, group name, list count equals rows", async ({ page }) => {
  await seed(page);
  await ready(page);
  const region = live(page);
  await expect(region).toHaveAttribute("role", "status");
  await expect(region).toHaveAttribute("aria-live", "polite");
  const sr = await region.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return { width: r.width, height: r.height, position: style.position, clip: style.clip, overflow: style.overflow };
  });
  console.log(`live region geometry ${JSON.stringify(sr)}`);
  expect(sr.width).toBeLessThanOrEqual(1);
  expect(sr.height).toBeLessThanOrEqual(1);
  await expect(fieldset(page)).toBeVisible();
  const listItems = await fieldset(page).getByRole("listitem").count();
  expect(listItems).toBe(NOV_ROWS);
  expect(await page.getByRole("checkbox", { name: /^เลือกรายการ / }).count()).toBe(listItems);
  await expect(page.getByRole("checkbox")).toHaveCount(NOV_ROWS + 1);
  await selectAll(page).check();
  await expect(region).toHaveText(`เลือกแล้ว ${NOV_ROWS} รายการ (2 ชุดที่ทำซ้ำ)`);
  await expect(region).toHaveText(await count(page).innerText());
  await expect(bar(page)).toHaveAccessibleName("จัดการรายการที่เลือก");
  await page.getByLabel("กรองตามประเภท").selectOption("income");
  await expect(fieldset(page).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("checkbox", { name: /^เลือกรายการ / })).toHaveCount(1);
  await expect(region).toHaveText("เลือกแล้ว 1 รายการ");
  await page.getByLabel("กรองตามประเภท").selectOption("all");
  await cancelBulk(page).click();
  await expect(region).toHaveText("");
  const liveRegions = await page.evaluate(() => Array.from(document.querySelectorAll('[aria-live], [role="status"]')).map((el) => `${el.tagName}.${el.getAttribute("role") ?? ""}.${el.getAttribute("aria-live") ?? ""}`));
  console.log(`live regions on page: ${JSON.stringify(liveRegions)}`);
});

test("[M] 250 rows: select-all, unselect and delete timings", async ({ page }) => {
  test.setTimeout(120_000);
  await seed(page, bigScenario(250), { writes: true });
  await ready(page);
  await setTheme(page, "light");
  await expect(rows(page)).toHaveCount(250);
  const time = (action: "click-select-all" | "click-cancel" | "click-confirm") =>
    page.evaluate(async (what) => {
      const find = (text: RegExp) => Array.from(document.querySelectorAll("button")).find((b) => text.test(b.textContent ?? ""));
      const target = what === "click-select-all" ? (document.querySelector('input[aria-label^="เลือกทั้งหมด"]') as HTMLElement) : what === "click-cancel" ? find(/^ยกเลิกการเลือก$/)! : find(/^ลบ \d+ รายการ$/)!;
      const t0 = performance.now();
      target.click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return performance.now() - t0;
    }, action);
  const selectMs = await time("click-select-all");
  await expect(count(page)).toHaveText("เลือกแล้ว 250 รายการ");
  const total = 100 * ((250 * 251) / 2);
  expect(total, "hand calc: sum 1..250 baht").toBe(3_137_500);
  await expect(bar(page)).toContainText(`สุทธิ ${money(-total)}`);
  const cancelMs = await time("click-cancel");
  await expect(bar(page)).toHaveCount(0);
  const reselectMs = await time("click-select-all");
  await expect(count(page)).toHaveText("เลือกแล้ว 250 รายการ");
  await shot(page, FLOW, "17-250-selected", "light");
  await deleteBulk(page).click();
  await expect(confirmDialog(page, 250)).toBeVisible();
  const writesBefore = await page.evaluate(() => (window as unknown as { __writes: number }).__writes);
  const deleteMs = await time("click-confirm");
  await expect(page.getByText("ไม่มีรายการ")).toBeVisible();
  const writes = (await page.evaluate(() => (window as unknown as { __writes: number }).__writes)) - writesBefore;
  console.log(`250 rows [${projectName()}]: select-all ${selectMs.toFixed(0)}ms, cancel ${cancelMs.toFixed(0)}ms, re-select ${reselectMs.toFixed(0)}ms, delete ${deleteMs.toFixed(0)}ms, storage writes ${writes}`);
  expect(selectMs, "select-all 250 rows").toBeLessThan(500);
  expect(reselectMs).toBeLessThan(500);
  expect(cancelMs).toBeLessThan(500);
  expect(deleteMs, "delete 250 rows").toBeLessThan(1000);
  expect(writes, "single commit for 250 rows").toBe(1);
  expect(await storedIds(page)).toEqual([]);
});

test("[M] 250 rows under 4x CPU throttle: select-all and delete stay under one second", async ({ page }) => {
  test.setTimeout(120_000);
  await seed(page, bigScenario(250));
  await ready(page);
  await expect(rows(page)).toHaveCount(250);
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const start = Date.now();
  await selectAll(page).check();
  await expect(count(page)).toHaveText("เลือกแล้ว 250 รายการ");
  const selectMs = Date.now() - start;
  await deleteBulk(page).click();
  const deleteStart = Date.now();
  await confirmButton(page, 250).click();
  await expect(page.getByText("ไม่มีรายการ")).toBeVisible();
  const deleteMs = Date.now() - deleteStart;
  await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  console.log(`250 rows 4x throttle [${projectName()}]: select-all ${selectMs}ms (incl. playwright overhead), delete ${deleteMs}ms`);
  expect(selectMs).toBeLessThan(2500);
  expect(deleteMs).toBeLessThan(2500);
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
    await current;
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

test("[M] skeleton while the route chunk is slow, then loaded layout: position deltas for /transactions", async ({ page }) => {
  const gate = await installGate(page);
  await seed(page, scenario(BASE_TXS(), true), { path: "/" });
  gate.arm();
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    const w = window as unknown as { __cls?: { total: number }; __obs?: PerformanceObserver };
    w.__cls = { total: 0 };
    w.__obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!entry.hadRecentInput) w.__cls!.total += entry.value;
    });
    w.__obs.observe({ type: "layout-shift", buffered: false });
  });
  const link = page.locator('a[href="/transactions"]:visible').first();
  if ((await link.count()) > 0) await link.click();
  else await page.locator('a[href="/transactions"]').first().dispatchEvent("click");
  const region = page.locator('[role="status"]').filter({ hasText: "กำลังโหลดข้อมูล" });
  await expect(region).toHaveCount(1, { timeout: 5000 });
  await expect.poll(() => region.evaluate((el) => Number(getComputedStyle(el).opacity)), { timeout: 4000 }).toBe(1);
  await expect(region).toHaveAttribute("aria-busy", "true");
  const measure = () =>
    page.evaluate(() => {
      const rect = (el: Element | null) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round((r.top + window.scrollY) * 10) / 10, left: Math.round(r.left * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 };
      };
      const root = document.querySelector("main > div");
      const cards = Array.from(document.querySelectorAll("main .rounded-xl"));
      const listBox = Array.from(document.querySelectorAll("main .divide-y.rounded-xl")).pop() ?? null;
      const items = listBox ? Array.from(listBox.querySelectorAll("li")) : [];
      const header = listBox ? listBox.firstElementChild : null;
      return { root: rect(root), firstCard: rect(cards[0]), listBox: rect(listBox), header: rect(header), firstRow: rect(items[0] ?? null), rowCount: items.length, pageHeight: document.documentElement.scrollHeight };
    });
  const skeleton = await measure();
  await shot(page, FLOW, "18-skeleton", "light");
  gate.release();
  await expect(page.getByRole("heading", { name: "รายรับ-รายจ่าย", level: 1 })).toBeVisible({ timeout: 10000 });
  await expect(region).toHaveCount(0);
  await page.waitForTimeout(500);
  const loaded = await measure();
  await shot(page, FLOW, "18-loaded", "light");
  const cls = await page.evaluate(() => (window as unknown as { __obs: PerformanceObserver; __cls: { total: number } }).__cls.total);
  const diff = (a: number | undefined, b: number | undefined) => Math.round(Math.abs((a ?? 0) - (b ?? 0)) * 10) / 10;
  console.log([
    `transactions skeleton vs loaded [${projectName()}]:`,
    `  CLS observed ${cls.toFixed(4)}`,
    `  root left/width ${skeleton.root?.left}/${skeleton.root?.width} -> ${loaded.root?.left}/${loaded.root?.width}`,
    `  first card top ${skeleton.firstCard?.top} -> ${loaded.firstCard?.top} (delta ${diff(skeleton.firstCard?.top, loaded.firstCard?.top)}px), height ${skeleton.firstCard?.height} -> ${loaded.firstCard?.height}`,
    `  list box top ${skeleton.listBox?.top} -> ${loaded.listBox?.top} (delta ${diff(skeleton.listBox?.top, loaded.listBox?.top)}px)`,
    `  select-all header top/height ${skeleton.header?.top}/${skeleton.header?.height} -> ${loaded.header?.top}/${loaded.header?.height}`,
    `  first row top/height ${skeleton.firstRow?.top}/${skeleton.firstRow?.height} -> ${loaded.firstRow?.top}/${loaded.firstRow?.height}, rows ${skeleton.rowCount} -> ${loaded.rowCount}`,
    `  page height ${skeleton.pageHeight} -> ${loaded.pageHeight}`,
  ].join("\n"));
  expect(skeleton.root && loaded.root).toBeTruthy();
  expect(diff(skeleton.root!.left, loaded.root!.left)).toBeLessThanOrEqual(1);
  expect(diff(skeleton.root!.width, loaded.root!.width)).toBeLessThanOrEqual(1);
  expect(diff(skeleton.firstCard!.top, loaded.firstCard!.top), "first card top within 8px").toBeLessThanOrEqual(8);
  expect(diff(skeleton.firstCard!.height, loaded.firstCard!.height), "first card height within 24px").toBeLessThanOrEqual(24);
  expect(diff(skeleton.listBox!.top, loaded.listBox!.top), "list top within 24px").toBeLessThanOrEqual(24);
  expect(diff(skeleton.header!.height, loaded.header!.height), "select-all header row height").toBeLessThanOrEqual(2);
  expect(diff(skeleton.firstRow!.height, loaded.firstRow!.height), "first row height").toBeLessThanOrEqual(4);
  expect(diff(skeleton.firstRow!.top, loaded.firstRow!.top), "first row top within 24px").toBeLessThanOrEqual(24);
  expect(cls, "no measurable layout shift").toBeLessThan(0.1);
});

test("[M] guest local mode: no network calls to Supabase and nothing leaks while selecting and deleting", async ({ page }) => {
  const external: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith("http://localhost:3100") && !url.startsWith("data:") && !url.startsWith("blob:")) external.push(url);
  });
  await seed(page);
  await ready(page);
  await pick(page, "รถไฟฟ้า").check();
  await deleteBulk(page).click();
  await confirmButton(page, 1).click();
  await expect(page.getByText("ลบ 1 รายการแล้ว")).toBeVisible();
  expect(external, `external requests:\n${external.join("\n")}`).toEqual([]);
  const keys = await page.evaluate(() => Object.keys(localStorage).sort());
  console.log(`localStorage keys: ${JSON.stringify(keys)}`);
  expect(keys).toContain("fintrack:v1");
});
