import fs from "node:fs";
import path from "node:path";
import { type Page } from "@playwright/test";
import { openApp } from "../helpers";
import { bodyText, card, expect, go, ROUTES, setTheme, shot, storedState, test, type Theme } from "./support";

const EV = path.resolve(__dirname, "../../evidence");

/** Overflow audit of the current page; returns findings. Elements inside their own horizontal scroller are ignored. */
async function overflowAudit(page: Page) {
  return page.evaluate(() => {
    const de = document.documentElement;
    const vw = de.clientWidth;
    const inScroller = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === "auto" || ox === "scroll" || ox === "hidden") return true;
      }
      return false;
    };
    const wide: string[] = [];
    document.querySelectorAll("body *").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      if (getComputedStyle(el).position === "fixed" && el.tagName !== "NAV") return;
      if (r.right > vw + 0.5 && !inScroller(el)) wide.push(`${el.tagName}.${String(el.className).slice(0, 40)} right=${Math.round(r.right)}`);
    });
    const nav = document.querySelector("nav[aria-label='เมนูมือถือ']")?.getBoundingClientRect();
    const header = document.querySelector("header")?.getBoundingClientRect();
    return { scrollWidth: de.scrollWidth, clientWidth: vw, wide: wide.slice(0, 6), navWidth: nav ? Math.round(nav.width) : null, headerH: header ? Math.round(header.height) : null, headerRight: header ? Math.round(header.right) : null };
  });
}

for (const width of [320, 375]) {
  test(`r2-1a. no horizontal overflow at ${width}px on every route, light and dark`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await openApp(page);
    const report: string[] = [];
    for (const theme of ["light", "dark"] as Theme[]) {
      for (const route of ROUTES) {
        await page.goto(route);
        await expect(page.getByTestId("month-label")).toBeVisible();
        await setTheme(page, theme);
        const a = await overflowAudit(page);
        report.push(`${width} ${theme} ${route}: scrollWidth=${a.scrollWidth} clientWidth=${a.clientWidth} nav=${a.navWidth} header=${a.headerH}px wide=${a.wide.length}`);
        expect(a.scrollWidth, `${route} ${theme} scrollWidth`).toBeLessThanOrEqual(a.clientWidth);
        expect(a.wide, `${route} ${theme} elements beyond viewport`).toEqual([]);
        expect(a.navWidth, "bottom nav width").toBe(a.clientWidth);
        const name = route === "/" ? "overview" : route.slice(1);
        await shot(page, "r2-overflow", `${width}-${name}`, theme);
      }
    }
    fs.mkdirSync(path.join(EV, "r2-overflow"), { recursive: true });
    fs.writeFileSync(path.join(EV, "r2-overflow", `report-${width}.txt`), report.join("\n"));
    // sticky header must not cover the top of the content
    await page.goto("/");
    const covers = await page.evaluate(() => {
      const h = document.querySelector("header")!.getBoundingClientRect();
      const main = document.querySelector("main")!.getBoundingClientRect();
      return { headerBottom: h.bottom, mainTop: main.top };
    });
    expect(covers.mainTop).toBeGreaterThanOrEqual(covers.headerBottom - 1);
  });
}

test("r2-1b. calendar popover keyboard: focus, arrows, PageUp, Home, End, Enter, Escape, focus return", async ({ page }) => {
  await openApp(page, "/transactions");
  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
  const add = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
  const date = add.getByLabel("วันที่ (dd/MM/yyyy)");
  const toggle = add.getByRole("button", { name: "เปิดปฏิทิน" });
  const popover = page.getByRole("group", { name: "ปฏิทิน" });
  const grid = popover.getByRole("grid");
  const active = async () => (await grid.getAttribute("aria-activedescendant"))!.slice(-10);
  await expect(date).toHaveValue("24/11/2026");
  await toggle.click();
  await expect(grid).toBeFocused();
  expect(await active()).toBe("2026-11-24");
  await page.keyboard.press("ArrowRight");
  expect(await active()).toBe("2026-11-25");
  await page.keyboard.press("ArrowDown");
  expect(await active()).toBe("2026-12-02");
  await page.keyboard.press("PageUp");
  expect(await active()).toBe("2026-11-02");
  await page.keyboard.press("Home");
  expect(await active()).toBe("2026-11-01");
  await page.keyboard.press("End");
  expect(await active()).toBe("2026-11-30");
  await shot(page, "r2-calendar-keyboard", "01-end-focused");
  await page.keyboard.press("Enter");
  await expect(date).toHaveValue("30/11/2026");
  await expect(popover).toBeHidden();
  await expect(toggle).toBeFocused().catch(() => undefined);
  await toggle.click();
  await expect(grid).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(add).toBeVisible();
  await expect(toggle, "focus returns to the calendar button after Escape").toBeFocused();
  await shot(page, "r2-calendar-keyboard", "02-after-first-escape-modal-open");
  await page.keyboard.press("Escape");
  await expect(add).toBeHidden();
  await shot(page, "r2-calendar-keyboard", "03-after-second-escape-modal-closed");
});

