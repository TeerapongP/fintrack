import fs from "node:fs";
import path from "node:path";
import { openApp } from "../helpers";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { bodyText, expect, go, rgbOf, setTheme, shot, storedState, test, type Theme } from "./support";

const EV = path.resolve(__dirname, "../../evidence");
const money = (t: string) => Math.round(Number(t.replace(/[^\d.-]/g, "")) * 100);

test("h1. [T] simulator selection list, summary bar, themed scrollbars, Cash Flow optimum for 5,000", async ({ page }) => {
  await openApp(page);
  await go(page, "Simulator");
  const fixture = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  // "relief" is the monthly burden removed from NEXT month on (December): an installment only counts when one is still due then
  const debts = fixture.debts.map((d) => ({ name: d.name, monthly: d.remainingInstallments >= 2 ? d.monthlyPaymentSatang : 0, cost: d.monthlyPaymentSatang * d.remainingInstallments }));
  const totalCost = debts.reduce((a, d) => a + d.cost, 0);
  expect(totalCost).toBe(4802760); // the fixture and the owner's 48,027.60 agree

  const list = page.locator("ul.overflow-y-auto").first();
  const rows = list.locator("li");
  await expect(rows).toHaveCount(17);
  const summary = page.getByRole("status").filter({ hasText: "เลือก" });
  await expect(summary).toContainText("เลือก 17/17 รายการ");
  await expect(summary).toContainText("฿48,027.60");

  // UI balances equal fixture monthly x remaining
  const uiAmounts = (await rows.locator("span.num").allTextContents()).map(money).sort((a, b) => a - b);
  expect(uiAmounts).toEqual(debts.map((d) => d.cost).sort((a, b) => a - b));

  // checkbox accent + selected row style
  const firstBox = rows.first().getByRole("checkbox");
  const accent = await rgbOf(firstBox, "accentColor");
  test.info().annotations.push({ type: "checkbox-accent", description: JSON.stringify(accent) });
  expect(accent.rgb).toMatch(/^rgb\(4, 120, 87\)$|^rgb\(52, 211, 153\)$/);
  const rowBox = rows.first().locator("> div");
  await expect(rowBox).toHaveClass(/border-accent/);

  await page.getByRole("button", { name: "ล้าง", exact: true }).click();
  await expect(summary).toContainText("เลือก 0/17 รายการ");
  await expect(summary).toContainText("฿0.00");
  await expect(rowBox).not.toHaveClass(/border-accent/);
  await rows.nth(0).getByRole("checkbox").check();
  await rows.nth(1).getByRole("checkbox").check();
  await expect(summary).toContainText("เลือก 2/17 รายการ");
  await expect(summary).toContainText(`฿${((debts[0].cost + debts[1].cost) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
  await page.getByRole("button", { name: "เลือกทั้งหมด", exact: true }).click();
  await expect(summary).toContainText("เลือก 17/17 รายการ");

  const scroll = await list.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight, sbColor: getComputedStyle(el).scrollbarColor, sbWidth: getComputedStyle(el).scrollbarWidth }));
  test.info().annotations.push({ type: "list-scrollbar", description: JSON.stringify(scroll) });
  expect(scroll.sh).toBeGreaterThan(scroll.ch);
  for (const theme of ["light", "dark"] as Theme[]) {
    await setTheme(page, theme);
    await list.scrollIntoViewIfNeeded();
    await shot(page, "h-simulator-planner", "01-simulator-selection-list", theme);
    await list.screenshot({ path: path.join(EV, "h-simulator-planner", `02-scrollable-list-closeup-${test.info().project.name}-${theme}.png`) });
  }
  await setTheme(page, "light");

  // Cash Flow Optimization for 5,000: compare with brute force
  await page.getByLabel("กลยุทธ์").selectOption("cashflow");
  await page.getByLabel("เงินก้อนที่มีสำหรับปิดหนี้ (บาท)").fill("5000");
  await page.getByLabel("เงินสำรองขั้นต่ำที่ต้องรักษา (บาท)").fill("0");
  const budgetText = await page.getByText(/^งบปิดหนี้/).textContent();
  const budget = money(budgetText!);
  test.info().annotations.push({ type: "budget", description: budgetText! });
  let bestRelief = -1;
  let bestCost = Infinity;
  for (let mask = 0; mask < 1 << debts.length; mask++) {
    let cost = 0;
    let relief = 0;
    for (let i = 0; i < debts.length; i++) if (mask & (1 << i)) { cost += debts[i].cost; relief += debts[i].monthly; }
    if (cost <= budget && (relief > bestRelief || (relief === bestRelief && cost < bestCost))) { bestRelief = relief; bestCost = cost; }
  }
  const resultRow = (label: string) => page.getByText(label, { exact: true }).locator("xpath=..");
  const uiRelief = money(await resultRow("ค่างวดที่ลดลงต่อเดือน").locator("span.num").textContent() ?? "");
  const uiCost = money(await resultRow("เงินที่ต้องใช้ปิดหนี้").locator("span.num").textContent() ?? "");
  test.info().annotations.push({ type: "optimum", description: JSON.stringify({ budget, bestRelief, bestCost, uiRelief, uiCost }) });
  expect(uiCost).toBeLessThanOrEqual(budget);
  expect(uiRelief).toBe(bestRelief);
  await shot(page, "h-simulator-planner", "03-cashflow-result-5000");
  await setTheme(page, "dark");
  await shot(page, "h-simulator-planner", "04-cashflow-result-5000", "dark");
});

test("h2. [T] planner: 36-month table, scenario leaves real data untouched until confirmed", async ({ page }) => {
  await openApp(page);
  await go(page, "Planner");
  const rows = page.locator("table tbody tr");
  expect(await rows.count()).toBeGreaterThanOrEqual(24);
  const before = (await storedState(page)).settings.netSalarySatang;
  expect(before).toBe(3911575);
  await shot(page, "h-simulator-planner", "05-planner-table");

  await page.getByLabel("เงินเดือนเพิ่ม/ลด ต่อเดือน (บาท, ติดลบได้)").fill("1000");
  await expect(page.getByText("กำลังจำลอง", { exact: true })).toBeVisible();
  await expect(page.getByText("เงินออมสะสม", { exact: false }).first()).toBeVisible();
  expect((await storedState(page)).settings.netSalarySatang).toBe(before);
  await page.getByRole("button", { name: "เลือกทั้งหมด", exact: true }).click();
  const summary = page.getByRole("status").filter({ hasText: "เลือก" });
  await expect(summary).toContainText("เลือก 17/17 รายการ");
  expect((await storedState(page)).settings.netSalarySatang).toBe(before);
  await shot(page, "h-simulator-planner", "06-scenario-active-real-data-unchanged");
  const pl = page.locator("ul.overflow-y-auto").first();
  const accent = await rgbOf(pl.getByRole("checkbox").first(), "accentColor");
  expect(accent.rgb).toMatch(/^rgb\(4, 120, 87\)$|^rgb\(52, 211, 153\)$/);
  await setTheme(page, "dark");
  await pl.scrollIntoViewIfNeeded();
  await shot(page, "h-simulator-planner", "07-planner-list-dark", "dark");
  await pl.screenshot({ path: path.join(EV, "h-simulator-planner", `08-planner-scroll-list-closeup-${test.info().project.name}-dark.png`) });
  await setTheme(page, "light");

  await page.getByRole("button", { name: "ยืนยันใช้จริง", exact: true }).first().click();
  const modal = page.getByRole("dialog", { name: "ยืนยันใช้สถานการณ์นี้จริง?" });
  await shot(page, "h-simulator-planner", "09-confirm-apply-modal");
  await modal.getByRole("button", { name: "ยืนยันใช้จริง", exact: true }).click();
  await expect.poll(async () => (await storedState(page)).settings.netSalarySatang).toBe(before + 100000);
  await shot(page, "h-simulator-planner", "10-after-apply");
});

test("i. settings: budget add/delete, custom category, import round-trip, reset to empty, no warning banner", async ({ page }) => {
  await openApp(page);
  await go(page, "Settings");
  expect(await bodyText(page)).not.toContain("เบราว์เซอร์นี้ไม่รองรับการบันทึกข้อมูลถาวร");
  await expect(page.getByText("บันทึกในเครื่องปกติ")).toBeVisible();
  await shot(page, "i-settings", "01-settings");

  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มรายการงบประมาณ" });
  await add.getByLabel("ชื่อรายการ").fill("e2e-budget");
  await add.getByLabel("จำนวนเงินต่อเดือน (บาท)").fill("321");
  await shot(page, "i-settings", "02-add-budget-modal");
  await add.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  await expect(add).toBeHidden();
  await expect(page.getByRole("button", { name: "ลบ e2e-budget" })).toBeVisible();
  await page.getByRole("button", { name: "ลบ e2e-budget" }).click();
  await page.getByRole("dialog", { name: "ลบรายการงบประมาณ" }).getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(page.getByRole("button", { name: "ลบ e2e-budget" })).toHaveCount(0);

  await page.getByLabel("ชื่อหมวดหมู่ใหม่").fill("e2e-cat");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  await expect(page.getByRole("button", { name: "ลบ e2e-cat" })).toBeVisible();
  await shot(page, "i-settings", "03-custom-category");
  expect((await storedState(page)).settings.customCategories.map((c: { name: string }) => c.name)).toContain("e2e-cat");

  // export -> change -> import same file
  fs.mkdirSync(path.join(EV, "i-settings"), { recursive: true });
  const dl = page.waitForEvent("download");
  await page.getByRole("button", { name: "ส่งออก JSON", exact: true }).click();
  const file = path.join(EV, "i-settings", "roundtrip-export.json");
  await (await dl).saveAs(file);
  const exportedCats = (await storedState(page)).settings.customCategories.length;
  await page.getByRole("button", { name: "ลบ e2e-cat" }).click();
  expect((await storedState(page)).settings.customCategories.length).toBe(exportedCats - 1);
  await page.locator('input[type=file]').first().setInputFiles(file);
  const imp = page.getByRole("dialog", { name: "แทนที่ข้อมูลทั้งหมด" });
  await expect(imp).toBeVisible();
  await shot(page, "i-settings", "04-import-confirm");
  await imp.getByRole("button", { name: "นำเข้า", exact: true }).click();
  await expect(page.getByRole("button", { name: "ลบ e2e-cat" })).toBeVisible();
  const after = await storedState(page);
  const exported = JSON.parse(fs.readFileSync(file, "utf8"));
  const exportedState = exported.state ?? exported.data ?? exported;
  expect(after.debts.length).toBe(exportedState.debts?.length ?? after.debts.length);
  await shot(page, "i-settings", "05-after-import");

  // reset needs the modal and leads to the EMPTY state
  await page.getByRole("button", { name: "รีเซ็ตข้อมูล", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "รีเซ็ตข้อมูล", exact: true });
  await shot(page, "i-settings", "06-reset-modal");
  await modal.getByRole("button", { name: "รีเซ็ต", exact: true }).click();
  await expect.poll(async () => (await storedState(page)).debts.length).toBe(0);
  const empty = await storedState(page);
  expect(empty.settings.netSalarySatang).toBe(0);
  expect(empty.transactions).toHaveLength(0);
  await go(page, "Overview");
  await expect(page.getByText("เริ่มต้นใช้งาน", { exact: true })).toBeVisible();
  expect(await bodyText(page)).not.toContain("48,027.60");
  await shot(page, "i-settings", "07-after-reset-empty-overview");
});
