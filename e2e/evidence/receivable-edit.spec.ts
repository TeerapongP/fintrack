import { type Locator, type Page } from "@playwright/test";
import { E2E_NOW } from "../helpers";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { expect, projectName, shot, storedState, test } from "./support";

const FLOW = "receivable-edit";
const KEY = "fintrack:v1";
const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const P3 = "10000000-0000-4000-8000-000000000003";

const sat = (baht: number) => Math.round(baht * 100);

/** เปา: #1 6,500 no due date no repayments; #2 34,600 fully repaid, due 30/11/2026; #3 3,416.50 due 31/12/2026. Plus ต้น. "Today" is 24/11/2026. */
function seed() {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  const r = (id: string, person: string, description: string, baht: number, lentOn: string, dueDate: string | null) => ({
    id, person, description, principalSatang: sat(baht), lentOn, dueDate, createdAt: `${lentOn}T00:00:00.000Z`,
  });
  return {
    ...base,
    receivables: [
      r(P1, "เปา", "ค่าข้าว", 6500, "2026-09-01", null),
      r(P2, "เปา", "ค่าเทอม", 34600, "2026-09-10", "2026-11-30"),
      r(P3, "เปา", "ค่าเดินทาง", 3416.5, "2026-10-05", "2026-12-31"),
      r("10000000-0000-4000-8000-000000000009", "ต้น", "ยืมเงิน", 1000, "2026-10-20", null),
    ],
    receivableRepayments: [
      { id: "20000000-0000-4000-8000-000000000001", receivableId: P2, amountSatang: sat(34600), receivedOn: "2026-11-20", note: "", voidedAt: null, source: "web" },
    ],
  };
}

async function open(page: Page, path: string) {
  await page.context().clock.setFixedTime(E2E_NOW);
  const payload = JSON.stringify({ state: { state: seed() }, version: 1 });
  await page.addInitScript(([k, v]) => { if (!window.localStorage.getItem(k)) window.localStorage.setItem(k, v); }, [KEY, payload] as const);
  await page.goto(path);
  await expect(page.getByTestId("month-label")).toBeVisible();
}

const cardOf = (page: Page, description: string): Locator => page.locator("div.rounded-xl").filter({ hasText: description }).last();

async function noHorizontalOverflow(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `scrollWidth ${scroll} must not exceed viewport ${client}`).toBeLessThanOrEqual(client);
}

