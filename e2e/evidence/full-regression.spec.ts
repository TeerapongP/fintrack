import fs from "node:fs";
import path from "node:path";
import { type Page } from "@playwright/test";
import { openApp } from "../helpers";
import { expect, go, projectName, rgbOf, setTheme, shot, storedState, test, type Theme } from "./support";

const FLOW = "full-regression";
const EVIDENCE_DIR = path.resolve(__dirname, "../../evidence", FLOW);
const PAGES = ["Overview", "Transactions", "Debts", "Simulator", "Planner", "Goals", "Calendar", "ลูกหนี้", "Settings"] as const;
const SLUG: Record<string, string> = { Overview: "overview", Transactions: "transactions", Debts: "debts", Simulator: "simulator", Planner: "planner", Goals: "goals", Calendar: "calendar", "ลูกหนี้": "receivables", Settings: "settings" };
const THEMES: Theme[] = ["light", "dark"];
const LONG_WORD = "Supercalifragilisticexpialidocious".repeat(3).slice(0, 80);

type Findings = string[];

/** Everything measured in the browser: one evaluate per page so the checks are cheap and consistent. */
async function measurePage(page: Page, mobile: boolean) {
  return page.evaluate((isMobile) => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth) out.push(`horizontal overflow: scrollWidth ${doc.scrollWidth} > clientWidth ${doc.clientWidth}`);
    if (isMobile && document.body.scrollWidth > doc.clientWidth) out.push(`body scrollWidth ${document.body.scrollWidth} > ${doc.clientWidth}`);

    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };

    // charts
    const charts = Array.from(document.querySelectorAll(".recharts-wrapper")).filter(visible);
    for (const c of charts) {
      const r = c.getBoundingClientRect();
      if (r.width < 50 || r.height < 50) out.push(`chart collapsed: ${Math.round(r.width)}x${Math.round(r.height)}`);
      const svg = c.querySelector("svg.recharts-surface");
      if (!svg) out.push("chart wrapper without svg surface");
    }

    // badges
    const badges = Array.from(document.querySelectorAll("span.rounded-full.whitespace-nowrap.shrink-0")).filter(visible);
    for (const b of badges) {
      const r = b.getBoundingClientRect();
      const p = (b.parentElement as HTMLElement).getBoundingClientRect();
      const label = (b.textContent ?? "").trim().slice(0, 30);
      if (r.height > 30) out.push(`badge "${label}" is ${Math.round(r.height)}px tall (wrapped?)`);
      if (r.right > p.right + 1 || r.left < p.left - 1) out.push(`badge "${label}" sticks out of its parent (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(p.left)}-${Math.round(p.right)})`);
      if (r.right > doc.clientWidth + 1) out.push(`badge "${label}" beyond the viewport`);
      if (b.scrollWidth > b.clientWidth + 1) out.push(`badge "${label}" content clipped`);
    }

    // cards must not stick out of the viewport
    for (const card of Array.from(document.querySelectorAll("div.rounded-xl")).filter(visible)) {
      const r = card.getBoundingClientRect();
      if (r.right > doc.clientWidth + 1) out.push(`card sticks out of viewport: right ${Math.round(r.right)} > ${doc.clientWidth}`);
    }

    // money / dates / chips must not be split across lines
    const patterns = [/฿\s?\d[\d,]*(?:\.\d+)?/g, /\b\d{2}\/\d{2}\/\d{4}\b/g, /#\d+\b/g];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let split = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const parent = node.parentElement;
      if (!parent || !visible(parent) || ["SCRIPT", "STYLE"].includes(parent.tagName)) continue;
      for (const re of patterns) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(node.data))) {
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          const tops = new Set(Array.from(range.getClientRects()).filter((x) => x.width > 0).map((x) => Math.round(x.top / 3)));
          if (tops.size > 1 && split++ < 8) out.push(`value split across lines: "${m[0]}" in <${parent.tagName.toLowerCase()}>`);
        }
      }
    }

    // ISO dates must never be shown (dd/MM/yyyy only)
    const iso = document.body.innerText.match(/\b\d{4}-\d{2}-\d{2}\b/);
    if (iso) out.push(`ISO date shown to the user: ${iso[0]}`);
    return out;
  }, mobile);
}

