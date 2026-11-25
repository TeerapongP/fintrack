import { expect, test } from "@playwright/test";
import { navigate, openApp } from "./helpers";

test("should download a JSON file when export is clicked", async ({ page }) => {
  await openApp(page);
  await navigate(page, "Settings");
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "ส่งออก JSON", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^fintrack-export-\d{4}-\d{2}-\d{2}\.json$/);
});

test("should only reset data after the confirmation modal is confirmed", async ({ page }) => {
  await openApp(page);
  await navigate(page, "ลูกหนี้");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill("รีเซ็ตทดสอบ");
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill("10");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(page.getByText("รีเซ็ตทดสอบ", { exact: true })).toBeVisible();

  await navigate(page, "Settings");
  await page.getByRole("button", { name: "รีเซ็ตข้อมูล", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "รีเซ็ตข้อมูล", exact: true });
  await expect(modal).toBeVisible();
  await modal.getByRole("button", { name: "ยกเลิก", exact: true }).click();
  await expect(modal).toBeHidden();

  await navigate(page, "ลูกหนี้");
  await expect(page.getByText("รีเซ็ตทดสอบ", { exact: true })).toBeVisible();

  await navigate(page, "Settings");
  await page.getByRole("button", { name: "รีเซ็ตข้อมูล", exact: true }).click();
  await page.getByRole("dialog", { name: "รีเซ็ตข้อมูล", exact: true }).getByRole("button", { name: "รีเซ็ต", exact: true }).click();

  await navigate(page, "ลูกหนี้");
  await expect(page.getByText("ยังไม่มีลูกหนี้", { exact: true })).toBeVisible();
});
