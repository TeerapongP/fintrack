import fs from "node:fs";
import path from "node:path";
import { type Page } from "@playwright/test";
import { openApp } from "../helpers";
import { bodyText, card, expect, go, nativeDateInputCount, ROUTES, shot, storedState, test } from "./support";

const EV = path.resolve(__dirname, "../../evidence");

async function openAddTx(page: Page) {
  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
  return page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
}
const row = (page: Page, note: string) => page.getByRole("listitem").filter({ hasText: note });

test("e. dd/MM/yyyy typing, mask, invalid date, custom calendar, keyboard, Escape", async ({ page }) => {
  await openApp(page);
  await go(page, "Transactions");
  const add = await openAddTx(page);
  const date = add.getByLabel("วันที่ (dd/MM/yyyy)");
  await date.fill("");
  await date.pressSequentially("24112026");
  await expect(date).toHaveValue("24/11/2026");
  expect(await nativeDateInputCount(page)).toBe(0);
  await shot(page, "e-dates", "01-typed-mask");

  await date.fill("");
  await date.pressSequentially("31022026");
  await expect(date).toHaveValue("31/02/2026");
  await expect(add.getByText("วันที่ไม่ถูกต้อง")).toBeVisible();
  await add.getByLabel("จำนวนเงิน (บาท)").fill("10");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add.getByText("กรอกวันที่เป็น dd/MM/yyyy")).toBeVisible();
  await expect(add).toBeVisible();
  await shot(page, "e-dates", "02-invalid-31-02-thai-error");

  // mouse pick
  await date.fill("");
  await date.pressSequentially("24112026");
  await add.getByRole("button", { name: "เปิดปฏิทิน" }).click();
  const popover = page.getByRole("group", { name: "ปฏิทิน" });
  await expect(popover).toBeVisible();
  await shot(page, "e-dates", "03-calendar-popover-open");
  await popover.getByRole("gridcell", { name: "10/11/2026" }).click();
  await expect(date).toHaveValue("10/11/2026");
  await expect(popover).toBeHidden();

  // keyboard pick: arrows + Enter
  await add.getByRole("button", { name: "เปิดปฏิทิน" }).click();
  // APP BUG CHECK: opening the calendar should move focus to the day grid (React ignores autoFocus on a div)
  await expect.soft(popover.getByRole("grid"), "calendar grid should receive focus when the popover opens").toBeFocused();
  await popover.getByRole("grid").focus(); // continue the keyboard flow so the rest is still verified
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(date).toHaveValue("19/11/2026");
  await expect(popover).toBeHidden();

  // Escape closes only the popover
  await add.getByRole("button", { name: "เปิดปฏิทิน" }).click();
  await expect(popover).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(add).toBeVisible();
  await shot(page, "e-dates", "04-escape-closed-popover-modal-still-open");
  await page.keyboard.press("Escape");
  await expect(add).toBeHidden();

  // add the 24/11/2026 transaction and see it in the list
  const add2 = await openAddTx(page);
  const d2 = add2.getByLabel("วันที่ (dd/MM/yyyy)");
  await d2.fill("");
  await d2.pressSequentially("24112026");
  await add2.getByLabel("จำนวนเงิน (บาท)").fill("55.5");
  await add2.getByLabel("หมายเหตุ").fill("e2e-date-row");
  await add2.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(row(page, "e2e-date-row")).toContainText("24/11/2026");
  await shot(page, "e-dates", "05-list-row-24-11-2026");

  // add a receivable too so every page has dated content, then scan all routes
  await go(page, "ลูกหนี้");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const r = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await r.getByLabel("ชื่อ", { exact: true }).fill("สแกน");
  await r.getByLabel("ยอดที่ให้ยืม (บาท)").fill("100");
  const due = r.getByLabel("กำหนดคืน", { exact: true });
  await due.pressSequentially("30112026");
  await r.getByRole("button", { name: "บันทึก", exact: true }).click();

  const hits: string[] = [];
  for (const route of ROUTES) {
    await page.goto(route);
    await expect(page.getByTestId("month-label")).toBeVisible();
    expect(await nativeDateInputCount(page), `native date input on ${route}`).toBe(0);
    const text = await bodyText(page);
    for (const m of text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? []) hits.push(`${route}: ISO date ${m}`);
    for (const m of text.match(/\b\d{1,2} (ม\.ค\.|ก\.พ\.|พ\.ย\.)/g) ?? []) hits.push(`${route}: old style ${m}`);
  }
  // modals that contain date fields
  await go(page, "Transactions");
  await (await openAddTx(page)).getByRole("button", { name: "เปิดปฏิทิน" }).click();
  expect(await nativeDateInputCount(page)).toBe(0);
  fs.mkdirSync(path.join(EV, "e-dates"), { recursive: true });
  fs.writeFileSync(path.join(EV, "e-dates", "scan-hits.txt"), hits.length ? hits.join("\n") : "no ISO or old-style dates found on any route");
  expect(hits, hits.join("\n")).toEqual([]);
});

