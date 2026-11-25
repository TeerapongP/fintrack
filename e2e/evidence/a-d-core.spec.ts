import { gotoMonth, openApp } from "../helpers";
import { bodyText, card, expect, go, rgbOf, setTheme, shot, storedState, test, type Theme } from "./support";

const PERSONAL = ["39,115.75", "48,027.60", "13,902.78"];
const kpi = (page: import("@playwright/test").Page, label: string) => page.getByText(label, { exact: true }).locator("xpath=..");

test("a. [M][T] empty first run shows onboarding, no personal figures, and the form updates KPIs", async ({ page }) => {
  await openApp(page, "/", { empty: true });
  await expect(page.getByText("เริ่มต้นใช้งาน", { exact: true })).toBeVisible();
  const text = await bodyText(page);
  for (const figure of PERSONAL) expect(text).not.toContain(figure);
  for (const theme of ["light", "dark"] as Theme[]) {
    await setTheme(page, theme);
    await shot(page, "a-empty-first-run", "01-empty-overview", theme);
  }
  await setTheme(page, "light");

  // typing digits only must be masked to MM/yyyy
  await page.getByLabel("เงินเดือนสุทธิต่อเดือน (บาท)").fill("30000");
  await page.getByLabel("เงินออมปัจจุบัน (บาท)").fill("5000");
  await page.getByLabel("เงินสำรองขั้นต่ำ (บาท)").fill("2000");
  const month = page.getByLabel("เดือนเริ่มแผน (MM/yyyy)");
  await month.fill("");
  await month.pressSequentially("112026");
  await expect(month).toHaveValue("11/2026");
  await shot(page, "a-empty-first-run", "02-form-filled");

  await page.getByRole("button", { name: "บันทึกและเริ่มต้น", exact: true }).click();
  await expect(page.getByText("ขั้นตอนถัดไป", { exact: true })).toBeVisible();
  await expect(kpi(page, "รายรับเดือนนี้")).toContainText("฿30,000.00");
  await expect(kpi(page, "เงินออมสะสม (จริง)")).toContainText("฿5,000.00");
  const saved = await storedState(page);
  expect(saved.settings.netSalarySatang).toBe(3000000);
  expect(saved.settings.openingSavingsSatang).toBe(500000);
  expect(saved.settings.minReserveSatang).toBe(200000);
  expect(saved.settings.planStartMonth).toBe("2026-11");
  await shot(page, "a-empty-first-run", "03-after-save-kpis-updated");
  for (const figure of PERSONAL) expect(await bodyText(page)).not.toContain(figure);
  await setTheme(page, "dark");
  await shot(page, "a-empty-first-run", "04-after-save-kpis-updated", "dark");
});

test("a2. onboarding rejects a zero salary and an invalid month", async ({ page }) => {
  await openApp(page, "/", { empty: true });
  await page.getByLabel("เงินเดือนสุทธิต่อเดือน (บาท)").fill("0");
  await page.getByRole("button", { name: "บันทึกและเริ่มต้น", exact: true }).click();
  await expect(page.getByText("กรอกเงินเดือนสุทธิมากกว่า 0")).toBeVisible();
  await shot(page, "a-empty-first-run", "05-validation-error");
});

test("b. [M][T] November 2026 validated figures with the fixture", async ({ page }) => {
  await openApp(page);
  await gotoMonth(page, "พฤศจิกายน 2026");
  await expect(page.getByRole("heading", { name: "ภาพรวม พฤศจิกายน 2026" })).toBeVisible();
  await expect(kpi(page, "ภาระผ่อนหนี้เดือนนี้")).toContainText("฿13,902.78");
  await expect(kpi(page, "เงินคงเหลือที่ใช้ได้")).toContainText("฿6,304.97");
  await expect(kpi(page, "หนี้คงเหลือทั้งหมด")).toContainText("฿48,027.60");
  await expect(kpi(page, "Debt-to-Income")).toContainText("35.5%");
  for (const theme of ["light", "dark"] as Theme[]) {
    await setTheme(page, theme);
    await shot(page, "b-nov-2026-figures", "01-overview", theme);
  }
});

