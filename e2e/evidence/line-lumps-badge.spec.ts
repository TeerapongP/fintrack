import { type Locator, type Page } from "@playwright/test";
import { E2E_NOW, openApp } from "../helpers";
import { currentTheme, expect, go, projectName, rgbOf, shot, storedState, test } from "./support";

const FLOW = "line-lumps-badge";
const LONG_NAME = "Supercalifragilisticexpialidocious".repeat(3).slice(0, 90); // 90 chars, no spaces

let minutes = 0;
async function tickClock(page: Page) {
  minutes += 1;
  await page.clock.setFixedTime(new Date(E2E_NOW.getTime() + minutes * 60_000));
}

/** Toasts stack over the cards for a few seconds; wait them out so screenshots show the page itself. */
async function settleToasts(page: Page) {
  await expect(page.getByText(/^(เพิ่มลูกหนี้แล้ว|บันทึกการรับคืนแล้ว|ลบรายการแล้ว|ลบลูกหนี้แล้ว|เอารายการออกแล้ว)$/)).toHaveCount(0, { timeout: 15_000 });
}

/** Adds a receivable straight into the stored state (the add button can be unreachable while a layout defect widens the page). */
async function seedReceivable(page: Page, person: string, description: string, baht: number) {
  await tickClock(page);
  const createdAt = new Date(E2E_NOW.getTime() + minutes * 60_000).toISOString();
  await page.evaluate(([name, desc, satang, at]) => {
    const raw = JSON.parse(localStorage.getItem("fintrack:v1")!);
    raw.state.state.receivables.push({ id: crypto.randomUUID(), person: name, description: desc, principalSatang: satang, lentOn: "2026-11-24", dueDate: null, createdAt: at });
    localStorage.setItem("fintrack:v1", JSON.stringify(raw));
  }, [person, description, baht * 100, createdAt] as const);
  await page.reload();
  await expect(page.getByTestId("month-label")).toBeVisible();
}

async function addReceivable(page: Page, person: string, description: string, baht: string) {
  await tickClock(page);
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).first().click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill(person);
  await add.getByLabel("รายละเอียด").fill(description);
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill(baht);
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add).toBeHidden();
}

/** The receivable card holding this (unique) description. */
const cardOf = (page: Page, description: string) => page.locator("div.rounded-xl").filter({ hasText: description }).last();
const chipOf = (card: Locator) => card.getByText(/^#\d+$/);
const hintOf = (card: Locator) => card.getByText(/ใช้ใน LINE:/);

async function setThemeSafe(page: Page, theme: "light" | "dark") {
  if ((await currentTheme(page)) !== theme) await page.getByRole("button", { name: "สลับธีม" }).dispatchEvent("click");
  await expect.poll(() => currentTheme(page)).toBe(theme);
}

async function noOverflow(page: Page, label: string) {
  await settleToasts(page);
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const wide: string[] = [];
    document.querySelectorAll("main *, header *").forEach((el) => {
      const b = el.getBoundingClientRect();
      if (b.width > 0 && b.right > vw + 0.5) wide.push(`${el.tagName}.${String(el.className).slice(0, 30)} right=${Math.round(b.right)}`);
    });
    return { scroll: document.documentElement.scrollWidth, vw, wide: wide.slice(0, 5) };
  });
  expect.soft(r.scroll, `${label}: scrollWidth ${r.scroll} > viewport ${r.vw}`).toBeLessThanOrEqual(r.vw);
  expect.soft(r.wide, `${label}: elements past the right edge`).toEqual([]);
}

