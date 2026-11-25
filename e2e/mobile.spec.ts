import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

test("should show the bottom nav and hide the sidebar at 375px", async ({ page }) => {
  await openApp(page);
  const bottom = page.getByRole("navigation", { name: "เมนูมือถือ" });
  await expect(bottom).toBeVisible();
  await expect(bottom.getByRole("link")).toHaveCount(5);
  await expect(page.getByRole("navigation", { name: "เมนูหลัก" })).toBeHidden();

  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  expect(viewport.width).toBeLessThan(768);
  const box = await bottom.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(viewport.width);
  expect(Math.round(box!.y + box!.height)).toBe(viewport.height);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("should navigate with the bottom nav when a tab is tapped", async ({ page }) => {
  await openApp(page);
  await page.getByRole("navigation", { name: "เมนูมือถือ" }).getByRole("link", { name: "Debts" }).click();
  await expect(page.getByRole("heading", { name: "หนี้สิน" })).toBeVisible();
});
