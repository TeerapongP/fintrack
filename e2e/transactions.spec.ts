import { expect, test, type Page } from "@playwright/test";
import { navigate, openApp } from "./helpers";

async function showAllTransactions(page: Page) {
  await page.getByRole("combobox").filter({ hasText: "ย้อนหลังทั้งหมด" }).selectOption("all");
}

const row = (page: Page, note: string) => page.getByRole("listitem").filter({ hasText: note });

test("should add, edit and delete a transaction and keep it after reload", async ({ page }) => {
  await openApp(page);
  await navigate(page, "Transactions");
  await showAllTransactions(page);

  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
  await add.getByLabel("จำนวนเงิน (บาท)").fill("123.45");
  await add.getByLabel("หมายเหตุ").fill("e2e-coffee");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(row(page, "e2e-coffee")).toContainText("-฿123.45");

  await page.reload();
  await expect(page.getByTestId("month-label")).toBeVisible();
  await showAllTransactions(page);
  await expect(row(page, "e2e-coffee")).toContainText("฿123.45");

  await row(page, "e2e-coffee").getByRole("button", { name: "แก้ไข", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "แก้ไขรายการ" });
  await edit.getByLabel("จำนวนเงิน (บาท)").fill("200");
  await edit.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(row(page, "e2e-coffee")).toContainText("฿200.00");

  await row(page, "e2e-coffee").getByRole("button", { name: "ลบ", exact: true }).click();
  await page.getByRole("dialog", { name: "ลบรายการ" }).getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(row(page, "e2e-coffee")).toHaveCount(0);

  await page.reload();
  await showAllTransactions(page);
  await expect(row(page, "e2e-coffee")).toHaveCount(0);
});

test("should reject a zero amount when saving a transaction", async ({ page }) => {
  await openApp(page);
  await navigate(page, "Transactions");
  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
  await add.getByLabel("จำนวนเงิน (บาท)").fill("0");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add).toContainText("กรอกจำนวนเงินมากกว่า 0");
});