test("[M] receivable lump chip: single, two same-name lumps, repaid, modals, delete, long name", async ({ page }) => {
  test.setTimeout(120_000);
  minutes = 0;
  await openApp(page, "/", { empty: true });
  await go(page, "ลูกหนี้");

  // (a) one person, one lump: no chip, no LINE hint. The name typed with two spaces is stored collapsed.
  await addReceivable(page, "เปา  X", "ค่าข้าว", "6500");
  await addReceivable(page, "บอย", "ค่าน้ำมัน", "400");
  let st = await storedState(page);
  expect(st.receivables.map((r: { person: string }) => r.person)).toEqual(["เปา X", "บอย"]);
  for (const description of ["ค่าข้าว", "ค่าน้ำมัน"]) {
    await expect(chipOf(cardOf(page, description))).toHaveCount(0);
    await expect(hintOf(cardOf(page, description))).toHaveCount(0);
  }
  await expect(page.getByText("ใช้ใน LINE:")).toHaveCount(0);
  await settleToasts(page);
  await shot(page, FLOW, "01-single-lumps-no-chip");
  await noOverflow(page, "a");

  // (b) a second lump of the same name (typed with a double space again) -> #1 / #2 and hints.
  await addReceivable(page, "เปา  X", "ค่าเดินทาง", "3000");
  st = await storedState(page);
  expect(st.receivables.filter((r: { person: string }) => r.person === "เปา X")).toHaveLength(2);
  const one = cardOf(page, "ค่าข้าว");
  const two = cardOf(page, "ค่าเดินทาง");
  await expect(chipOf(one)).toHaveText("#1");
  await expect(chipOf(two)).toHaveText("#2");
  await expect(hintOf(one)).toHaveText("ใช้ใน LINE: เปา X #1 จ่ายหนี้ 150");
  await expect(hintOf(two)).toHaveText("ใช้ใน LINE: เปา X #2 จ่ายหนี้ 150");
  // The single-lump person next to them is untouched.
  await expect(chipOf(cardOf(page, "ค่าน้ำมัน"))).toHaveCount(0);
  await expect(hintOf(cardOf(page, "ค่าน้ำมัน"))).toHaveCount(0);
  await settleToasts(page);
  await shot(page, FLOW, "02-two-lumps-chips-and-hints");
  await noOverflow(page, "b");

  // (c) pay #1 in full: keeps its chip, loses the hint; #2 keeps its hint.
  await one.getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click();
  const repay = page.getByRole("dialog", { name: "รับคืนจาก เปา X #1" });
  await expect(repay).toBeVisible();
  await settleToasts(page);
  await shot(page, FLOW, "03-repay-modal-title-has-number");
  await noOverflow(page, "d1");
  await repay.getByLabel("จำนวนที่ได้รับ (บาท)").fill("6500");
  await repay.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(repay).toBeHidden();
  await expect(cardOf(page, "ค่าข้าว")).toContainText("จ่ายครบแล้ว");
  await expect(chipOf(cardOf(page, "ค่าข้าว"))).toHaveText("#1");
  await expect(hintOf(cardOf(page, "ค่าข้าว"))).toHaveCount(0);
  await expect(chipOf(cardOf(page, "ค่าเดินทาง"))).toHaveText("#2");
  await expect(hintOf(cardOf(page, "ค่าเดินทาง"))).toHaveCount(1);
  await settleToasts(page);
  await shot(page, FLOW, "04-lump1-repaid-keeps-chip-no-hint");
  await noOverflow(page, "c");

  // (d) the modals of the unpaid lump #2.
  await cardOf(page, "ค่าเดินทาง").getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click();
  const repay2 = page.getByRole("dialog", { name: "รับคืนจาก เปา X #2" });
  await expect(repay2).toBeVisible();
  await settleToasts(page);
  await shot(page, FLOW, "05-repay-modal-lump2");
  await repay2.getByRole("button", { name: "ยกเลิก", exact: true }).click();
  await expect(repay2).toBeHidden();

  await cardOf(page, "ค่าเดินทาง").getByRole("button", { name: "ลบ", exact: true }).click();
  const del2 = page.getByRole("dialog", { name: "ลบทั้งที่ยังค้างอยู่" });
  await expect(del2).toContainText("เปา X #2 ยังค้าง ฿3,000.00");
  await settleToasts(page);
  await shot(page, FLOW, "06-delete-confirm-unpaid-lump2");
  await noOverflow(page, "d2");
  await del2.getByRole("button", { name: "ยกเลิก", exact: true }).click();
  await expect(del2).toBeHidden();
  expect((await storedState(page)).receivables).toHaveLength(3);

  // Settled lump #1: the "เอาออก" confirm names it too, then delete it.
  await cardOf(page, "ค่าข้าว").getByRole("button", { name: "เอาออก", exact: true }).click();
  const del1 = page.getByRole("dialog", { name: "เอารายการออก" });
  await expect(del1).toContainText("เปา X #1 จ่ายครบแล้ว");
  await settleToasts(page);
  await shot(page, FLOW, "07-delete-confirm-settled-lump1");
  await noOverflow(page, "d3");

  // (e) delete #1: the remaining lump is the only one of its name, so the chip and hint disappear.
  await del1.getByRole("button", { name: "ลบ", exact: true }).click();
  await expect(del1).toBeHidden();
  await expect(cardOf(page, "ค่าเดินทาง")).toBeVisible();
  await expect(chipOf(cardOf(page, "ค่าเดินทาง"))).toHaveCount(0);
  await expect(hintOf(cardOf(page, "ค่าเดินทาง"))).toHaveCount(0);
  await expect(page.getByText("ใช้ใน LINE:")).toHaveCount(0);
  await settleToasts(page);
  await shot(page, FLOW, "08-after-delete-chip-gone");
  await noOverflow(page, "e");

  // (f) a very long name with no spaces: single, then two lumps (chip + hint on the long name).
  await addReceivable(page, LONG_NAME, "ก้อนยาว1", "100");
  await expect(chipOf(cardOf(page, "ก้อนยาว1"))).toHaveCount(0);
  await settleToasts(page);
  await shot(page, FLOW, "09-long-name-single");
  await noOverflow(page, "f1");
  await seedReceivable(page, LONG_NAME, "ก้อนยาว2", 200);
  await expect(chipOf(cardOf(page, "ก้อนยาว1"))).toHaveText("#1");
  await expect(chipOf(cardOf(page, "ก้อนยาว2"))).toHaveText("#2");
  await expect(hintOf(cardOf(page, "ก้อนยาว2"))).toContainText(`${LONG_NAME} #2 จ่ายหนี้ 150`);
  await settleToasts(page);
  await shot(page, FLOW, "10-long-name-two-lumps");
  await noOverflow(page, "f2");
  // dispatchEvent: while the long name widens the page the button can sit under the fixed nav, where a real click would be intercepted.
  await cardOf(page, "ก้อนยาว2").getByRole("button", { name: "ลบ", exact: true }).dispatchEvent("click");
  await expect(page.getByRole("dialog", { name: "ลบทั้งที่ยังค้างอยู่" })).toContainText(`${LONG_NAME} #2 ยังค้าง`);
  await settleToasts(page);
  await shot(page, FLOW, "11-long-name-delete-confirm");
  await noOverflow(page, "f3");
  await page.getByRole("dialog", { name: "ลบทั้งที่ยังค้างอยู่" }).getByRole("button", { name: "ยกเลิก", exact: true }).dispatchEvent("click");
  await expect(page.getByRole("dialog", { name: "ลบทั้งที่ยังค้างอยู่" })).toBeHidden();

  // Themes: both themes of the two-lump long-name state, and the primary button text colour.
  const start = await currentTheme(page);
  for (const theme of ["light", "dark"] as const) {
    await setThemeSafe(page, theme);
    const primary = cardOf(page, "ก้อนยาว2").getByRole("button", { name: "บันทึกการรับคืน", exact: true });
    const colour = await rgbOf(primary, "color");
    if (theme === "light") expect(colour.rgb, `light theme primary button text (${colour.raw})`).toBe("rgb(255, 255, 255)");
    await settleToasts(page);
  await shot(page, FLOW, "12-themes-two-lumps", theme);
    await noOverflow(page, `theme ${theme}`);
  }
  await setThemeSafe(page, start);
  expect(projectName()).toMatch(/desktop|mobile/);
});