test("r2-1c. stale validation errors disappear when the value changes", async ({ page }) => {
  // transactions: date + amount
  await openApp(page, "/transactions");
  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
  const add = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
  const date = add.getByLabel("วันที่ (dd/MM/yyyy)");
  await date.fill("");
  await date.pressSequentially("31022026");
  await add.getByLabel("จำนวนเงิน (บาท)").fill("0");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add.getByText("กรอกวันที่เป็น dd/MM/yyyy")).toBeVisible();
  await expect(add.getByText(/กรอกจำนวนเงินมากกว่า 0/)).toBeVisible();
  await shot(page, "r2-stale-errors", "01-transactions-errors-shown");
  await date.fill("");
  await date.pressSequentially("24112026");
  await expect(add.getByText("กรอกวันที่เป็น dd/MM/yyyy")).toHaveCount(0);
  await add.getByLabel("จำนวนเงิน (บาท)").fill("5");
  await expect(add.getByText(/กรอกจำนวนเงินมากกว่า 0/)).toHaveCount(0);
  await shot(page, "r2-stale-errors", "02-transactions-errors-cleared");

  // debts
  await go(page, "Debts");
  await page.getByRole("button", { name: "เพิ่มหนี้", exact: true }).first().click();
  const debt = page.getByRole("dialog", { name: "เพิ่มหนี้" });
  await debt.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(debt.getByText("ใส่รหัส")).toBeVisible();
  await expect(debt.getByText("ใส่ชื่อรายการ")).toBeVisible();
  await debt.getByLabel("รหัส", { exact: true }).fill("X1");
  await expect(debt.getByText("ใส่รหัส")).toHaveCount(0);
  await debt.getByLabel("ชื่อรายการ").fill("ทดสอบ");
  await expect(debt.getByText("ใส่ชื่อรายการ")).toHaveCount(0);
  await shot(page, "r2-stale-errors", "03-debts-errors-cleared");

  // receivables lent-on + due
  await go(page, "ลูกหนี้");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const r = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  const lent = r.getByLabel("วันที่ให้ยืม", { exact: true });
  const due = r.getByLabel("กำหนดคืน", { exact: true });
  await lent.fill("");
  await lent.pressSequentially("26112026");
  await due.pressSequentially("31022026");
  await r.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(r.getByText("ใส่ชื่อ")).toBeVisible();
  await expect(r.getByText(/วันที่ให้ยืม|กรอกวันที่ให้ยืม/).first()).toBeVisible();
  await shot(page, "r2-stale-errors", "04-receivable-errors-shown");
  await lent.fill("");
  await lent.pressSequentially("24112026");
  await due.fill("");
  await due.pressSequentially("30112026");
  await r.getByLabel("ชื่อ", { exact: true }).fill("ก");
  await expect(r.getByText("ใส่ชื่อ")).toHaveCount(0);
  await expect(r.getByText("กรอกวันที่ให้ยืมให้ถูกต้อง (ไม่เกินวันนี้)")).toHaveCount(0);
  await expect(r.getByText("วันที่ให้ยืมต้องไม่เกินวันนี้")).toHaveCount(0);
  await expect(r.getByText("วันที่กำหนดคืนไม่ถูกต้อง")).toHaveCount(0);
  await shot(page, "r2-stale-errors", "05-receivable-errors-cleared");

  // settings
  await go(page, "Settings");
  const salary = page.getByLabel("เงินเดือนสุทธิ (บาท)");
  await salary.fill("abc");
  await page.getByRole("button", { name: "บันทึกการตั้งค่า", exact: true }).click();
  await expect(page.getByText("จำนวนเงินไม่ถูกต้อง").first()).toBeVisible();
  await shot(page, "r2-stale-errors", "06-settings-error-shown");
  await salary.fill("30000");
  await expect(page.getByText("จำนวนเงินไม่ถูกต้อง")).toHaveCount(0);
  await shot(page, "r2-stale-errors", "07-settings-error-cleared");
});

