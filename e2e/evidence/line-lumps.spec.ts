import { type Page } from "@playwright/test";
import { E2E_NOW, openApp } from "../helpers";
import { expect, go, projectName, shot, storedState, test } from "./support";

const FLOW = "line-lumps";

async function addReceivable(page: Page, person: string, description: string, baht: string) {
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill(person);
  await add.getByLabel("รายละเอียด").fill(description);
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill(baht);
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add).toBeHidden();
}

const cardWith = (page: Page, person: string, amount: string) =>
  page.locator("div.rounded-xl").filter({ hasText: person }).filter({ hasText: amount }).last();

async function noHorizontalOverflow(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `scrollWidth ${scroll} must not exceed viewport ${client}`).toBeLessThanOrEqual(client);
}

test("[M] several lumps of one name: add two, partial repayment, delete one via the confirm modal", async ({ page }) => {
  await openApp(page);
  await go(page, "ลูกหนี้");

  // The hint that teaches the LINE commands and the # selector is visible.
  const hint = page.getByText(/คนเดียวมีได้หลายก้อน ระบุเลขก้อนด้วย #/);
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("ให้ยืม เปา 500");
  await expect(hint).toContainText("ลบลูกหนี้ เปา");
  await expect(hint).toContainText("เปา #2 จ่ายหนี้ 150");
  await shot(page, FLOW, "01-hint-visible-empty-list");
  await noHorizontalOverflow(page);

  await addReceivable(page, "เปา", "ค่าข้าว", "6500");
  // A person with one receivable shows no lump number and no LINE hint on the card.
  await expect(cardWith(page, "เปา", "ค่าข้าว")).not.toContainText("#1");
  await expect(cardWith(page, "เปา", "ค่าข้าว")).not.toContainText("ใช้ใน LINE");
  // The test clock is frozen; move it so the second receivable has a later createdAt (same ordering key LINE uses).
  await page.clock.setFixedTime(new Date(E2E_NOW.getTime() + 60_000));
  await addReceivable(page, "เปา", "ค่าเดินทาง", "3000");
  await page.clock.setFixedTime(new Date(E2E_NOW.getTime() + 120_000));
  await addReceivable(page, "บอย", "ค่าน้ำมัน", "400");
  await expect(page.locator("div.rounded-xl").filter({ hasText: "เปา" }).filter({ hasText: "ยืมเมื่อ" })).toHaveCount(2);
  // Numbered like LINE: the first created is #1. The single-lump person gets no label.
  await expect(cardWith(page, "เปา", "ค่าข้าว")).toContainText("#1");
  await expect(cardWith(page, "เปา", "ค่าข้าว")).toContainText("ใช้ใน LINE: เปา #1 จ่ายหนี้ 150");
  await expect(cardWith(page, "เปา", "ค่าเดินทาง")).toContainText("#2");
  await expect(cardWith(page, "เปา", "ค่าเดินทาง")).toContainText("ใช้ใน LINE: เปา #2 จ่ายหนี้ 150");
  await expect(cardWith(page, "บอย", "ค่าน้ำมัน")).not.toContainText("#");
  await expect(cardWith(page, "เปา", "฿6,500.00")).toContainText("ค่าข้าว");
  await expect(cardWith(page, "เปา", "฿3,000.00")).toContainText("ค่าเดินทาง");
  await shot(page, FLOW, "02-two-lumps-same-name");
  await noHorizontalOverflow(page);

  // Partial repayment on the second lump only.
  const second = cardWith(page, "เปา", "฿3,000.00");
  await second.getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click();
  const repay = page.getByRole("dialog", { name: "รับคืนจาก เปา #2" });
  await repay.getByLabel("จำนวนที่ได้รับ (บาท)").fill("150");
  await repay.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(repay).toBeHidden();
  await expect(cardWith(page, "เปา", "ค่าเดินทาง")).toContainText("฿2,850.00");
  await expect(cardWith(page, "เปา", "ค่าข้าว")).not.toContainText("฿2,850.00");
  await shot(page, FLOW, "03-partial-repayment-on-second-lump-both-cards");
  await noHorizontalOverflow(page);
  let st = await storedState(page);
  expect(st.receivables).toHaveLength(3);
  expect(st.receivableRepayments).toHaveLength(1);

  // Delete the repaid-partially lump through the confirm modal.
  await cardWith(page, "เปา", "ค่าเดินทาง").getByRole("button", { name: "ลบ", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "ลบทั้งที่ยังค้างอยู่" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("เปา #2 ยังค้าง ฿2,850.00");
  await shot(page, FLOW, "04-delete-confirm-modal");
  await noHorizontalOverflow(page);
  await modal.getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(modal).toBeHidden();

  await expect(page.locator("div.rounded-xl").filter({ hasText: "เปา" }).filter({ hasText: "ยืมเมื่อ" })).toHaveCount(1);
  await expect(cardWith(page, "เปา", "ค่าข้าว")).toContainText("฿6,500.00");
  // Only one lump is left, so its number and hint disappear.
  await expect(cardWith(page, "เปา", "ค่าข้าว")).not.toContainText("#1");
  await expect(page.getByText("ค่าเดินทาง")).toHaveCount(0);
  st = await storedState(page);
  expect(st.receivables.map((r: { description: string }) => r.description).sort()).toEqual(["ค่าข้าว", "ค่าน้ำมัน"].sort());
  expect(st.receivableRepayments).toHaveLength(0);
  await shot(page, FLOW, "05-after-delete-first-lump-intact");
  await noHorizontalOverflow(page);
  expect(projectName()).toMatch(/desktop|mobile/);
});
