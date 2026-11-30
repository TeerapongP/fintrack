import { expect, type Page } from "@playwright/test";
import { createNov2026State } from "../tests/fixtures/nov-2026";

const STORAGE_KEY = "fintrack:v1";

async function preloadNov2026(page: Page) {
  const payload = JSON.stringify({ state: { state: createNov2026State(new Date("2026-11-24T00:00:00Z")) }, version: 1 });
  await page.addInitScript(
    ([key, value]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    },
    [STORAGE_KEY, payload] as const,
  );
}

export const E2E_NOW = new Date("2026-11-24T10:00:00+07:00");

export async function openApp(page: Page, path = "/", opts: { empty?: boolean; clock?: boolean } = {}) {
  if (opts.clock !== false) await page.context().clock.setFixedTime(E2E_NOW);
  if (!opts.empty) await preloadNov2026(page);
  await page.goto(path);
  await expect(page.getByTestId("month-label")).toBeVisible();
}

export async function gotoMonth(page: Page, label: string) {
  const monthLabel = page.getByTestId("month-label");
  for (let i = 0; i < 48; i++) {
    const current = (await monthLabel.textContent())?.trim();
    if (current === label) return;
    const months = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
    const idx = (l: string) => Number(l.split(" ")[1]) * 12 + months.indexOf(l.split(" ")[0]);
    const forward = idx(label) > idx(current ?? "");
    await page.getByRole("button", { name: forward ? "เดือนถัดไป" : "เดือนก่อนหน้า" }).click();
  }
  await expect(monthLabel).toHaveText(label);
}

export async function navigate(page: Page, name: string) {
  await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("link", { name, exact: true }).click();
}
