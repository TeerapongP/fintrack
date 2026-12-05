import { type Locator, type Page } from "@playwright/test";
import type { AppState, Asset, Receivable, ReceivableRepayment, Transaction } from "@/features/finance/domain/types";
import { exportJson } from "@/features/finance/domain/serialization";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { E2E_NOW } from "../helpers";
import { expect, projectName, setTheme, shot, test, type Theme } from "./support";

const FLOW = "modals-tester";
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const tx = (n: number, note: string, amountSatang: number, day: string): Transaction => ({
  id: `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`, type: "expense", amountSatang, occurredAt: `2026-11-${day}T09:30`, categoryId: "food",
  paymentMethod: "เงินสด", note, tags: [], recurrence: "none", recurrenceUntil: null, source: "web",
});

const asset: Asset = {
  id: "a0000000-0000-4000-8000-000000000001", name: "คอนโด", category: "real_estate", valueSatang: 150_000_000, note: "",
  history: [{ month: "2026-11", valueSatang: 150_000_000 }], createdAt: "2026-09-01T03:00:00.000Z", updatedAt: "2026-11-20T03:00:00.000Z",
};

const owed: Receivable = { id: "c0000000-0000-4000-8000-000000000001", person: "เปา", description: "ยืมค่าเทอม", principalSatang: 500_000, lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00.000Z" };
const settled: Receivable = { id: "c0000000-0000-4000-8000-000000000002", person: "ฝน", description: "ค่าข้าว", principalSatang: 100_000, lentOn: "2026-11-02", dueDate: null, createdAt: "2026-11-02T00:00:00.000Z" };
const repaid: ReceivableRepayment = { id: "e0000000-0000-4000-8000-000000000001", receivableId: settled.id, amountSatang: 100_000, receivedOn: "2026-11-10", note: "", voidedAt: null, source: "web" };

function scenario(): AppState {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  return {
    ...base,
    goals: [...base.goals, { id: "90000000-0000-4000-8000-000000000001", name: "เที่ยวญี่ปุ่น", kind: "custom", targetSatang: 5_000_000, sortOrder: base.goals.length }],
    transactions: [tx(1, "ข้าวมันไก่", 10_000, "02"), tx(2, "กาแฟ", 25_050, "03")],
    assets: [asset],
    receivables: [owed, settled],
    receivableRepayments: [repaid],
  };
}

async function seed(page: Page, path: string) {
  await page.context().clock.setFixedTime(E2E_NOW);
  await page.addInitScript(
    ([key, value]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    },
    ["fintrack:v1", JSON.stringify({ state: { state: scenario() }, version: 1 })] as const,
  );
  await page.addInitScript(() => {
    const w = window as unknown as { __cls: number };
    w.__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!entry.hadRecentInput) w.__cls += entry.value;
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      w.__cls = -1;
    }
  });
  await page.goto(path);
  await expect(page.getByTestId("month-label")).toBeVisible();
  await page.waitForTimeout(400);
}

interface ModalCase {
  slug: string;
  path: string;
  dialog: string | RegExp;
  opener: (page: Page) => Locator;
  cancel?: string | null;
  setup?: (page: Page) => Promise<void>;
  prepare?: (page: Page) => Promise<void>;
}

const describeActive = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return "none";
    return `${el.tagName}[${el.getAttribute("aria-label") ?? (el.textContent ?? "").trim().slice(0, 20)}]`;
  });

async function layoutProbe(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector("main")!.getBoundingClientRect();
    return { y: Math.round(window.scrollY * 10) / 10, mainLeft: Math.round(main.left * 10) / 10, mainTop: Math.round((main.top + window.scrollY) * 10) / 10, mainWidth: Math.round(main.width * 10) / 10, clientWidth: document.documentElement.clientWidth, scrollHeight: document.documentElement.scrollHeight, cls: (window as unknown as { __cls: number }).__cls };
  });
}

async function openerHasFocus(page: Page) {
  return page.evaluate(() => document.activeElement?.hasAttribute("data-modal-opener") ?? false);
}