async function boxChecks(page: import("@playwright/test").Page, dialogName: string | RegExp) {
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const box = (await dialog.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const margins = { left: box.x, right: vp.w - (box.x + box.width), top: box.y, bottom: vp.h - (box.y + box.height) };
  expect(Math.abs(cx - vp.w / 2), `horizontal centre offset ${cx} vs ${vp.w / 2}`).toBeLessThanOrEqual(8);
  expect(Math.abs(cy - vp.h / 2), `vertical centre offset ${cy} vs ${vp.h / 2}`).toBeLessThanOrEqual(8);
  for (const [side, value] of Object.entries(margins)) expect(value, `${side} margin ${value}`).toBeGreaterThanOrEqual(15.99);
  return { vp, box, margins };
}

test("c. [M] Mark as Paid modal is centred, balance 5,315 -> 4,252, Undo restores", async ({ page }) => {
  await openApp(page);
  await gotoMonth(page, "พฤศจิกายน 2026");
  await go(page, "Debts");
  const pn1 = card(page, "PayNext PN-001");
  await expect(pn1).toContainText("฿5,315.00");
  await shot(page, "c-debts", "01-before");
  await pn1.getByRole("button", { name: "Mark as Paid", exact: true }).click();
  const result = await boxChecks(page, "ยืนยันการชำระ");
  test.info().annotations.push({ type: "modal-geometry", description: JSON.stringify(result) });
  await expect(page.getByRole("dialog", { name: "ยืนยันการชำระ" })).toContainText("฿4,252.00");
  await shot(page, "c-debts", "02-confirm-modal-centered");
  await page.getByRole("dialog", { name: "ยืนยันการชำระ" }).getByRole("button", { name: "ยืนยันชำระ", exact: true }).click();
  await expect(pn1).toContainText("฿4,252.00");
  await expect(pn1).toContainText("ชำระเดือนนี้แล้ว");
  await shot(page, "c-debts", "03-after-paid");
  await pn1.getByRole("button", { name: "Undo", exact: true }).click();
  await shot(page, "c-debts", "04-undo-modal");
  await page.getByRole("dialog", { name: "ยกเลิกการชำระ", exact: true }).getByRole("button", { name: "ยกเลิกการชำระ", exact: true }).click();
  await expect(pn1).toContainText("฿5,315.00");
  await shot(page, "c-debts", "05-after-undo");
});

test("c2. short viewport 360x480: dialogs stay inside the screen and scroll internally", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 480 });
  await openApp(page);
  await go(page, "Debts");
  await card(page, "PayNext PN-001").getByRole("button", { name: "Mark as Paid", exact: true }).click();
  await boxChecks(page, "ยืนยันการชำระ");
  await shot(page, "c-debts", "06-short-viewport-confirm");
  await page.getByRole("dialog", { name: "ยืนยันการชำระ" }).getByRole("button", { name: "ยกเลิก", exact: true }).click();

  // the long add-debt form must scroll inside the dialog
  await page.getByRole("button", { name: "เพิ่มหนี้", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "เพิ่มหนี้" });
  await expect(dialog).toBeVisible();
  // Desktop Chrome has classic scrollbars: measure against the layout viewport (client size), not innerHeight.
  const layout = await page.evaluate(() => ({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight, sw: document.documentElement.scrollWidth }));
  test.info().annotations.push({ type: "layout-viewport-360x480", description: JSON.stringify(layout) });
  const box = (await dialog.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(9);
  expect(box.y + box.height).toBeLessThanOrEqual(layout.h);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(layout.w);
  const scroller = await dialog.evaluate((el) => {
    const s = Array.from(el.querySelectorAll("div")).find((d) => getComputedStyle(d).overflowY === "auto") as HTMLElement;
    return { scrollHeight: s.scrollHeight, clientHeight: s.clientHeight };
  });
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  await shot(page, "c-debts", "07-short-viewport-form-top");
  // header (title + close) stays visible and the last button is reachable by scrolling inside the dialog
  await expect(dialog.getByRole("button", { name: "ปิด" })).toBeInViewport();
  const save = dialog.getByRole("button", { name: "บันทึก", exact: true });
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
  const sb = (await save.boundingBox())!;
  const db = (await dialog.boundingBox())!;
  expect(sb.y + sb.height).toBeLessThanOrEqual(db.y + db.height + 0.5);
  expect(sb.y).toBeGreaterThanOrEqual(db.y);
  await shot(page, "c-debts", "08-short-viewport-form-bottom");
});

test("c3. pay off rejects discount >= balance and accepts a valid discount", async ({ page }) => {
  await openApp(page);
  await go(page, "Debts");
  const pn1 = card(page, "PayNext PN-001");
  await pn1.getByRole("button", { name: "Pay Off", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "ปิดหนี้ก่อนกำหนด" });
  const confirm = dialog.getByRole("button", { name: "ยืนยันปิดหนี้", exact: true });
  const discount = dialog.getByLabel("ส่วนลดที่ผู้ให้บริการยืนยันแล้ว (ถ้ามี)");
  await discount.fill("5315");
  await expect(dialog.getByText("ส่วนลดไม่ถูกต้อง")).toBeVisible();
  await expect(confirm).toBeDisabled();
  await shot(page, "c-debts", "09-payoff-discount-equal-rejected");
  await discount.fill("9999");
  await expect(confirm).toBeDisabled();
  await discount.fill("-5");
  await expect(confirm).toBeDisabled();
  await discount.fill("315");
  await expect(confirm).toBeEnabled();
  await expect(dialog).toContainText("฿5,000.00");
  await shot(page, "c-debts", "10-payoff-valid-discount");
  await confirm.click();
  await expect(pn1).toContainText("฿0.00");
  await expect(pn1).toContainText("ปิดหนี้แล้ว");
  await shot(page, "c-debts", "11-after-payoff");
});

for (const theme of ["light", "dark"] as Theme[]) {
  test(`d. [M] primary button colours in ${theme} theme`, async ({ page }) => {
    await openApp(page);
    await go(page, "Debts");
    await setTheme(page, theme);
    const button = card(page, "PayNext PN-001").getByRole("button", { name: "Mark as Paid", exact: true });
    // buttons have a CSS colour transition after the theme flips; wait for it to settle
    await expect.poll(async () => (await rgbOf(button, "color")).rgb, { timeout: 3000 }).toBe(theme === "light" ? "rgb(255, 255, 255)" : "rgb(5, 46, 22)");
    const color = await rgbOf(button, "color");
    const bg = await rgbOf(button, "backgroundColor");
    test.info().annotations.push({ type: "colors", description: JSON.stringify({ theme, color, bg }) });
    if (theme === "light") {
      expect(color.rgb).toBe("rgb(255, 255, 255)");
      expect(bg.rgb).toBe("rgb(4, 120, 87)");
    } else {
      expect(color.rgb).toBe("rgb(5, 46, 22)");
    }
    await button.scrollIntoViewIfNeeded();
    await shot(page, "d-button-colors", "01-mark-as-paid", theme);
  });
}
