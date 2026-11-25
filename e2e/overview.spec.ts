import { expect, test, type Page } from "@playwright/test";
import { gotoMonth, openApp } from "./helpers";

const kpi = (page: Page, label: string) => page.getByText(label, { exact: true }).locator("xpath=..");

test("should show the validated November 2026 KPIs when the month is selected", async ({ page }) => {
  await openApp(page);
  await gotoMonth(page, "พฤศจิกายน 2026");

  await expect(page.getByRole("heading", { name: "ภาพรวม พฤศจิกายน 2026" })).toBeVisible();
  await expect(kpi(page, "ภาระผ่อนหนี้เดือนนี้")).toContainText("฿13,902.78");
  await expect(kpi(page, "เงินคงเหลือที่ใช้ได้")).toContainText("฿6,304.97");
  await expect(kpi(page, "หนี้คงเหลือทั้งหมด")).toContainText("฿48,027.60");
});

test("should move the month label when the month buttons are used", async ({ page }) => {
  await openApp(page);
  await gotoMonth(page, "พฤศจิกายน 2026");
  await page.getByRole("button", { name: "เดือนถัดไป" }).click();
  await expect(page.getByTestId("month-label")).toHaveText("ธันวาคม 2026");
  await page.getByRole("button", { name: "เดือนก่อนหน้า" }).click();
  await expect(page.getByTestId("month-label")).toHaveText("พฤศจิกายน 2026");
});