async function open(page: Page, c: ModalCase) {
  const opener = c.opener(page);
  await opener.scrollIntoViewIfNeeded();
  await opener.evaluate((el) => el.setAttribute("data-modal-opener", "1"));
  await opener.click();
  const dialog = page.getByRole("dialog", { name: c.dialog });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function exercise(page: Page, c: ModalCase, theme: Theme) {
  await seed(page, c.path);
  await setTheme(page, theme);
  if (c.setup) await c.setup(page);
  if (c.prepare) await c.prepare(page);
  const before = await (async () => {
    const opener = c.opener(page);
    await opener.scrollIntoViewIfNeeded();
    return layoutProbe(page);
  })();
  const dialog = await open(page, c);
  const afterOpen = await layoutProbe(page);
  const initial = await describeActive(page);
  const inside = await dialog.evaluate((el) => el.contains(document.activeElement));
  console.log(`${c.slug} [${projectName()} ${theme}] initial focus ${initial}; scrollY ${before.y} -> ${afterOpen.y}; main left/width ${before.mainLeft}/${before.mainWidth} -> ${afterOpen.mainLeft}/${afterOpen.mainWidth}; clientWidth ${before.clientWidth} -> ${afterOpen.clientWidth}`);
  expect(inside, "initial focus is inside the dialog").toBe(true);
  expect(initial).not.toMatch(/^(BODY|none)/);
  expect(afterOpen.y, "page does not scroll when the dialog opens").toBe(before.y);
  expect(afterOpen.mainLeft, "no horizontal layout shift on open").toBe(before.mainLeft);
  expect(afterOpen.mainWidth, "no width shift on open").toBe(before.mainWidth);
  expect(afterOpen.mainTop, "no vertical layout shift on open").toBe(before.mainTop);
  const box = (await dialog.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  await shot(page, FLOW, c.slug, theme);

  const focusables = await dialog.locator(FOCUSABLE).count();
  const presses = Math.min(focusables + 3, 40);
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((el) => el.contains(document.activeElement)), `Tab ${i + 1}/${presses} stays inside`).toBe(true);
  }
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await dialog.evaluate((el) => el.contains(document.activeElement)), `Shift+Tab ${i + 1}/${presses} stays inside`).toBe(true);
  }

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await openerHasFocus(page), `${c.slug}: focus returns to the opener after Escape`).toBe(true);
  const afterEscape = await layoutProbe(page);
  expect(afterEscape.y, "scroll position after Escape").toBe(before.y);
  expect(afterEscape.mainLeft).toBe(before.mainLeft);
  expect(afterEscape.mainWidth).toBe(before.mainWidth);
  expect(afterEscape.mainTop).toBe(before.mainTop);

  await open(page, c);
  const xButton = dialog.getByRole("button", { name: "ปิด", exact: true });
  await xButton.click();
  await expect(dialog).toBeHidden();
  expect(await openerHasFocus(page), `${c.slug}: focus returns to the opener after the close button`).toBe(true);

  if (c.cancel !== null) {
    await open(page, c);
    await dialog.getByRole("button", { name: c.cancel ?? "ยกเลิก", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await openerHasFocus(page), `${c.slug}: focus returns to the opener after cancel`).toBe(true);
  }

  await open(page, c);
  await page.mouse.click(4, 4);
  await expect(dialog).toBeHidden();
  expect(await openerHasFocus(page), `${c.slug}: focus returns to the opener after a backdrop click`).toBe(true);
  const final = await layoutProbe(page);
  console.log(`${c.slug} [${projectName()} ${theme}] focusables ${focusables}, final scrollY ${final.y}, CLS ${final.cls.toFixed(4)}, scrollHeight ${before.scrollHeight} -> ${final.scrollHeight}`);
  expect(final.y, "scroll position after all closes").toBe(before.y);
  expect(final.scrollHeight, "document height unchanged").toBe(before.scrollHeight);
  expect(final.cls - before.cls, "layout-shift score during open and close").toBeLessThan(0.01);
}

const byName = (name: string | RegExp, exact = false) => (page: Page) => page.getByRole("button", { name, exact }).first();

const payFirstDebt = async (page: Page) => {
  await page.getByRole("button", { name: "Mark as Paid" }).first().click();
  await page.getByRole("dialog", { name: "ยืนยันการชำระ" }).getByRole("button", { name: "ยืนยันชำระ" }).click();
  await expect(page.getByRole("button", { name: /Undo/ }).first()).toBeVisible();
};

const planner = async (page: Page) => {
  await page.getByLabel(/^เงินเดือนเพิ่ม\/ลด/).fill("1000");
};