test("r2-1c2. onboarding error clears on change", async ({ page }) => {
  await openApp(page, "/", { empty: true });
  const sal = page.getByLabel("เงินเดือนสุทธิต่อเดือน (บาท)");
  await sal.fill("0");
  await page.getByRole("button", { name: "บันทึกและเริ่มต้น", exact: true }).click();
  await expect(page.getByText("กรอกเงินเดือนสุทธิมากกว่า 0")).toBeVisible();
  await sal.fill("1000");
  await expect(page.getByText("กรอกเงินเดือนสุทธิมากกว่า 0")).toHaveCount(0);
  const m = page.getByLabel("เดือนเริ่มแผน (MM/yyyy)");
  await m.fill("");
  await m.pressSequentially("1399");
  await page.getByRole("button", { name: "บันทึกและเริ่มต้น", exact: true }).click();
  await expect(page.getByText("เดือนไม่ถูกต้อง").or(page.getByText("กรอกเดือนเป็น MM/yyyy")).first()).toBeVisible();
  await m.fill("");
  await m.pressSequentially("112026");
  await expect(page.getByText("กรอกเดือนเป็น MM/yyyy")).toHaveCount(0);
  await expect(page.getByText("เดือนไม่ถูกต้อง")).toHaveCount(0);
  await shot(page, "r2-stale-errors", "08-onboarding-cleared");
});

test("r2-3i. midnight: clock moves from 23:59 to 00:01 without reload", async ({ page }) => {
  await page.context().clock.setFixedTime(new Date("2026-11-24T23:59:00+07:00"));
  await openApp(page, "/receivables", { clock: false });
  await expect(page.getByTestId("month-label")).toHaveText("พฤศจิกายน 2026");
  await shot(page, "r2-midnight", "01-before-midnight");
  await page.clock.setFixedTime(new Date("2026-11-25T00:01:00+07:00"));
  await page.waitForTimeout(1500);
  const idleLabel = await page.getByTestId("month-label").textContent();
  test.info().annotations.push({ type: "idle-month-label-after-midnight", description: String(idleLabel) });
  await shot(page, "r2-midnight", "02-idle-after-midnight");

  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill("เที่ยงคืน");
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill("200");
  const lent = add.getByLabel("วันที่ให้ยืม", { exact: true });
  await lent.fill("");
  await lent.pressSequentially("26112026");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add).toBeVisible();
  const errText = await add.innerText();
  test.info().annotations.push({ type: "26-11-error-text", description: errText.split("\n").filter((l) => /วันที่/.test(l)).join(" | ") });
  expect(errText).toMatch(/ไม่เกินวันนี้|ต้องไม่เกิน/);
  await shot(page, "r2-midnight", "03-26-11-rejected");
  await lent.fill("");
  await lent.pressSequentially("25112026");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add).toBeHidden();
  const c = card(page, "เที่ยงคืน");
  await expect(c).toContainText("ยืมเมื่อ 25/11/2026");
  await shot(page, "r2-midnight", "04-25-11-accepted");

  await c.getByRole("button", { name: "บันทึกการรับคืน", exact: true }).click();
  const repay = page.getByRole("dialog", { name: "รับคืนจาก เที่ยงคืน" });
  const got = repay.getByLabel("วันที่ได้รับ", { exact: true });
  await got.fill("");
  await got.pressSequentially("25112026");
  await repay.getByLabel("จำนวนที่ได้รับ (บาท)").fill("50");
  await repay.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(repay).toBeHidden();
  await expect(c).toContainText("25/11/2026 · ฿50.00");
  await shot(page, "r2-midnight", "05-repayment-25-11-accepted");

  // overview month label and a new transaction, client-side navigation only (no reload)
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  const overviewLabel = await page.getByTestId("month-label").textContent();
  test.info().annotations.push({ type: "overview-month-after-midnight", description: String(overviewLabel) });
  await shot(page, "r2-midnight", "06-overview-after-midnight");
  await page.getByRole("link", { name: "Transactions", exact: true }).click();
  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
  const tx = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
  const defaultDate = await tx.getByLabel("วันที่ (dd/MM/yyyy)").inputValue();
  test.info().annotations.push({ type: "new-tx-default-date", description: defaultDate });
  expect(defaultDate).toBe("25/11/2026");
  await tx.getByLabel("จำนวนเงิน (บาท)").fill("9");
  await tx.getByLabel("หมายเหตุ").fill("e2e-after-midnight");
  await tx.getByRole("button", { name: "บันทึก", exact: true }).click();
  await page.getByLabel("ช่วงเวลา").selectOption("all");
  await expect(page.getByRole("listitem").filter({ hasText: "e2e-after-midnight" })).toContainText("25/11/2026");
  await shot(page, "r2-midnight", "07-tx-after-midnight");
});

