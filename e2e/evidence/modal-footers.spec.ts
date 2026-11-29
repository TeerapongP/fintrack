import { type Locator, type Page } from "@playwright/test";
import path from "node:path";
import { openApp } from "../helpers";
import { expect, go, test } from "./support";

const OUT = path.resolve(__dirname, "../../evidence/modal-footers");
const WIDTHS = [320, 375] as const;

/** Every button of the open dialog is fully inside the dialog and the viewport, and the body does not scroll sideways. */
async function checkDialog(page: Page, name: string, width: number) {
  const dialog = page.getByRole("dialog").last();
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x, `${name}@${width}: dialog left`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${name}@${width}: dialog right`).toBeLessThanOrEqual(width);
  for (const button of await dialog.getByRole("button").all()) {
    if (!(await button.isVisible())) continue;
    const b = (await button.boundingBox())!;
    const label = (await button.innerText()).trim() || (await button.getAttribute("aria-label")) || "?";
    expect(b.x, `${name}@${width}: "${label}" left`).toBeGreaterThanOrEqual(box.x - 0.5);
    expect(b.x + b.width, `${name}@${width}: "${label}" right`).toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(b.x + b.width, `${name}@${width}: "${label}" inside the viewport`).toBeLessThanOrEqual(width);
  }
  const sideways = await dialog.evaluate((el) =>
    Array.from(el.querySelectorAll("*")).filter((n) => n.scrollWidth > n.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(n).overflowX)).length);
  expect(sideways, `${name}@${width}: no horizontal scroll inside the dialog`).toBe(0);
  const page_ = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(page_, `${name}@${width}: page overflow`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: path.join(OUT, `${name}-${width}.png`) });
}

async function closeDialog(page: Page) {
  await page.getByRole("dialog").last().getByRole("button", { name: "ปิด", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function openAndCheck(page: Page, name: string, width: number, open: () => Promise<void>) {
  await open();
  await checkDialog(page, name, width);
  await closeDialog(page);
}

async function addReceivable(page: Page) {
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill("เปา");
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill("100");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add).toBeHidden();
}

for (const width of WIDTHS) {
  test(`two-button dialogs keep both buttons inside the screen at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openApp(page);

    await go(page, "ลูกหนี้");
    await openAndCheck(page, "receivable-add", width, () => page.getByRole("button", { name: "เพิ่ม", exact: true }).click());
    await addReceivable(page);
    await openAndCheck(page, "receivable-repay", width, () => page.getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click());
    await openAndCheck(page, "receivable-delete", width, () => page.getByRole("button", { name: "ลบ", exact: true }).first().click());

    await go(page, "Debts");
    await openAndCheck(page, "debt-add", width, () => page.getByRole("button", { name: "เพิ่มหนี้", exact: true }).click());
    await openAndCheck(page, "debt-delete", width, () => page.getByRole("button", { name: "ลบหนี้", exact: true }).first().click());
    await openAndCheck(page, "debt-pay-confirm", width, () => page.getByRole("button", { name: "Mark as Paid" }).first().click());

    await go(page, "Goals");
    await openAndCheck(page, "goal-add", width, () => page.getByRole("button", { name: "เพิ่มเป้าหมาย", exact: true }).click());

    await go(page, "Transactions");
    await openAndCheck(page, "transaction-add", width, () => page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).click());

    await go(page, "Settings");
    await openAndCheck(page, "budget-add", width, () => page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).click());
  });

  // The local-data migration dialog needs a cloud session (Supabase), which the e2e harness does not have. It is the
  // shared ConfirmModal, so a real ConfirmModal is opened and its two buttons get the migration dialog's exact labels.
  test(`ConfirmModal footer holds the long migration labels at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openApp(page);
    await go(page, "Debts");
    await page.getByRole("button", { name: "ลบหนี้", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    const buttons: Locator = dialog.locator("button:not([aria-label])");
    await expect(buttons).toHaveCount(2);
    await buttons.nth(0).evaluate((el) => { el.textContent = "ไม่นำขึ้น เก็บไว้ในเครื่องนี้"; });
    await buttons.nth(1).evaluate((el) => { el.textContent = "นำขึ้นบัญชี"; });
    await dialog.evaluate((el) => {
      const extra = document.createElement("button");
      extra.className = el.querySelector("button:not([aria-label])")!.className;
      extra.textContent = "ส่งออกข้อมูลในเครื่อง";
      el.querySelector("button:not([aria-label])")!.parentElement!.after(extra);
    });
    await checkDialog(page, "migration-labels", width);
  });
}
