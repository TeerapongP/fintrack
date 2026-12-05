import { type Page } from "@playwright/test";
import type { AppState, Transaction } from "@/features/finance/domain/types";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { E2E_NOW } from "../helpers";
import { expect, rgbOf, setTheme, shot, storedState, test } from "./support";

const FLOW = "bulk-delete";
const id = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const tx = (n: number, note: string, over: Partial<Transaction> = {}): Transaction => ({
  id: id(n), type: "expense", amountSatang: n * 10_000, occurredAt: `2026-11-${String(n + 1).padStart(2, "0")}T09:30`, categoryId: "food",
  paymentMethod: "เงินสด", note, tags: [], recurrence: "none", recurrenceUntil: null, source: "web", ...over,
});

function scenario(): AppState {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  return {
    ...base,
    transactions: [
      tx(1, "ข้าวมันไก่"),
      tx(2, "กาแฟ"),
      tx(3, "รถไฟฟ้า", { categoryId: "transport" }),
      tx(4, "โบนัส", { type: "income", categoryId: "salary" }),
      tx(5, "ก๋วยเตี๋ยว"),
      tx(6, "ค่าน้ำรายสัปดาห์", { recurrence: "weekly" }),
      tx(7, "ข้าวเย็น"),
    ],
  };
}

async function seed(page: Page) {
  await page.context().clock.setFixedTime(E2E_NOW);
  const payload = JSON.stringify({ state: { state: scenario() }, version: 1 });
  await page.addInitScript(([key, value]) => { if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value); }, ["fintrack:v1", payload] as const);
  await page.goto("/transactions");
  await expect(page.getByTestId("month-label")).toBeVisible();
  await expect(page.getByRole("heading", { name: "รายรับ-รายจ่าย", level: 1 })).toBeVisible();
}

async function noHorizontalOverflow(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `scrollWidth ${scroll} must not exceed viewport ${client}`).toBeLessThanOrEqual(client);
}

const rowBox = (page: Page, note: string) => page.getByRole("checkbox", { name: new RegExp(`^เลือกรายการ .*${note}`) }).first();
const selectAll = (page: Page) => page.getByRole("checkbox", { name: /^เลือกทั้งหมด/ });
const bar = (page: Page) => page.getByRole("region", { name: "จัดการรายการที่เลือก" });
const live = (page: Page) => page.getByTestId("bulk-live");
const count = (page: Page) => page.getByTestId("bulk-count");
const storedIds = async (page: Page) => ((await storedState(page)).transactions as Transaction[]).map((t) => t.id).sort();

