import { expect, test, type Page } from "@playwright/test";
import { gotoMonth, navigate, openApp } from "./helpers";

const cardOf = (page: Page) =>
  page.getByText("PN-001 · PayNext").locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');

test("should show a lower projected balance for each future month without recording a payment", async ({ page }) => {
  await openApp(page);
  await gotoMonth(page, "พฤศจิกายน 2026");
  await navigate(page, "Debts");
  const card = cardOf(page);
  const balance = card.locator("p.text-xl");

  await expect(balance).toHaveText("฿5,315.00");

  const expected = [
    ["ธันวาคม 2026", "฿3,189.00"],
    ["มกราคม 2027", "฿2,126.00"],
    ["กุมภาพันธ์ 2027", "฿1,063.00"],
    ["มีนาคม 2027", "฿0.00"],
  ];
  for (const [month, amount] of expected) {
    await gotoMonth(page, month);
    await expect(balance).toHaveText(amount);
    await expect(card).toContainText("ยอดจริงตอนนี้ ฿5,315.00");
    await expect(page.getByText(`คาดว่าหนี้คงเหลือสิ้นเดือน${month}`)).toBeVisible();
  }

  await gotoMonth(page, "พฤศจิกายน 2026");
  await expect(balance).toHaveText("฿5,315.00");
  await expect(card).toContainText("รอชำระเดือนนี้");
  await expect(card).toContainText("จ่ายงวดเดือนนี้แล้วจะเหลือ ฿4,252.00");

  await gotoMonth(page, "ตุลาคม 2026");
  await expect(balance).toHaveText("฿5,315.00");
  await expect(page.getByText("หนี้คงเหลือทั้งหมด")).toBeVisible();
});