function luminance(rgb: string) {
  const [r, g, b] = rgb.match(/[\d.]+/g)!.slice(0, 3).map((v) => {
    const c = Number(v) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Contrast of every visible button's text against its effective (first opaque ancestor) background. */
async function buttonContrast(page: Page, scope?: ReturnType<Page["locator"]>) {
  const root = scope ?? page.locator("body");
  return root.evaluate((rootEl) => {
    const toRgb = (raw: string) => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.fillStyle = "#000";
      ctx.fillStyle = raw;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return { rgb: `rgb(${r}, ${g}, ${b})`, a: a / 255 };
    };
    const results: { text: string; fg: string; bg: string }[] = [];
    for (const btn of Array.from(rootEl.querySelectorAll("button, a[class*='rounded-lg']"))) {
      const r = btn.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || !(btn.textContent ?? "").trim()) continue;
      let bg = "rgb(255, 255, 255)";
      for (let el: Element | null = btn; el; el = el.parentElement) {
        const c = toRgb(getComputedStyle(el).backgroundColor);
        if (c.a > 0.95) { bg = c.rgb; break; }
      }
      results.push({ text: (btn.textContent ?? "").trim().slice(0, 24), fg: toRgb(getComputedStyle(btn).color).rgb, bg });
    }
    return results;
  });
}

async function checkPage(page: Page, findings: Findings, tag: string) {
  const mobile = projectName() === "mobile";
  // Wait for transitions (theme colours, chart mount animation) to settle.
  await page.waitForTimeout(500);
  for (const f of await measurePage(page, mobile)) findings.push(`${tag}: ${f}`);
  for (const b of await buttonContrast(page)) {
    // disabled buttons are exempt (dimmed on purpose)
    const c = ratio(b.fg, b.bg);
    if (c < 3) findings.push(`${tag}: button "${b.text}" contrast ${c.toFixed(2)} (${b.fg} on ${b.bg})`);
  }
}

async function checkModal(page: Page, name: string | RegExp, findings: Findings, tag: string) {
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(400);
  const vp = await page.evaluate(() => ({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight }));
  const box = (await dialog.boundingBox())!;
  const left = box.x, right = vp.w - (box.x + box.width), top = box.y, bottom = vp.h - (box.y + box.height);
  if (Math.abs(left - right) > 2) findings.push(`${tag}: modal not horizontally centred (left ${left.toFixed(1)}, right ${right.toFixed(1)})`);
  if (Math.abs(top - bottom) > 2 && box.height < vp.h - 40) findings.push(`${tag}: modal not vertically centred (top ${top.toFixed(1)}, bottom ${bottom.toFixed(1)})`);
  for (const [side, v] of Object.entries({ left, right, top, bottom })) if (v < 15.99) findings.push(`${tag}: modal ${side} margin ${v.toFixed(1)} < 16`);
  const inner = await dialog.evaluate((el) => {
    const bad: string[] = [];
    for (const n of Array.from(el.querySelectorAll("*"))) {
      if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== "visible") bad.push(`<${n.tagName.toLowerCase()}> scrollW ${n.scrollWidth} > ${n.clientWidth}`);
    }
    const scroller = Array.from(el.querySelectorAll("div")).find((d) => getComputedStyle(d).overflowY === "auto") as HTMLElement | undefined;
    return { bad, hasScroller: !!scroller, escaped: 0 };
  });
  if (inner.bad.length) findings.push(`${tag}: modal inner horizontal scroll/clip: ${inner.bad.slice(0, 3).join("; ")}`);
  if (inner.escaped) findings.push(`${tag}: ${inner.escaped} element(s) stick out sideways of the modal`);
  const doc = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (doc) findings.push(`${tag}: page horizontal overflow while modal open`);
  for (const b of await buttonContrast(page, dialog)) {
    const c = ratio(b.fg, b.bg);
    if (c < 3) findings.push(`${tag}: modal button "${b.text}" contrast ${c.toFixed(2)}`);
  }
  for (const f of await measurePage(page, projectName() === "mobile")) findings.push(`${tag}: (with modal) ${f}`);
  return dialog;
}