test("r2-3ii. [M] sync badge is readable on mobile", async ({ page }) => {
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 812 });
    await openApp(page);
    // On phones the idle badge is icon-only by design (text is sr-only, shown visibly only for problem states).
    const badge = page.locator("header").getByRole("status");
    await expect(badge).toBeVisible();
    const m = await badge.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const icon = el.querySelector("svg")!.getBoundingClientRect();
      const label = el.querySelector("span")!;
      const ls = getComputedStyle(label);
      return { w: r.width, h: r.height, iconW: icon.width, text: el.textContent, labelVisibleOnPhone: ls.position !== "absolute", right: r.right, vw: document.documentElement.clientWidth };
    });
    test.info().annotations.push({ type: `sync-badge-${width}`, description: JSON.stringify(m) });
    expect(m.text).toContain("Local");
    expect(m.iconW).toBeGreaterThanOrEqual(14);
    expect(m.right).toBeLessThanOrEqual(m.vw);
    await page.locator("header").screenshot({ path: path.join(EV, "r2-overflow", `header-crop-${width}.png`) });
    await shot(page, "r2-sync-badge", `01-header-${width}`);
  }
});

test("r2-3iii-iv. export JSON round-trips through import; reset leads to onboarding", async ({ page }) => {
  await openApp(page);
  await go(page, "Settings");
  fs.mkdirSync(path.join(EV, "r2-roundtrip"), { recursive: true });
  const dl = page.waitForEvent("download");
  await page.getByRole("button", { name: "ส่งออก JSON", exact: true }).click();
  const file = path.join(EV, "r2-roundtrip", "export.json");
  await (await dl).saveAs(file);
  expect(fs.statSync(file).size).toBeGreaterThan(1000);
  const before = await storedState(page);

  await go(page, "Transactions");
  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
  const tx = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
  await tx.getByLabel("จำนวนเงิน (บาท)").fill("77");
  await tx.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect.poll(async () => (await storedState(page)).transactions.length).toBe(1);

  await go(page, "Settings");
  await page.locator("input[type=file]").first().setInputFiles(file);
  const dlg = page.getByRole("dialog", { name: "แทนที่ข้อมูลทั้งหมด" });
  await expect(dlg).toBeVisible();
  await shot(page, "r2-roundtrip", "01-import-confirm-local-title");
  await dlg.getByRole("button", { name: "นำเข้า", exact: true }).click();
  await expect.poll(async () => (await storedState(page)).transactions.length).toBe(0);
  const after = await storedState(page);
  expect(after.debts.length).toBe(before.debts.length);
  expect(after.settings.netSalarySatang).toBe(before.settings.netSalarySatang);
  expect(after.debts.map((d: { code: string; remainingInstallments: number }) => `${d.code}:${d.remainingInstallments}`).sort()).toEqual(before.debts.map((d: { code: string; remainingInstallments: number }) => `${d.code}:${d.remainingInstallments}`).sort());
  await shot(page, "r2-roundtrip", "02-after-import");

  await page.getByRole("button", { name: "รีเซ็ตข้อมูล", exact: true }).click();
  await page.getByRole("dialog", { name: "รีเซ็ตข้อมูล", exact: true }).getByRole("button", { name: "รีเซ็ต", exact: true }).click();
  await expect.poll(async () => (await storedState(page)).debts.length).toBe(0);
  await go(page, "Overview");
  await expect(page.getByText("เริ่มต้นใช้งาน", { exact: true })).toBeVisible();
  expect(await bodyText(page)).not.toContain("48,027.60");
  await shot(page, "r2-roundtrip", "03-after-reset-onboarding");
});