test("f. transactions CRUD, persistence, recurring monthly, search/filter, CSV/JSON export", async ({ page }) => {
  await openApp(page);
  await go(page, "Transactions");
  await page.getByLabel("ช่วงเวลา").selectOption("all");

  async function addTx(opts: { amount: string; note: string; date: string; income?: boolean; recurrence?: "monthly" }) {
    const add = await openAddTx(page);
    if (opts.income) await add.getByRole("button", { name: "รายรับ", exact: true }).click();
    await add.getByLabel("จำนวนเงิน (บาท)").fill(opts.amount);
    const d = add.getByLabel("วันที่ (dd/MM/yyyy)");
    await d.fill("");
    await d.pressSequentially(opts.date.replaceAll("/", ""));
    await add.getByLabel("หมายเหตุ").fill(opts.note);
    if (opts.recurrence) await add.getByLabel("ทำซ้ำ").selectOption(opts.recurrence);
    await add.getByRole("button", { name: "บันทึก", exact: true }).click();
    await expect(add).toBeHidden();
  }
  await addTx({ amount: "123.45", note: "e2e-alpha", date: "10/11/2026" });
  await addTx({ amount: "77", note: "e2e-beta", date: "11/11/2026" });
  await addTx({ amount: "9000", note: "e2e-income", date: "12/11/2026", income: true });
  await addTx({ amount: "1000", note: "e2e-recurring", date: "05/10/2026", recurrence: "monthly" });
  await shot(page, "f-transactions", "01-after-adds");

  await page.reload();
  await expect(page.getByTestId("month-label")).toBeVisible();
  await page.getByLabel("ช่วงเวลา").selectOption("all");
  await expect(row(page, "e2e-alpha")).toContainText("฿123.45");
  await shot(page, "f-transactions", "02-after-reload-persisted");

  // recurring: the monthly item has an occurrence in the selected month (November)
  await page.getByLabel("ช่วงเวลา").selectOption("month");
  await expect(row(page, "e2e-recurring")).toContainText("05/11/2026");
  await shot(page, "f-transactions", "03-recurring-occurrence-in-november");
  await page.getByLabel("ช่วงเวลา").selectOption("all");

  // search + filters
  await page.getByLabel("ค้นหารายการ").fill("alpha");
  await expect(row(page, "e2e-alpha")).toHaveCount(1);
  await expect(row(page, "e2e-beta")).toHaveCount(0);
  await shot(page, "f-transactions", "04-search-alpha");
  await page.getByLabel("ค้นหารายการ").fill("");
  await page.getByLabel("กรองตามประเภท").selectOption("income");
  await expect(row(page, "e2e-income")).toHaveCount(1);
  await expect(row(page, "e2e-alpha")).toHaveCount(0);
  await shot(page, "f-transactions", "05-filter-income");
  await page.getByLabel("กรองตามประเภท").selectOption("all");

  // edit + delete
  await row(page, "e2e-beta").getByRole("button", { name: "แก้ไข", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "แก้ไขรายการ" });
  await edit.getByLabel("จำนวนเงิน (บาท)").fill("88");
  await edit.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(row(page, "e2e-beta")).toContainText("฿88.00");
  await row(page, "e2e-beta").getByRole("button", { name: "ลบ", exact: true }).click();
  await page.getByRole("dialog", { name: "ลบรายการ" }).getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(row(page, "e2e-beta")).toHaveCount(0);
  await page.reload();
  await page.getByLabel("ช่วงเวลา").selectOption("all");
  await expect(row(page, "e2e-beta")).toHaveCount(0);
  await expect(row(page, "e2e-alpha")).toHaveCount(1);

  // exports
  await go(page, "Settings");
  await shot(page, "f-transactions", "06-settings-export-buttons");
  fs.mkdirSync(path.join(EV, "f-transactions", "downloads"), { recursive: true });
  const csvP = page.waitForEvent("download");
  await page.getByRole("button", { name: "ส่งออกรายการ CSV", exact: true }).click();
  const csv = await csvP;
  expect(csv.suggestedFilename()).toMatch(/^fintrack-transactions-\d{4}-\d{2}-\d{2}\.csv$/);
  const csvPath = path.join(EV, "f-transactions", "downloads", csv.suggestedFilename());
  await csv.saveAs(csvPath);
  const csvText = fs.readFileSync(csvPath, "utf8");
  expect(csvText).toContain("e2e-alpha");
  expect(csvText).toContain("e2e-income");
  const jsonP = page.waitForEvent("download");
  await page.getByRole("button", { name: "ส่งออก JSON", exact: true }).click();
  const json = await jsonP;
  const jsonPath = path.join(EV, "f-transactions", "downloads", json.suggestedFilename());
  await json.saveAs(jsonPath);
  const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  expect(JSON.stringify(parsed)).toContain("e2e-alpha");
});