async function openEdit(page: Page, description: string) {
  await cardOf(page, description).getByRole("button", { name: "แก้ไขลูกหนี้" }).click();
  const dialog = page.getByRole("dialog", { name: /แก้ไขลูกหนี้ เปา/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function typeDate(field: Locator, digits: string) {
  await field.fill("");
  if (digits) await field.pressSequentially(digits);
}

async function dueDateInState(page: Page, id: string) {
  const st = await storedState(page);
  return st.receivables.find((x: { id: string }) => x.id === id).dueDate as string | null;
}

test("[M] edit #1: set a due date, chips unchanged, persists, shows on the calendar, clear moves it back", async ({ page }) => {
  await open(page, "/receivables");
  const chipsBefore = await Promise.all(["ค่าข้าว", "ค่าเทอม", "ค่าเดินทาง"].map(async (d) => (await cardOf(page, d).locator("span.num").first().textContent())?.trim()));
  expect(chipsBefore).toEqual(["#1", "#2", "#3"]);
  await expect(cardOf(page, "ค่าข้าว")).not.toContainText("กำหนด");
  await shot(page, FLOW, "01-before-edit");

  const dialog = await openEdit(page, "ค่าข้าว");
  await expect(dialog).toContainText("ชื่อ: เปา");
  await expect(dialog).toContainText("ถ้าต้องการเปลี่ยนชื่อ ให้ลบแล้วเพิ่มใหม่");
  await expect(dialog.getByRole("textbox", { name: "ชื่อ", exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("รายละเอียด")).toHaveValue("ค่าข้าว");
  await expect(dialog.getByLabel("ยอดที่ให้ยืม (บาท)")).toHaveValue("6500.00");
  await expect(dialog.getByLabel("วันที่ให้ยืม")).toHaveValue("01/09/2026");
  await expect(dialog.getByLabel("กำหนดคืน")).toHaveValue("");
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "02-modal-prefilled");

  await typeDate(dialog.getByLabel("กำหนดคืน"), "31122026");
  await expect(dialog.getByLabel("กำหนดคืน")).toHaveValue("31/12/2026");
  await shot(page, FLOW, "03-modal-due-typed");
  await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("แก้ไขลูกหนี้แล้ว", { exact: true })).toBeVisible();
  await expect(cardOf(page, "ค่าข้าว")).toContainText("กำหนด 31/12/2026");
  await expect(cardOf(page, "ค่าข้าว")).toContainText("฿6,500.00");
  const chipsAfter = await Promise.all(["ค่าข้าว", "ค่าเทอม", "ค่าเดินทาง"].map(async (d) => (await cardOf(page, d).locator("span.num").first().textContent())?.trim()));
  expect(chipsAfter).toEqual(chipsBefore);
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "04-saved-toast-card-due");
  await expect.poll(() => dueDateInState(page, P1)).toBe("2026-12-31");

  // Persists across a reload (the init script does not overwrite an existing key).
  await page.reload();
  await expect(page.getByTestId("month-label")).toBeVisible();
  await expect(cardOf(page, "ค่าข้าว")).toContainText("กำหนด 31/12/2026");
  expect(await dueDateInState(page, P1)).toBe("2026-12-31");
  await shot(page, FLOW, "05-after-reload");

  // Calendar: December has the event on the 31st and November does not have it as unknown.
  await page.goto("/calendar");
  await expect(page.getByTestId("month-label")).toBeVisible();
  const unknownCard = page.locator("div.rounded-xl").filter({ hasText: "ยังไม่ระบุวันครบกำหนด" }).last();
  await expect(unknownCard).not.toContainText("รับคืนจาก เปา");
  await expect(unknownCard).toContainText("รับคืนจาก ต้น");
  await page.getByRole("main").getByRole("button", { name: "เดือนถัดไป" }).click();
  await expect(page.getByTestId("month-label")).toContainText("ธันวาคม");
  const day31 = page.getByRole("button", { name: /^วันที่ 31 มี 2 รายการ/ });
  await expect(day31).toBeVisible(); // #1 (new) and #3 both fall on 31/12
  await day31.click();
  await expect(page.getByText("วันที่ 31/12/2026", { exact: true })).toBeVisible();
  const events = page.locator("div.rounded-xl").filter({ hasText: "วันที่ 31/12/2026" }).last();
  await expect(events.getByText("รับคืนจาก เปา")).toHaveCount(2);
  await expect(events).toContainText("฿6,500.00");
  await expect(events).toContainText("฿3,416.50");
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "06-calendar-december-31");

  // Back on the receivables page: clear the due date; #1 returns to the unknown list.
  await page.goto("/receivables");
  await expect(page.getByTestId("month-label")).toBeVisible();
  const again = await openEdit(page, "ค่าข้าว");
  await expect(again.getByLabel("กำหนดคืน")).toHaveValue("31/12/2026");
  await typeDate(again.getByLabel("กำหนดคืน"), "");
  await again.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(again).toBeHidden();
  await expect(cardOf(page, "ค่าข้าว")).not.toContainText("กำหนด");
  await expect.poll(() => dueDateInState(page, P1)).toBeNull();
  await shot(page, FLOW, "07-due-cleared");
  await page.goto("/calendar");
  await expect(page.getByTestId("month-label")).toBeVisible();
  const unknownAgain = page.locator("div.rounded-xl").filter({ hasText: "ยังไม่ระบุวันครบกำหนด" }).last();
  await expect(unknownAgain).toContainText("รับคืนจาก เปา");
  await page.getByRole("main").getByRole("button", { name: "เดือนถัดไป" }).click();
  await expect(page.getByRole("button", { name: /^วันที่ 31 มี 1 รายการ/ })).toBeVisible();
  await shot(page, FLOW, "08-calendar-after-clear");
  expect(projectName()).toMatch(/desktop|mobile/);
});

test("[M] validation: principal below repaid on #2 and due before lent date keep the modal open with field errors", async ({ page }) => {
  await open(page, "/receivables");

  // #2 is fully repaid (34,600): lowering by one satang is rejected on the amount field.
  const dialog2 = await openEdit(page, "ค่าเทอม");
  await dialog2.getByLabel("ยอดที่ให้ยืม (บาท)").fill("34599.99");
  await dialog2.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog2).toBeVisible();
  await expect(dialog2.getByText("ยอดที่ให้ยืมต้องไม่ต่ำกว่ายอดที่ได้รับคืนแล้ว ฿34,600.00")).toBeVisible();
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "10-principal-below-repaid-error");
  // Nothing was written.
  expect((await storedState(page)).receivables.find((x: { id: string }) => x.id === P2).principalSatang).toBe(sat(34600));
  // Exactly the repaid amount is fine; raising works too.
  await dialog2.getByLabel("ยอดที่ให้ยืม (บาท)").fill("34600");
  await dialog2.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog2).toBeHidden();

  // Due date before the lent date (#1 lent 01/09/2026).
  const dialog1 = await openEdit(page, "ค่าข้าว");
  await typeDate(dialog1.getByLabel("กำหนดคืน"), "31082026");
  await dialog1.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog1).toBeVisible();
  await expect(dialog1.getByText("กำหนดคืนต้องไม่ก่อนวันที่ให้ยืม")).toBeVisible();
  expect(await dueDateInState(page, P1)).toBeNull();
  await noHorizontalOverflow(page);
  await shot(page, FLOW, "11-due-before-lent-error");

  // Fix it: equal to the lent date is accepted.
  await typeDate(dialog1.getByLabel("กำหนดคืน"), "01092026");
  await dialog1.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog1).toBeHidden();
  await expect(cardOf(page, "ค่าข้าว")).toContainText("กำหนด 01/09/2026");

  // Zero and garbage amounts show the amount error and keep the modal open; an invalid date shows the date error.
  const dialog3 = await openEdit(page, "ค่าเดินทาง");
  await dialog3.getByLabel("ยอดที่ให้ยืม (บาท)").fill("0");
  await dialog3.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog3).toBeVisible();
  await expect(dialog3.getByText("จำนวนเงินไม่ถูกต้อง")).toBeVisible();
  await dialog3.getByLabel("ยอดที่ให้ยืม (บาท)").fill("3416.50");
  await typeDate(dialog3.getByLabel("กำหนดคืน"), "31022026");
  await dialog3.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog3).toBeVisible();
  await expect(dialog3.getByText("วันที่กำหนดคืนไม่ถูกต้อง")).toBeVisible();
  await shot(page, FLOW, "12-invalid-date-error");
  await dialog3.getByRole("button", { name: "ยกเลิก", exact: true }).click();
  await expect(dialog3).toBeHidden();
  await expect(cardOf(page, "ค่าเดินทาง")).toContainText("กำหนด 31/12/2026");
  await noHorizontalOverflow(page);
});