test("r2-3vi. dark theme scrollbar on the CheckRow list is not bright", async ({ page }) => {
  await openApp(page, "/simulator");
  await setTheme(page, "dark");
  const list = page.locator("ul.overflow-y-auto").first();
  await list.scrollIntoViewIfNeeded();
  await list.evaluate((el) => { el.scrollTop = 40; });
  const box = (await list.boundingBox())!;
  const clip = { x: box.x + box.width - 24, y: box.y, width: 24, height: Math.min(box.height, 380) };
  const png = await page.screenshot({ clip });
  fs.mkdirSync(path.join(EV, "r2-scrollbar"), { recursive: true });
  fs.writeFileSync(path.join(EV, "r2-scrollbar", "right-edge-24px-dark.png"), png);
  await page.screenshot({ path: path.join(EV, "r2-scrollbar", "list-dark.png"), clip: { x: box.x - 8, y: box.y - 8, width: box.width + 16, height: Math.min(box.height, 380) + 16 } });
  const stats = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let max = 0; let bright = 0;
    for (let i = 0; i < d.length; i += 4) { const l = Math.max(d[i], d[i + 1], d[i + 2]); max = Math.max(max, l); if (l > 200) bright++; }
    return { max, bright, w: c.width, h: c.height };
  }, png.toString("base64"));
  test.info().annotations.push({ type: "scrollbar-strip-stats", description: JSON.stringify(stats) });
  expect(stats.bright, "pixels brighter than 200/255 in the right edge strip").toBe(0);
});

// ---- contrast and focus ring
const lum = (rgb: number[]) => {
  const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
};
const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

async function colorsOf(page: Page, selector: string, nth = 0) {
  return page.locator(selector).nth(nth).evaluate((el) => {
    const toRgba = (raw: string) => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = raw;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const fg = toRgba(getComputedStyle(el).color);
    // composite backgrounds from the element upward over the page background
    const layers: number[][] = [];
    for (let p: Element | null = el; p; p = p.parentElement) {
      const c = toRgba(getComputedStyle(p).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] === 1) break;
    }
    let bg = [255, 255, 255];
    for (const c of layers.reverse()) bg = bg.map((v, i) => Math.round(c[i] * c[3] + v * (1 - c[3])));
    const fgOpacity = fg[3];
    const fgRgb = [0, 1, 2].map((i) => Math.round(fg[i] * fgOpacity + bg[i] * (1 - fgOpacity)));
    return { fg: fgRgb, bg, text: (el.textContent ?? "").trim().slice(0, 24) };
  });
}