test("g. [M] receivables with typed dates, partial and full repayment, over-repayment rejected, remove", async ({ page }) => {
  await openApp(page);
  await go(page, "ลูกหนี้");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill("เปา");
  await add.getByLabel("รายละเอียด").fill("ค่าข้าว");
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill("500");
  const lent = add.getByLabel("วันที่ให้ยืม", { exact: true });
  await lent.fill("");
  await lent.pressSequentially("20112026");
  await expect(lent).toHaveValue("20/11/2026");
  await shot(page, "g-receivables", "01-add-form-typed-date");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  const c = card(page, "เปา");
  await expect(c).toContainText("ยืมเมื่อ 20/11/2026");
  await expect(c).toContainText("฿500.00");
  await shot(page, "g-receivables", "02-added");

  await c.getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click();
  let repay = page.getByRole("dialog", { name: "รับคืนจาก เปา" });
  await repay.getByLabel("จำนวนที่ได้รับ (บาท)").fill("150");
  const got = repay.getByLabel("วันที่ได้รับ", { exact: true });
  await got.fill("");
  await got.pressSequentially("24112026");
  await repay.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(c).toContainText("฿350.00");
  await expect(c).toContainText("24/11/2026 · ฿150.00");
  await shot(page, "g-receivables", "03-partial-repayment");

  await c.getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click();
  repay = page.getByRole("dialog", { name: "รับคืนจาก เปา" });
  await repay.getByLabel("จำนวนที่ได้รับ (บาท)").fill("999");
  await repay.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(page.getByText("จำนวนเงินเกินยอดค้างรับ")).toBeVisible();
  await expect(c).toContainText("฿350.00");
  await shot(page, "g-receivables", "04-over-repayment-rejected");
  await repay.getByLabel("จำนวนที่ได้รับ (บาท)").fill("350");
  await repay.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(c).toContainText("จ่ายครบแล้ว");
  await shot(page, "g-receivables", "05-fully-repaid");
  await c.getByRole("button", { name: "เอาออก", exact: true }).click();
  await shot(page, "g-receivables", "06-remove-modal");
  await page.getByRole("dialog", { name: "เอารายการออก" }).getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(page.getByText("ยังไม่มีลูกหนี้", { exact: true })).toBeVisible();
  await shot(page, "g-receivables", "07-removed-empty");
  const st = await storedState(page);
  expect(st.receivables).toHaveLength(0);
});