test("[M] select two rows, see the bar, confirm once and both are deleted", async ({ page }) => {
  await seed(page);
  await setTheme(page, "light");
  const listTop = () => page.locator("main ul").first().evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  const listTopBefore = await listTop();
  await expect(live(page)).toHaveCount(1);
  await expect(live(page)).toHaveText("");
  expect(await page.locator("main ul").first().evaluate((ul) => ul.querySelectorAll(":scope > li").length)).toBe(await page.getByRole("checkbox", { name: /^เลือกรายการ / }).count());
  await rowBox(page, "ข้าวมันไก่").check();
  await expect(live(page)).toHaveText("เลือกแล้ว 1 รายการ");
  await rowBox(page, "กาแฟ").check();
  await expect(bar(page)).toBeVisible();
  await expect(count(page)).toHaveText("เลือกแล้ว 2 รายการ");
  await expect(bar(page)).toContainText("-฿300.00");
  expect(await listTop()).toBe(listTopBefore);
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", true);
  const target = await rowBox(page, "กาแฟ").locator("xpath=..").boundingBox();
  expect(target?.width).toBeGreaterThanOrEqual(40);
  expect(target?.height).toBeGreaterThanOrEqual(40);
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "01-two-selected", "light");

  await bar(page).getByRole("button", { name: "ลบที่เลือก" }).click();
  const dialog = page.getByRole("dialog", { name: "ลบ 2 รายการ" });
  await expect(dialog).toContainText("ไม่สามารถกู้คืนได้");
  expect((await rgbOf(dialog.getByRole("button", { name: "ลบ 2 รายการ" }), "color")).rgb).toBe("rgb(255, 255, 255)");
  await shot(page, FLOW, "02-confirm", "light");
  await dialog.getByRole("button", { name: "ลบ 2 รายการ" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("ลบ 2 รายการแล้ว")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  expect(await storedIds(page)).toEqual([id(3), id(4), id(5), id(6), id(7)]);
  await expect(rowBox(page, "ข้าวมันไก่")).toHaveCount(0);
  await shot(page, FLOW, "03-after-delete", "light");
});

test("[M] select-all follows filters and hidden rows are never deleted", async ({ page }) => {
  await seed(page);
  await setTheme(page, "dark");
  await rowBox(page, "โบนัส").check();
  await page.getByLabel("กรองตามประเภท").selectOption("expense");
  await expect(bar(page)).toHaveCount(0);
  await selectAll(page).check();
  const expenseRows = await page.getByRole("checkbox", { name: /^เลือกรายการ / }).count();
  await expect(count(page)).toHaveText(`เลือกแล้ว ${expenseRows} รายการ (1 ชุดที่ทำซ้ำ)`);
  await expect(live(page)).toHaveText(`เลือกแล้ว ${expenseRows} รายการ (1 ชุดที่ทำซ้ำ)`);
  await expect(selectAll(page)).toBeChecked();
  await shot(page, FLOW, "04-select-all-expense", "dark");

  await page.getByLabel("ค้นหารายการ").fill("ข้าว");
  await expect(count(page)).toHaveText("เลือกแล้ว 2 รายการ");
  await page.getByLabel("ค้นหารายการ").fill("");
  await expect(count(page)).toHaveText("เลือกแล้ว 2 รายการ");
  await expect(selectAll(page)).toHaveJSProperty("indeterminate", true);
  await bar(page).getByRole("button", { name: "ลบที่เลือก" }).click();
  await page.getByRole("dialog", { name: "ลบ 2 รายการ" }).getByRole("button", { name: "ลบ 2 รายการ" }).click();
  expect(await storedIds(page)).toEqual([id(2), id(3), id(4), id(5), id(6)]);
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "05-after-filtered-delete", "dark");
});

test("[M] a recurring row warns that every occurrence goes and Escape clears the selection", async ({ page }) => {
  await seed(page);
  await setTheme(page, "light");
  const weekly = page.getByRole("checkbox", { name: /ค่าน้ำรายสัปดาห์/ });
  const occurrences = await weekly.count();
  expect(occurrences).toBeGreaterThan(1);
  await weekly.nth(0).check();
  await weekly.nth(1).check();
  await expect(count(page)).toHaveText("เลือกแล้ว 2 รายการ (1 ชุดที่ทำซ้ำ)");
  await expect(bar(page)).toContainText("สุทธิเฉพาะรายการที่แสดง");
  await bar(page).getByRole("button", { name: "ลบที่เลือก" }).click();
  const dialog = page.getByRole("dialog", { name: "ลบ 1 รายการ" });
  await expect(dialog).toContainText("รายการที่ทำซ้ำจะถูกลบทุกครั้งที่เกิดขึ้นในทุกเดือน ไม่ใช่เฉพาะครั้งที่เลือก (1 ชุดที่ทำซ้ำ)");
  await shot(page, FLOW, "06-recurring-confirm", "light");
  await dialog.getByRole("button", { name: "ยกเลิก" }).click();
  await weekly.nth(0).focus();
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  expect(await storedIds(page)).toHaveLength(7);
});

test("shift-click selects a range and cancel clears it", async ({ page }) => {
  await seed(page);
  await setTheme(page, "light");
  await rowBox(page, "ข้าวเย็น").click();
  await rowBox(page, "รถไฟฟ้า").click({ modifiers: ["Shift"] });
  await expect(count(page)).toHaveText(/เลือกแล้ว \d+ รายการ/);
  const selectedRows = Number((await count(page).textContent())?.match(/\d+/)?.[0]);
  expect(selectedRows).toBeGreaterThanOrEqual(3);
  await shot(page, FLOW, "07-shift-range", "light");
  await bar(page).getByRole("button", { name: "ยกเลิกการเลือก" }).click();
  await expect(bar(page)).toHaveCount(0);
});