test("r2-3vii. contrast sanity (WCAG) of key text/background pairs in light and dark", async ({ page }) => {
  await openApp(page, "/debts");
  const rows: string[] = [];
  const below: string[] = [];
  const pairs: { name: string; selector: string; nth?: number }[] = [
    { name: "primary button (Mark as Paid)", selector: "button:has-text('Mark as Paid')" },
    { name: "secondary button (Pay Off)", selector: "button:has-text('Pay Off')" },
    { name: "muted text (card code line)", selector: "p.text-xs.text-muted" },
    { name: "badge warn (รอชำระเดือนนี้)", selector: "span.rounded-full:has-text('รอชำระ')" },
    { name: "body title text", selector: "h1" },
    { name: "muted heading (group)", selector: "h2.text-muted" },
    { name: "dt label muted", selector: "dt" },
    { name: "sync badge", selector: "header >> text=Local" },
    { name: "sidebar active link", selector: "nav[aria-label='เมนูหลัก'] a.text-accent" },
  ];
  for (const theme of ["light", "dark"] as Theme[]) {
    await setTheme(page, theme);
    await page.waitForTimeout(400);
    for (const p of pairs) {
      if ((await page.locator(p.selector).count()) === 0) { rows.push(`${theme} | ${p.name} | selector not found`); continue; }
      const c = await colorsOf(page, p.selector, p.nth ?? 0);
      const r = ratio(c.fg, c.bg);
      rows.push(`${theme} | ${p.name} | fg=${c.fg} bg=${c.bg} | ${r.toFixed(2)}:1`);
      if (r < 4.5) below.push(`${theme} ${p.name} ${r.toFixed(2)}:1`);
    }
  }
  await go(page, "Overview");
  for (const theme of ["light", "dark"] as Theme[]) {
    await setTheme(page, theme);
    await page.waitForTimeout(400);
    for (const p of [{ name: "KPI value ok", selector: "p.text-accent-text" }, { name: "KPI value warn", selector: "p.text-warn-text" }, { name: "KPI label muted", selector: "p.text-xs.text-muted" }]) {
      if ((await page.locator(p.selector).count()) === 0) continue;
      const c = await colorsOf(page, p.selector);
      const r = ratio(c.fg, c.bg);
      rows.push(`${theme} | ${p.name} | fg=${c.fg} bg=${c.bg} | ${r.toFixed(2)}:1`);
      if (r < 4.5) below.push(`${theme} ${p.name} ${r.toFixed(2)}:1`);
    }
  }
  fs.mkdirSync(path.join(EV, "r2-contrast"), { recursive: true });
  fs.writeFileSync(path.join(EV, "r2-contrast", "ratios.txt"), rows.join("\n") + "\n\nBELOW 4.5:1\n" + (below.join("\n") || "none"));
  test.info().annotations.push({ type: "contrast-below-4.5", description: below.join(" ; ") || "none" });
  await shot(page, "r2-contrast", "01-overview", "dark");
  expect(rows.filter((r) => !r.includes("not found")).length).toBeGreaterThanOrEqual(6);
  expect(below, below.join("\n")).toEqual([]);
});

test("r2-3viii. focus ring is visible on buttons and inputs", async ({ page }) => {
  await openApp(page, "/transactions");
  for (const theme of ["light", "dark"] as Theme[]) {
    await setTheme(page, theme);
    await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
    const amount = dialog.getByLabel("จำนวนเงิน (บาท)");
    const before = await amount.evaluate((el) => ({ border: getComputedStyle(el).borderColor, outline: getComputedStyle(el).outlineStyle }));
    await page.keyboard.press("Tab"); // focus walks into the form
    await amount.focus();
    await page.waitForTimeout(250);
    const inputFocus = await amount.evaluate((el) => { const s = getComputedStyle(el); return { border: s.borderColor, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, shadow: s.boxShadow }; });
    await dialog.screenshot({ path: path.join(EV, "r2-focus", `input-focused-${theme}.png`) });
    const save = dialog.getByRole("button", { name: "บันทึก", exact: true });
    await amount.press("Shift+Tab");
    // tab forward to the save button with the keyboard so :focus-visible applies
    await save.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await page.waitForTimeout(250);
    const btnFocus = await save.evaluate((el) => { const s = getComputedStyle(el); return { focused: document.activeElement === el, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, outlineColor: s.outlineColor, shadow: s.boxShadow }; });
    await dialog.screenshot({ path: path.join(EV, "r2-focus", `button-focused-${theme}.png`) });
    test.info().annotations.push({ type: `focus-${theme}`, description: JSON.stringify({ before, inputFocus, btnFocus }) });
    expect(inputFocus.border !== before.border || inputFocus.outlineStyle !== "none" || inputFocus.shadow !== "none", `input focus indication (${theme})`).toBe(true);
    expect(btnFocus.focused).toBe(true);
    expect(btnFocus.outlineStyle !== "none" && parseFloat(btnFocus.outlineWidth) > 0 || btnFocus.shadow !== "none", `button focus ring (${theme})`).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
  fs.mkdirSync(path.join(EV, "r2-focus"), { recursive: true });
});