const CASES: ModalCase[] = [
  { slug: "tx-add", path: "/transactions", dialog: "เพิ่มรายการ", opener: byName("เพิ่มรายการ", true) },
  { slug: "tx-edit", path: "/transactions", dialog: "แก้ไขรายการ", opener: byName("แก้ไข", true) },
  { slug: "tx-delete", path: "/transactions", dialog: "ลบรายการ", opener: byName("ลบ", true) },
  { slug: "tx-bulk-delete", path: "/transactions", dialog: "ลบ 1 รายการ", opener: byName("ลบที่เลือก"), prepare: async (page) => { await page.getByRole("checkbox", { name: /^เลือกรายการ .* กาแฟ/ }).check(); } },
  { slug: "nw-add", path: "/net-worth", dialog: "เพิ่มสินทรัพย์", opener: byName("เพิ่มสินทรัพย์", true) },
  { slug: "nw-edit", path: "/net-worth", dialog: "แก้ไขสินทรัพย์", opener: byName("แก้ไขสินทรัพย์ คอนโด", true) },
  { slug: "nw-delete", path: "/net-worth", dialog: "ลบสินทรัพย์", opener: byName("ลบสินทรัพย์ คอนโด", true) },
  { slug: "debt-add", path: "/debts", dialog: "เพิ่มหนี้", opener: byName("เพิ่มหนี้", true) },
  { slug: "debt-edit", path: "/debts", dialog: "แก้ไขหนี้", opener: byName("แก้ไขหนี้", true) },
  { slug: "debt-delete", path: "/debts", dialog: "ลบรายการหนี้", opener: byName("ลบหนี้", true) },
  { slug: "debt-pay", path: "/debts", dialog: "ยืนยันการชำระ", opener: byName("Mark as Paid", true) },
  { slug: "debt-payoff", path: "/debts", dialog: "ปิดหนี้ก่อนกำหนด", opener: byName("Pay Off", true) },
  { slug: "debt-partial", path: "/debts", dialog: "ชำระบางส่วน", opener: byName("ชำระบางส่วน", true) },
  { slug: "debt-history", path: "/debts", dialog: /^ประวัติการชำระ/, opener: byName("ประวัติ"), cancel: null },
  { slug: "debt-undo", path: "/debts", dialog: "ยกเลิกการชำระ", opener: byName(/Undo/), setup: payFirstDebt },
  { slug: "goal-add", path: "/goals", dialog: "เพิ่มเป้าหมาย", opener: byName("เพิ่มเป้าหมาย", true) },
  { slug: "goal-delete", path: "/goals", dialog: "ลบเป้าหมาย", opener: byName("ลบเป้าหมาย", true) },
  { slug: "recv-add", path: "/receivables", dialog: "เพิ่มลูกหนี้", opener: byName("เพิ่ม", true) },
  { slug: "recv-edit", path: "/receivables", dialog: /^แก้ไขลูกหนี้/, opener: byName("แก้ไขลูกหนี้", true) },
  { slug: "recv-receive", path: "/receivables", dialog: /^รับคืนจาก/, opener: byName(/^บันทึกการรับ/) },
  { slug: "recv-delete-owed", path: "/receivables", dialog: "ลบทั้งที่ยังค้างอยู่", opener: byName("ลบ", true) },
  { slug: "recv-remove-settled", path: "/receivables", dialog: "เอารายการออก", opener: byName("เอาออก", true) },
  { slug: "settings-add-budget", path: "/settings", dialog: "เพิ่มรายการงบประมาณ", opener: byName("เพิ่มรายการ", true) },
  { slug: "settings-remove-budget", path: "/settings", dialog: "ลบรายการงบประมาณ", opener: byName(/^ลบ /) },
  { slug: "settings-reset", path: "/settings", dialog: "รีเซ็ตข้อมูล", opener: byName("รีเซ็ตข้อมูล", true) },
  { slug: "planner-confirm", path: "/planner", dialog: "ยืนยันใช้สถานการณ์นี้จริง?", opener: byName("ยืนยันใช้จริง", true), prepare: planner },
];

for (const theme of ["light", "dark"] as Theme[]) {
  for (const c of CASES) {
    test(`[M] modal ${c.slug}: focus, trap, close paths, scroll and layout in ${theme}`, async ({ page }) => {
      test.setTimeout(60_000);
      await exercise(page, c, theme);
    });
  }
}

for (const label of ["นำเข้า JSON", "กู้คืนข้อมูล"]) {
  test(`[M] settings import confirm from "${label}": focus returns to the opener`, async ({ page }) => {
    await seed(page, "/settings");
    await setTheme(page, "light");
    const opener = page.getByRole("button", { name: label, exact: true });
    await opener.scrollIntoViewIfNeeded();
    await opener.evaluate((el) => el.setAttribute("data-modal-opener", "1"));
    const before = await layoutProbe(page);
    const chooser = page.waitForEvent("filechooser");
    await opener.click();
    await (await chooser).setFiles({ name: "backup.json", mimeType: "application/json", buffer: Buffer.from(exportJson(scenario())) });
    const dialog = page.getByRole("dialog", { name: "แทนที่ข้อมูลทั้งหมด" });
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await shot(page, FLOW, `settings-import-${label === "นำเข้า JSON" ? "import" : "restore"}`, "light");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    const focus = await describeActive(page);
    console.log(`import confirm via ${label} [${projectName()}]: focus after Escape ${focus}, openerHasFocus ${await openerHasFocus(page)}`);
    expect(await openerHasFocus(page), "focus returns to the button that opened the file picker").toBe(true);
    const after = await layoutProbe(page);
    expect(after.y).toBe(before.y);
    expect(after.mainWidth).toBe(before.mainWidth);
  });
}