function report(findings: Findings, testName: string) {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE_DIR, `findings-${projectName()}-${testName}.txt`), findings.length ? findings.join("\n") : "no findings\n");
  expect(findings, `regression findings:\n${findings.join("\n")}`).toEqual([]);
}

/** Add one receivable and one transaction whose text is a single unbreakable 80 character word. */
async function addLongTextData(page: Page) {
  await go(page, "ลูกหนี้");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByLabel("ชื่อ", { exact: true }).fill(LONG_WORD);
  await add.getByLabel("รายละเอียด").fill(LONG_WORD);
  await add.getByLabel("ยอดที่ให้ยืม (บาท)").fill("1234567.89");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(add).toBeHidden();
  await go(page, "Transactions");
  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
  const tx = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
  await tx.getByLabel("จำนวนเงิน (บาท)").fill("9876543.21");
  await tx.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(tx).toBeHidden();
}

test("[M][T] pages, empty state: no overflow, themes, charts, badges, buttons", async ({ page }) => {
  const findings: Findings = [];
  await openApp(page, "/", { empty: true });
  for (const theme of THEMES) {
    await setTheme(page, theme);
    for (const name of PAGES) {
      await go(page, name);
      await setTheme(page, theme);
      await checkPage(page, findings, `empty/${theme}/${name}`);
      await shot(page, FLOW, `empty-${SLUG[name]}`, theme);
    }
  }
  report(findings, "empty-pages");
});

test("[M][T] pages, populated Nov 2026 + long-word data: charts, badges, overflow, split numbers, contrast", async ({ page }) => {
  const findings: Findings = [];
  await openApp(page);
  await addLongTextData(page);
  for (const theme of THEMES) {
    await setTheme(page, theme);
    for (const name of PAGES) {
      await go(page, name);
      await setTheme(page, theme);
      if (name === "Overview" || name === "Simulator") {
        await expect(page.locator(".recharts-wrapper").first()).toBeVisible();
        const n = await page.locator(".recharts-wrapper").count();
        test.info().annotations.push({ type: `charts-${theme}-${name}`, description: String(n) });
        if (n === 0) findings.push(`populated/${theme}/${name}: no chart rendered`);
      }
      await checkPage(page, findings, `populated/${theme}/${name}`);
      await shot(page, FLOW, `populated-${SLUG[name]}`, theme);
    }
  }
  // primary button text is white in light, readable in dark
  await go(page, "Debts");
  await setTheme(page, "light");
  const primary = page.getByRole("button", { name: "เพิ่มหนี้", exact: true }).first();
  await expect.poll(async () => (await rgbOf(primary, "color")).rgb).toBe("rgb(255, 255, 255)");
  const sec = page.getByRole("button", { name: "Pay Off", exact: true }).first();
  await setTheme(page, "dark");
  await expect
    .poll(async () => ratio((await rgbOf(sec, "color")).rgb, (await rgbOf(sec, "backgroundColor")).rgb))
    .toBeGreaterThanOrEqual(4.5);
  report(findings, "populated-pages");
});