for (const width of [320, 375]) {
  test(`[M] rows and the bar fit at ${width}px`, async ({ page }) => {
    await seed(page);
    await page.setViewportSize({ width, height: 800 });
    await rowBox(page, "ข้าวมันไก่").check();
    await expect(bar(page)).toBeVisible();
    await noHorizontalOverflow(page);
    const box = await bar(page).boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    await setTheme(page, "light");
    await shot(page, FLOW, `08-width-${width}`, "light");
    await setTheme(page, "dark");
    await shot(page, FLOW, `08-width-${width}`, "dark");
  });
}

test("[M] the confirm closes and stays closed when another tab empties the selection", async ({ page }) => {
  await seed(page);
  await rowBox(page, "ข้าวมันไก่").check();
  await bar(page).getByRole("button", { name: "ลบที่เลือก" }).click();
  await expect(page.getByRole("dialog", { name: "ลบ 1 รายการ" })).toBeVisible();
  const next = { ...scenario(), transactions: scenario().transactions.filter((t) => t.id !== id(1)) };
  await page.evaluate((raw) => {
    localStorage.setItem("fintrack:v1", raw);
    window.dispatchEvent(new StorageEvent("storage", { key: "fintrack:v1", newValue: raw }));
  }, JSON.stringify({ state: { state: next }, version: 1 }));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await rowBox(page, "กาแฟ").check();
  await expect(bar(page)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await shot(page, FLOW, "09-no-reopen", "light");
});

for (const width of [375, 1280]) {
  test(`[M] a toast shown while the bar is visible does not overlap it at ${width}px`, async ({ page }) => {
    await seed(page);
    await page.setViewportSize({ width, height: 800 });
    await rowBox(page, "ข้าวมันไก่").check();
    await page.locator("li").filter({ hasText: "กาแฟ" }).getByRole("button", { name: "ลบ", exact: true }).click();
    await page.getByRole("dialog", { name: "ลบรายการ" }).getByRole("button", { name: "ลบ", exact: true }).click();
    const toast = page.getByText("ลบรายการแล้ว");
    await expect(toast).toBeVisible();
    await expect(bar(page)).toBeVisible();
    const t = (await toast.boundingBox())!;
    const b = (await bar(page).boundingBox())!;
    expect(t.y + t.height, `toast bottom ${t.y + t.height} must be above bar top ${b.y}`).toBeLessThanOrEqual(b.y);
    await shot(page, FLOW, `10-toast-above-bar-${width}`, "light");
  });
}

test("keyboard: focus returns to the opener after Escape and lands on select-all after a bulk delete", async ({ page }) => {
  await seed(page);
  await rowBox(page, "ข้าวมันไก่").focus();
  await page.keyboard.press("Space");
  const deleteButton = bar(page).getByRole("button", { name: "ลบที่เลือก" });
  await deleteButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "ลบ 1 รายการ" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(deleteButton).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "ลบ 1 รายการ" });
  await dialog.getByRole("button", { name: "ยกเลิก" }).click();
  await expect(deleteButton).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "ลบ 1 รายการ" }).focus();
  await page.keyboard.press("Enter");
  await expect(bar(page)).toHaveCount(0);
  await expect(selectAll(page)).toBeFocused();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
});

test("keyboard: focus moves to the add-first button when a bulk delete empties the list", async ({ page }) => {
  await seed(page);
  await page.getByLabel("ค้นหารายการ").fill("กาแฟ");
  await selectAll(page).check();
  await bar(page).getByRole("button", { name: "ลบที่เลือก" }).click();
  await page.getByRole("dialog", { name: "ลบ 1 รายการ" }).getByRole("button", { name: "ลบ 1 รายการ" }).click();
  await expect(page.getByRole("button", { name: "เพิ่มรายการแรก" })).toBeFocused();
});
