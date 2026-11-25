import { expect, test } from "@playwright/test";
import { navigate, openApp } from "./helpers";

test("should show empty states with no personal data when a fresh browser opens the app", async ({ page }) => {
  await openApp(page, "/", { empty: true });
  await expect(page.getByText("฿48,027.60")).toHaveCount(0);
  await expect(page.getByText("฿13,902.78")).toHaveCount(0);
  await expect(page.getByText("ยังไม่มีรายจ่าย", { exact: true })).toBeVisible();

  await navigate(page, "Debts");
  await expect(page.getByText("ยังไม่มีรายการหนี้", { exact: true })).toBeVisible();

  await navigate(page, "Transactions");
  await expect(page.getByText("ไม่มีรายการ", { exact: true })).toBeVisible();

  await navigate(page, "ลูกหนี้");
  await expect(page.getByText("ยังไม่มีลูกหนี้", { exact: true })).toBeVisible();
});