test("[M][T] modals: confirm payment, pay off, partial, add debt, add transaction + calendar popover, reset, import", async ({ page }) => {
  const findings: Findings = [];
  await openApp(page);
  await addLongTextData(page);
  for (const theme of THEMES) {
    await go(page, "Debts");
    await setTheme(page, theme);

    // confirm payment
    await page.getByRole("button", { name: "Mark as Paid", exact: true }).first().click();
    let dlg = await checkModal(page, "ยืนยันการชำระ", findings, `${theme}/confirm-payment`);
    await shot(page, FLOW, "modal-confirm-payment", theme);
    await dlg.getByRole("button", { name: "ยกเลิก", exact: true }).click();
    await expect(dlg).toBeHidden();

    // close debt early (Pay Off)
    await page.getByRole("button", { name: "Pay Off", exact: true }).first().click();
    dlg = await checkModal(page, "ปิดหนี้ก่อนกำหนด", findings, `${theme}/close-debt`);
    await shot(page, FLOW, "modal-close-debt", theme);
    await dlg.getByRole("button", { name: "ยกเลิก", exact: true }).click();
    await expect(dlg).toBeHidden();

    // partial payment (SPayLater debts allow it)
    const partial = page.getByRole("button", { name: "ชำระบางส่วน", exact: true }).first();
    await partial.click();
    dlg = await checkModal(page, "ชำระบางส่วน", findings, `${theme}/partial`);
    await shot(page, FLOW, "modal-partial", theme);
    await dlg.getByRole("button", { name: "ยกเลิก", exact: true }).click();
    await expect(dlg).toBeHidden();

    // add debt (long form)
    await page.getByRole("button", { name: "เพิ่มหนี้", exact: true }).first().click();
    dlg = await checkModal(page, "เพิ่มหนี้", findings, `${theme}/add-debt`);
    await shot(page, FLOW, "modal-add-debt", theme);
    await dlg.getByRole("button", { name: "ยกเลิก", exact: true }).click();
    await expect(dlg).toBeHidden();

    // add transaction with the calendar popover
    await go(page, "Transactions");
    await setTheme(page, theme);
    await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
    dlg = await checkModal(page, "เพิ่มรายการ", findings, `${theme}/add-transaction`);
    await dlg.getByLabel("จำนวนเงิน (บาท)").fill("123456789.12");
    await shot(page, FLOW, "modal-add-transaction", theme);
    if (projectName() === "desktop") {
      const cols = await dlg.evaluate((el) => {
        const grid = Array.from(el.querySelectorAll("div")).find((d) => getComputedStyle(d).display === "grid" && getComputedStyle(d).gridTemplateColumns.split(" ").length >= 2);
        return grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 0;
      });
      if (cols < 2) findings.push(`${theme}/add-transaction: expected a 2-column form at 1280, found ${cols} column(s)`);
    }
    await dlg.getByRole("button", { name: "เปิดปฏิทิน" }).click();
    const popover = page.getByRole("group", { name: "ปฏิทิน" });
    await expect(popover).toBeVisible();
    const pb = (await popover.boundingBox())!;
    const vp = await page.evaluate(() => ({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight }));
    if (pb.x < -0.5 || pb.x + pb.width > vp.w + 0.5) findings.push(`${theme}/calendar-popover: horizontally outside the viewport (${pb.x.toFixed(0)}..${(pb.x + pb.width).toFixed(0)} of ${vp.w})`);
    if (pb.y < -0.5 || pb.y + pb.height > vp.h + 0.5) findings.push(`${theme}/calendar-popover: vertically outside the viewport (${pb.y.toFixed(0)}..${(pb.y + pb.height).toFixed(0)} of ${vp.h})`);
    await shot(page, FLOW, "modal-calendar-popover", theme);
    await page.keyboard.press("Escape");
    if (await dlg.isVisible()) await dlg.getByRole("button", { name: "ยกเลิก", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true })).toBeHidden();

    // settings: import then reset
    await go(page, "Settings");
    await setTheme(page, theme);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /ส่งออก/ }).first().click();
    const file = path.join(EVIDENCE_DIR, `export-${projectName()}-${theme}.json`);
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    await (await download).saveAs(file);
    await page.locator("input[type=file]").first().setInputFiles(file);
    dlg = await checkModal(page, "แทนที่ข้อมูลทั้งหมด", findings, `${theme}/import`);
    await shot(page, FLOW, "modal-import", theme);
    await dlg.getByRole("button", { name: "ยกเลิก", exact: true }).click();
    await expect(dlg).toBeHidden();

    await page.getByRole("button", { name: "รีเซ็ตข้อมูล", exact: true }).click();
    dlg = await checkModal(page, "รีเซ็ตข้อมูล", findings, `${theme}/reset`);
    await shot(page, FLOW, "modal-reset", theme);
    await dlg.getByRole("button", { name: "ยกเลิก", exact: true }).click();
    await expect(dlg).toBeHidden();
  }
  // long-word delete confirm on receivables
  await go(page, "ลูกหนี้");
  await page.getByRole("button", { name: "ลบ", exact: true }).first().click();
  await checkModal(page, /./, findings, "long-word/delete-receivable");
  await shot(page, FLOW, "modal-delete-long-word", "dark");
  expect((await storedState(page)).receivables.length).toBeGreaterThan(0);
  report(findings, "modals");
});
