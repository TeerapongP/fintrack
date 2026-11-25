import { expect, test } from "@playwright/test";
import { gotoMonth, navigate, openApp } from "./helpers";

test("should reduce the balance after Mark as Paid and restore it on Undo", async ({ page }) => {
  await openApp(page);
  await gotoMonth(page, "พฤศจิกายน 2026");
  await navigate(page, "Debts");

  const card = page.getByText("PN-001 · PayNext").locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await expect(card).toContainText("฿5,315.00");

  await card.getByRole("button", { name: "Mark as Paid", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "ยืนยันการชำระ" });
  await expect(confirm).toContainText("฿4,252.00");
  await confirm.getByRole("button", { name: "ยืนยันชำระ", exact: true }).click();
  await expect(confirm).toBeHidden();

  await expect(card).toContainText("฿4,252.00");
  await expect(card).toContainText("ชำระเดือนนี้แล้ว");

  await card.getByRole("button", { name: "Undo", exact: true }).click();
  const undo = page.getByRole("dialog", { name: "ยกเลิกการชำระ", exact: true });
  await undo.getByRole("button", { name: "ยกเลิกการชำระ", exact: true }).click();

  await expect(card).toContainText("฿5,315.00");
  await expect(card.getByRole("button", { name: "Mark as Paid", exact: true })).toBeVisible();
});

test("should keep the balance when the confirmation is cancelled", async ({ page }) => {
  await openApp(page);
  await gotoMonth(page, "พฤศจิกายน 2026");
  await navigate(page, "Debts");

  const card = page.getByText("PN-001 · PayNext").locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await card.getByRole("button", { name: "Mark as Paid", exact: true }).click();
  await page.getByRole("dialog", { name: "ยืนยันการชำระ" }).getByRole("button", { name: "ยกเลิก", exact: true }).click();
  await expect(card).toContainText("฿5,315.00");
});
