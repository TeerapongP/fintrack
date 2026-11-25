import { expect, test } from "@playwright/test";
import { navigate, openApp } from "./helpers";

test("should add a person, record repayments and remove the settled entry", async ({ page }) => {
  await openApp(page);
  await navigate(page, "ลูกหนี้");

  await expect(page.getByText("ยังไม่มีลูกหนี้", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill("เปา");
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill("500");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();

  const card = page.getByText("เปา", { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await expect(card).toContainText("฿500.00");
  await expect(card).toContainText("ค้างอยู่");

  await card.getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click();
  const repay = page.getByRole("dialog", { name: "รับคืนจาก เปา" });
  await repay.getByLabel("จำนวนที่ได้รับ (บาท)").fill("150");
  await repay.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(card).toContainText("฿350.00");

  await card.getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click();
  await page.getByRole("dialog", { name: "รับคืนจาก เปา" }).getByLabel("จำนวนที่ได้รับ (บาท)").fill("350");
  await page.getByRole("dialog", { name: "รับคืนจาก เปา" }).getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(card).toContainText("จ่ายครบแล้ว");

  await card.getByRole("button", { name: "เอาออก", exact: true }).click();
  await page.getByRole("dialog", { name: "เอารายการออก" }).getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(page.getByText("ยังไม่มีลูกหนี้", { exact: true })).toBeVisible();
});

test("should reject a repayment larger than the outstanding amount", async ({ page }) => {
  await openApp(page);
  await navigate(page, "ลูกหนี้");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill("ต้อม");
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill("100");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();

  const card = page.getByText("ต้อม", { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await card.getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click();
  const repay = page.getByRole("dialog", { name: "รับคืนจาก ต้อม" });
  await repay.getByLabel("จำนวนที่ได้รับ (บาท)").fill("999");
  await repay.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(page.getByText("จำนวนเงินเกินยอดค้างรับ")).toBeVisible();
  await expect(repay).toBeVisible();
  await expect(card).toContainText("฿100.00");
});