test("[M] saving an add dialog returns focus to its opener", async ({ page }) => {
  await seed(page, "/goals");
  const opener = page.getByRole("button", { name: "เพิ่มเป้าหมาย", exact: true });
  await opener.evaluate((el) => el.setAttribute("data-modal-opener", "1"));
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "เพิ่มเป้าหมาย" });
  await dialog.getByLabel("ชื่อเป้าหมาย").fill("รถใหม่");
  await dialog.getByLabel("จำนวนเงินเป้าหมาย (บาท)").fill("1000");
  await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("รถใหม่")).toBeVisible();
  console.log(`focus after saving goal [${projectName()}]: ${await describeActive(page)}`);
  expect(await openerHasFocus(page)).toBe(true);

  await page.goto("/transactions");
  await expect(page.getByTestId("month-label")).toBeVisible();
  const add = page.getByRole("button", { name: "เพิ่มรายการ", exact: true });
  await add.evaluate((el) => el.setAttribute("data-modal-opener", "1"));
  await add.click();
  const txDialog = page.getByRole("dialog", { name: "เพิ่มรายการ" });
  await txDialog.getByLabel("จำนวนเงิน (บาท)").fill("12.34");
  await txDialog.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(txDialog).toBeHidden();
  console.log(`focus after saving transaction [${projectName()}]: ${await describeActive(page)}`);
  expect(await openerHasFocus(page)).toBe(true);
});

const CONFIRM_ACCEPTED: { slug: string; path: string; dialog: string; opener: (page: Page) => Locator; confirm: string }[] = [
  { slug: "tx-delete", path: "/transactions", dialog: "ลบรายการ", opener: byName("ลบ", true), confirm: "ลบ" },
  { slug: "nw-delete", path: "/net-worth", dialog: "ลบสินทรัพย์", opener: byName("ลบสินทรัพย์ คอนโด", true), confirm: "ลบ" },
  { slug: "goal-delete", path: "/goals", dialog: "ลบเป้าหมาย", opener: byName("ลบเป้าหมาย", true), confirm: "ลบ" },
  { slug: "recv-delete", path: "/receivables", dialog: "ลบทั้งที่ยังค้างอยู่", opener: byName("ลบ", true), confirm: "ลบ" },
];

for (const c of CONFIRM_ACCEPTED) {
  test(`[M] confirming ${c.slug} removes the opener; focus after confirm is reported, page stays usable`, async ({ page }) => {
    await seed(page, c.path);
    await c.opener(page).scrollIntoViewIfNeeded();
    const before = await layoutProbe(page);
    await c.opener(page).click();
    const dialog = page.getByRole("dialog", { name: c.dialog });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: c.confirm, exact: true }).click();
    await expect(dialog).toBeHidden();
    const focus = await describeActive(page);
    const after = await layoutProbe(page);
    console.log(`confirm ${c.slug} [${projectName()}]: focus after ${focus}; scrollY ${before.y} -> ${after.y}`);
    const maxScroll = Math.max(0, after.scrollHeight - (page.viewportSize()?.height ?? 0));
    expect(after.y, "scroll position kept, or clamped to the shorter page").toBe(Math.min(before.y, maxScroll));
    await page.keyboard.press("Tab");
    console.log(`  first Tab after confirm lands on ${await describeActive(page)}`);
  });
}

test("[M] two dialogs in a row restore focus to the right opener each time and do not leak focus traps", async ({ page }) => {
  await seed(page, "/debts");
  const first = page.getByRole("button", { name: "เพิ่มหนี้", exact: true });
  const second = page.getByRole("button", { name: "แก้ไขหนี้", exact: true }).first();
  for (const [opener, title] of [[first, "เพิ่มหนี้"], [second, "แก้ไขหนี้"], [first, "เพิ่มหนี้"]] as const) {
    await opener.evaluate((el) => el.setAttribute("data-modal-opener", "1"));
    await opener.click();
    const dialog = page.getByRole("dialog", { name: title });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await openerHasFocus(page), `focus back on ${title} opener`).toBe(true);
    await opener.evaluate((el) => el.removeAttribute("data-modal-opener"));
  }
  await page.keyboard.press("Tab");
  expect(await describeActive(page)).not.toMatch(/^BODY/);
});
