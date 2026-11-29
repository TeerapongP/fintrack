import { type Page } from "@playwright/test";
import { openApp } from "../helpers";
import { expect, go, rgbOf, setTheme, shot, test } from "./support";

const FLOW = "long-name";
const LONG = "Supercalifragilisticexpialidocious".repeat(3).slice(0, 90);

async function addReceivable(page: Page, person: string, description: string, baht: string) {
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill(person);
  await add.getByLabel("รายละเอียด").fill(description);
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill(baht);
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add).toBeHidden();
}

async function noHorizontalOverflow(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `scrollWidth ${scroll} must not exceed viewport ${client}`).toBeLessThanOrEqual(client);
}

test("[M] a 90 character name never overflows the page, splits the chip, squeezes the badge or clips the delete modal", async ({ page }) => {
  await openApp(page);
  await go(page, "ลูกหนี้");
  await addReceivable(page, LONG, "x".repeat(90), "100");
  await noHorizontalOverflow(page);
  await page.clock.setFixedTime(new Date(Date.now() + 60_000));
  await addReceivable(page, LONG, "ก้อนสอง", "200");
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "01-two-lumps-long-name");

  const chips = page.locator("span.num", { hasText: /^#[12]$/ });
  await expect(chips).toHaveCount(2);
  for (const chip of await chips.all()) {
    const box = (await chip.boundingBox())!;
    expect(box.height, "chip must stay on one line").toBeLessThan(28);
    expect(box.width).toBeGreaterThan(20);
  }
  for (const badge of await page.getByText("ค้างอยู่", { exact: true }).all()) {
    const box = (await badge.boundingBox())!;
    expect(box.width, "badge must not be squeezed").toBeGreaterThan(box.height * 2);
  }

  await page.getByRole("button", { name: "ลบ", exact: true }).first().click();
  const modal = page.getByRole("dialog");
  await expect(modal).toContainText(LONG);
  await shot(page, FLOW, "02-delete-confirm-long-name");
  const clipped = await modal.evaluate((el) => Array.from(el.querySelectorAll("*")).some((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== "visible"));
  expect(clipped, "no inner horizontal scroll in the modal").toBe(false);
  await noHorizontalOverflow(page);
});

test("the ghost delete button keeps readable text in the dark theme", async ({ page }) => {
  await openApp(page);
  await go(page, "ลูกหนี้");
  await addReceivable(page, "เปา", "ค่าข้าว", "100");
  await setTheme(page, "dark");
  const button = page.getByRole("button", { name: "ลบ", exact: true }).first();
  const lum = (rgb: string) => {
    const [r, g, b] = rgb.match(/\d+/g)!.slice(0, 3).map((v) => { const c = Number(v) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  // Colours transition for a moment after the theme switch, so wait for the settled value.
  await expect
    .poll(async () => {
      const text = await rgbOf(button, "color");
      const surface = await rgbOf(page.locator("div.rounded-xl").first(), "backgroundColor");
      const [hi, lo] = [lum(text.rgb), lum(surface.rgb)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    })
    .toBeGreaterThanOrEqual(4.5);
  await shot(page, FLOW, "03-dark-ghost-delete", "dark");
});
