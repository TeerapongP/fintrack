import path from "node:path";
import { type Locator, type Page } from "@playwright/test";
import { openApp } from "../helpers";
import { expect, go, projectName, setTheme, shot, test, type Theme } from "./support";

const FLOW = "final-verification";
const THEMES: Theme[] = ["light", "dark"];
const NAME_80 = "Supercalifragilisticexpialidocious-".repeat(3).slice(0, 80);

const viewportWidth = (page: Page) => page.evaluate(() => document.documentElement.clientWidth);

async function expectNoPageOverflow(page: Page, tag: string) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `${tag}: scrollWidth ${scroll} must not exceed ${client}`).toBeLessThanOrEqual(client);
}

/** Patch the persisted state, then reload so the store rehydrates it. */
async function patchState(page: Page, patch: string) {
  await page.evaluate((src) => {
    const raw = JSON.parse(localStorage.getItem("fintrack:v1")!);
    const fn = new Function("state", src) as (s: unknown) => void;
    fn(raw.state.state);
    localStorage.setItem("fintrack:v1", JSON.stringify(raw));
  }, patch);
  await page.reload();
  await expect(page.getByTestId("month-label")).toBeVisible();
}

const expense = (id: string, amountSatang: number, categoryId: string, day: string) =>
  `{ id: "${id}", type: "expense", amountSatang: ${amountSatang}, occurredAt: "2026-11-${day}T12:00", categoryId: "${categoryId}", paymentMethod: "cash", note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web" }`;

// ---------------------------------------------------------------- D1
test("D1 calendar with an 80-char name has no horizontal overflow at 375", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openApp(page);
  await patchState(
    page,
    `state.receivables.push({ id: "r-long", person: "${NAME_80}", description: "${NAME_80}", principalSatang: 500000, lentOn: "2026-11-01", dueDate: "2026-11-27", createdAt: new Date().toISOString() });
     state.debts[0].name = "${NAME_80}"; state.debts[0].dueDay = 27;
     state.budgetItems[0].name = "${NAME_80}"; state.budgetItems[0].dueDay = 27;`,
  );
  for (const theme of THEMES) {
    await go(page, "Calendar");
    await setTheme(page, theme);
    await page.getByRole("button", { name: /^วันที่ 27 / }).click();
    await expectNoPageOverflow(page, `calendar-long-${theme}`);
    const overflowing = await page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      return Array.from(document.querySelectorAll("main *, [class*=rounded-xl]")).filter((el) => el.getBoundingClientRect().right > w + 0.5 && el.getBoundingClientRect().width > 0).map((el) => el.tagName + "." + String(el.className).slice(0, 40));
    });
    expect(overflowing, `elements beyond the viewport (${theme})`).toEqual([]);
    await shot(page, FLOW, "d1-calendar-80char", theme);
  }
});

// ---------------------------------------------------------------- D2
async function popoverChecks(page: Page, dialog: Locator, opener: string, tag: string, width: number) {
  await dialog.getByRole("button", { name: opener }).click();
  const popover = page.getByRole("group", { name: "ปฏิทิน" });
  await expect(popover).toBeVisible();
  const pb = (await popover.boundingBox())!;
  const vw = await viewportWidth(page);
  expect(pb.x, `${tag}: popover left`).toBeGreaterThanOrEqual(-0.5);
  expect(pb.x + pb.width, `${tag}: popover right (${pb.x + pb.width}) vs ${vw}`).toBeLessThanOrEqual(vw + 0.5);
  const info = await popover.evaluate((el) => {
    const out: { monthTitleLines: number; wrappedDays: number; days: number; width: number } = { monthTitleLines: 0, wrappedDays: 0, days: 0, width: el.getBoundingClientRect().width };
    const lineCount = (n: Element) => {
      const range = document.createRange();
      range.selectNodeContents(n);
      return new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top / 3))).size;
    };
    const title = Array.from(el.querySelectorAll("*")).find((n) => n.children.length === 0 && /\d{4}/.test(n.textContent ?? "") && !/^\d+$/.test((n.textContent ?? "").trim()));
    if (title) out.monthTitleLines = lineCount(title);
    for (const b of Array.from(el.querySelectorAll("button"))) {
      if (/^\d{1,2}$/.test((b.textContent ?? "").trim())) { out.days++; if (lineCount(b) > 1 || b.getBoundingClientRect().height > 60) out.wrappedDays++; }
    }
    return out;
  });
  expect(info.monthTitleLines, `${tag}: month title on one line`).toBe(1);
  expect(info.wrappedDays, `${tag}: no wrapped day cells (of ${info.days})`).toBe(0);
  expect(info.days, `${tag}: day cells present`).toBeGreaterThanOrEqual(28);
  if (width <= 400) expect(info.width, `${tag}: popover keeps its 256px minimum (${info.width})`).toBeGreaterThanOrEqual(255);
  await expectNoPageOverflow(page, tag);
  return info;
}

for (const width of [375, 320]) {
  test(`D2 calendar popover inside Add Transaction at ${width}, light + dark`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await openApp(page);
    await go(page, "Transactions");
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
      const dialog = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
      const info = await popoverChecks(page, dialog, "เปิดปฏิทิน", `popover-${width}-${theme}`, width);
      test.info().annotations.push({ type: `popover-${width}-${theme}`, description: JSON.stringify(info) });
      await shot(page, FLOW, `d2-popover-${width}`, theme);
      await page.keyboard.press("Escape");
      if (await dialog.isVisible()) await dialog.getByRole("button", { name: "ยกเลิก", exact: true }).click();
      await expect(dialog).toBeHidden();
    }
  });
}

test("D2 desktop: popover with the date field near the right edge stays inside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await go(page, "Transactions");
  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
  await popoverChecks(page, dialog, "เปิดปฏิทิน", "popover-desktop", 1280);
  await shot(page, FLOW, "d2-popover-desktop-modal");
  await page.keyboard.press("Escape");
  if (await dialog.isVisible()) await dialog.getByRole("button", { name: "ยกเลิก", exact: true }).click();

  // Squeeze the window so the dialog's date field sits against the right edge, plus the receivables due date field.
  for (const w of [700, 900]) {
    await page.setViewportSize({ width: w, height: 800 });
    await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
    await popoverChecks(page, page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true }), "เปิดปฏิทิน", `popover-${w}`, w);
    await shot(page, FLOW, `d2-popover-${w}`);
    await page.keyboard.press("Escape");
    const d = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
    if (await d.isVisible()) await d.getByRole("button", { name: "ยกเลิก", exact: true }).click();
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await go(page, "ลูกหนี้");
  await page.getByRole("button", { name: "เพิ่ม", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มลูกหนี้" });
  await add.getByRole("button", { name: "เปิดปฏิทิน" }).last().click();
  const pb = (await page.getByRole("group", { name: "ปฏิทิน" }).boundingBox())!;
  expect(pb.x + pb.width).toBeLessThanOrEqual(1280.5);
  expect(pb.x).toBeGreaterThanOrEqual(-0.5);
  await shot(page, FLOW, "d2-popover-receivable-due-desktop");
});

// ---------------------------------------------------------------- D3
test("D3 Goals header button is one line at 375 and 320", async ({ page }) => {
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    await openApp(page, "/goals");
    for (const theme of THEMES) {
      await setTheme(page, theme);
      const button = page.getByRole("button", { name: "เพิ่มเป้าหมาย", exact: true });
      const b = (await button.boundingBox())!;
      expect(b.height, `goals button height at ${width}`).toBeLessThan(48);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
      const lines = await button.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return new Set(Array.from(r.getClientRects()).filter((x) => x.width > 0).map((x) => Math.round(x.top / 3))).size; });
      expect(lines).toBe(1);
      await expectNoPageOverflow(page, `goals-${width}-${theme}`);
      if (width === 375) await shot(page, FLOW, "d3-goals-header", theme);
    }
  }
});

// ---------------------------------------------------------------- D4
test("[M] D4 big negative amounts keep the minus attached to the number (mobile project = real 375, no scrollbar)", async ({ page }) => {
  await openApp(page);
  await patchState(page, `state.transactions.push(${expense("t-big", 9876543210, "food", "20")}, ${expense("t-big2", 1234567890, "shopping", "21")});`);
  for (const theme of THEMES) {
    await go(page, "Overview");
    await setTheme(page, theme);
    const loneMinus = async () =>
      page.evaluate(() => {
        const bad: string[] = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          const re = /-฿\d/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(node.data))) {
            const range = document.createRange();
            range.setStart(node, m.index);
            range.setEnd(node, m.index + 8 > node.data.length ? node.data.length : m.index + 8);
            const tops = new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top / 3)));
            if (tops.size > 1) bad.push(node.data.slice(m.index, m.index + 14));
          }
        }
        return { bad, negatives: (document.body.innerText.match(/-฿[\d,]+\.\d{2}/g) ?? []).length };
      });
    const overview = await loneMinus();
    test.info().annotations.push({ type: `negatives-overview-${theme}`, description: String(overview.negatives) });
    expect(overview.negatives, "a negative KPI must be on screen for this check to mean anything").toBeGreaterThan(0);
    expect(overview.bad).toEqual([]);
    await expectNoPageOverflow(page, `overview-${theme}`);
    await page.getByText("เงินคงเหลือที่ใช้ได้").scrollIntoViewIfNeeded();
    await shot(page, FLOW, "d4-overview-negative-kpi", theme);

    await go(page, "Simulator");
    await setTheme(page, theme);
    const sim = await loneMinus();
    test.info().annotations.push({ type: `negatives-simulator-${theme}`, description: String(sim.negatives) });
    expect(sim.bad).toEqual([]);
    await expectNoPageOverflow(page, `simulator-${theme}`);
    await shot(page, FLOW, "d4-simulator-negative", theme);
  }
});

// ---------------------------------------------------------------- D5
test("D5 debts card actions at 375: the trash button is not alone on a line", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openApp(page, "/debts");
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const result = await page.evaluate(() => {
      const trashes = Array.from(document.querySelectorAll('button[aria-label="ลบหนี้"]'));
      const rows = trashes.map((t) => {
        const group = t.parentElement!;
        const siblings = Array.from(group.children).map((c) => Math.round(c.getBoundingClientRect().top));
        const trashTop = Math.round(t.getBoundingClientRect().top);
        const sameLine = siblings.filter((top) => Math.abs(top - trashTop) < 4).length;
        const gb = group.getBoundingClientRect();
        return { sameLine, groupRight: gb.right, vw: document.documentElement.clientWidth };
      });
      return rows;
    });
    expect(result.length).toBeGreaterThan(0);
    for (const r of result) {
      expect(r.sameLine, "history / edit / trash sit together").toBe(3);
      expect(r.groupRight).toBeLessThanOrEqual(r.vw);
    }
    await expectNoPageOverflow(page, `debts-${theme}`);
    await page.getByRole("button", { name: "ลบหนี้" }).first().scrollIntoViewIfNeeded();
    await shot(page, FLOW, "d5-debt-actions", theme);
  }
});

// ---------------------------------------------------------------- migration-style ConfirmModal
for (const width of [320, 375]) {
  test(`ConfirmModal with long migration labels at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openApp(page, "/debts");
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await page.getByRole("button", { name: "ลบหนี้", exact: true }).first().click();
      const dialog = page.getByRole("dialog");
      const buttons = dialog.locator("button:not([aria-label])");
      await buttons.nth(0).evaluate((el) => { el.textContent = "ไม่นำขึ้น เก็บไว้ในเครื่องนี้"; });
      await buttons.nth(1).evaluate((el) => { el.textContent = "นำข้อมูลในเครื่องขึ้นบัญชีออนไลน์"; });
      const box = (await dialog.boundingBox())!;
      for (const b of await dialog.getByRole("button").all()) {
        const bb = (await b.boundingBox())!;
        expect(bb.x).toBeGreaterThanOrEqual(box.x - 0.5);
        expect(bb.x + bb.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
        expect(bb.x + bb.width).toBeLessThanOrEqual(width);
      }
      await expectNoPageOverflow(page, `migration-${width}-${theme}`);
      await shot(page, FLOW, `confirm-migration-labels-${width}`, theme);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  });
}

// ---------------------------------------------------------------- (a) pie
test("[M] Overview Expense Breakdown pie is a full pie once the animation has finished", async ({ page }) => {
  // Real clock on purpose: a frozen Date (setFixedTime) stalls Recharts' animation at frame 0 and every chart stays blank.
  await openApp(page, "/", { clock: false });
  await patchState(
    page,
    `state.transactions.push(${expense("p1", 450000, "food", "03")}, ${expense("p2", 120000, "transport", "05")}, ${expense("p3", 300000, "shopping", "09")}, ${expense("p4", 80000, "utilities", "12")}, ${expense("p5", 220000, "entertainment", "15")}, ${expense("p6", 60000, "other", "18")});`,
  );
  for (const theme of THEMES) {
    await go(page, "Overview");
    await setTheme(page, theme);
    await page.waitForTimeout(2500);
    const card = page.locator("div.rounded-xl", { has: page.getByText("Expense Breakdown", { exact: true }) }).last();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2500);
    const sectors = card.locator(".recharts-pie-sector path");
    await expect(sectors.first()).toBeVisible();
    // wait until every sector path is stable across two reads 400ms apart (animation finished)
    const read = () => sectors.evaluateAll((els) => els.map((e) => e.getAttribute("d")).join("|"));
    await expect.poll(async () => { const a = await read(); await page.waitForTimeout(400); return a === (await read()); }, { timeout: 8000 }).toBe(true);
    await page.waitForTimeout(500);
    const count = await sectors.count();
    expect(count, "one sector per category (6 injected + whatever the fixture already has)").toBeGreaterThanOrEqual(6);
    const geometry = await card.evaluate((el) => {
      const s = el.querySelector(".recharts-pie")!.getBoundingClientRect();
      const w = el.querySelector(".recharts-wrapper")!.getBoundingClientRect();
      return { pieW: s.width, pieH: s.height, wrapperW: w.width, wrapperH: w.height };
    });
    test.info().annotations.push({ type: `pie-${theme}`, description: JSON.stringify(geometry) });
    // outerRadius 85 -> diameter 170
    expect(geometry.pieW, "pie diameter ~170").toBeGreaterThan(160);
    expect(geometry.pieH).toBeGreaterThan(160);
    // Viewport screenshot (no resize). A fullPage capture resizes the viewport, which restarts Recharts' animation and is captured at frame 0 (blank charts).
    await page.screenshot({ path: path.resolve(__dirname, "../../evidence", FLOW, `a-overview-pie-viewport-${projectName()}-${theme}.png`) });
    await card.screenshot({ path: path.resolve(__dirname, "../../evidence", FLOW, `a-pie-card-${projectName()}-${theme}.png`) });
  }
});

// ---------------------------------------------------------------- (b) calendar badges
test("[M] calendar grid cells with events: no overflow or clipping, light + dark", async ({ page }) => {
  await openApp(page);
  await patchState(
    page,
    `const d = state.debts;
     d[0].dueDay = 5; d[1].dueDay = 5; d[2].dueDay = 5; d[3].dueDay = 5; d[4].dueDay = 5; d[5].dueDay = 15; d[6].dueDay = 31;
     state.settings.salaryDay = 25; state.settings.savingsPlanDay = 25;
     state.budgetItems[0].dueDay = 1; state.budgetItems[1].dueDay = 5;
     state.receivables.push({ id: "rc1", person: "${NAME_80}", description: "", principalSatang: 250000, lentOn: "2026-11-01", dueDate: "2026-11-15", createdAt: new Date().toISOString() });
     state.receivables.push({ id: "rc2", person: "เปา", description: "", principalSatang: 99999999, lentOn: "2026-11-01", dueDate: "2026-11-25", createdAt: new Date().toISOString() });`,
  );
  for (const theme of THEMES) {
    await go(page, "Calendar");
    await setTheme(page, theme);
    await page.getByRole("button", { name: /^วันที่ 5 / }).click();
    const grid = page.locator("div.grid.grid-cols-7").nth(1);
    const report = await grid.evaluate((g) => {
      const gb = g.getBoundingClientRect();
      const problems: string[] = [];
      const cells = Array.from(g.querySelectorAll("button"));
      let withEvents = 0;
      let maxDots = 0;
      for (const c of cells) {
        const cb = c.getBoundingClientRect();
        if (cb.right > gb.right + 0.5 || cb.left < gb.left - 0.5) problems.push(`cell ${c.textContent?.slice(0, 6)} outside grid`);
        if (c.scrollWidth > c.clientWidth + 1) problems.push(`cell "${c.getAttribute("aria-label")}" content wider than cell (${c.scrollWidth} > ${c.clientWidth})`);
        const label = c.getAttribute("aria-label") ?? "";
        if (/มี \d+ รายการ/.test(label)) withEvents++;
        for (const child of Array.from(c.querySelectorAll("*"))) {
          const r = child.getBoundingClientRect();
          if (r.width > 0 && (r.right > cb.right + 0.5 || r.left < cb.left - 0.5 || r.bottom > cb.bottom + 0.5)) problems.push(`"${label}" child ${child.tagName}.${String(child.className).slice(0, 30)} exceeds its cell (bottom ${r.bottom.toFixed(0)} vs ${cb.bottom.toFixed(0)}, right ${r.right.toFixed(0)} vs ${cb.right.toFixed(0)})`);
        }
        maxDots = Math.max(maxDots, c.querySelectorAll("span.rounded-full").length);
      }
      return { problems, withEvents, maxDots, cellWidth: cells[0]?.getBoundingClientRect().width };
    });
    test.info().annotations.push({ type: `calendar-${theme}`, description: JSON.stringify({ withEvents: report.withEvents, maxDots: report.maxDots, cellWidth: report.cellWidth }) });
    expect(report.withEvents, "cells with events").toBeGreaterThanOrEqual(5);
    expect(report.maxDots, "a cell with >= 5 dots").toBeGreaterThanOrEqual(5);
    expect(report.problems).toEqual([]);
    await expectNoPageOverflow(page, `calendar-events-${theme}`);
    await shot(page, FLOW, "b-calendar-events", theme);
    await grid.screenshot({ path: path.resolve(__dirname, "../../evidence", FLOW, `b-calendar-grid-${projectName()}-${theme}.png`) });
  }
});

// ---------------------------------------------------------------- 4. spot checks at 320
const ROUTES: [string, string][] = [["Overview", "/"], ["Transactions", "/transactions"], ["Debts", "/debts"], ["ลูกหนี้", "/receivables"], ["Simulator", "/simulator"], ["Planner", "/planner"], ["Calendar", "/calendar"], ["Goals", "/goals"], ["Settings", "/settings"]];

/** Every visible button / link must sit fully inside the viewport and not be taller than 3 text lines. */
async function controlsInside(page: Page, tag: string) {
  const bad = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll("button, a, [role=button], select, input"))) {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || s.visibility === "hidden") continue;
      if (el.closest("[class*=overflow-x-auto]")) continue;
      const label = ((el.textContent ?? "").trim() || el.getAttribute("aria-label") || el.tagName).slice(0, 40);
      if (r.right > vw + 0.5 || r.left < -0.5) out.push(`"${label}" outside viewport ${r.left.toFixed(0)}..${r.right.toFixed(0)} of ${vw}`);
      if (el.scrollWidth > el.clientWidth + 2 && s.overflowX !== "visible" && el.tagName !== "INPUT") out.push(`"${label}" text clipped (${el.scrollWidth} > ${el.clientWidth})`);
      if ((el.tagName === "BUTTON" || el.tagName === "A") && r.height > 80) out.push(`"${label}" is ${r.height.toFixed(0)}px tall`);
    }
    return out;
  });
  expect(bad, `${tag}: controls`).toEqual([]);
}

test("[M] spot check at 320: every route, populated, light + dark: controls inside viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await openApp(page);
  for (const theme of THEMES) {
    await setTheme(page, theme);
    for (const [name] of ROUTES) {
      await go(page, name);
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await expectNoPageOverflow(page, `${name}-${theme}`);
      await controlsInside(page, `${name}-${theme}`);
      await shot(page, FLOW, `spot320-${name === "ลูกหนี้" ? "receivables" : name.toLowerCase()}`, theme);
    }
  }
});

test("[M] spot check at 320: onboarding (empty), SelectionBar (simulator, planner) and login page", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await openApp(page, "/", { empty: true });
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await go(page, "Overview");
    await expectNoPageOverflow(page, `onboarding-${theme}`);
    await controlsInside(page, `onboarding-${theme}`);
    await shot(page, FLOW, "spot320-onboarding", theme);
  }
});

test("[M] spot check at 320: SelectionBar in the simulator and planner", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await openApp(page);
  for (const [name, route] of [["Simulator", "/simulator"], ["Planner", "/planner"]] as const) {
    await go(page, name);
    const bar = page.locator("[class*=sticky], [class*=fixed]").filter({ hasText: /ทั้งหมด|เลือก/ });
    test.info().annotations.push({ type: `selectionbar-${route}`, description: String(await bar.count()) });
    await expectNoPageOverflow(page, `${name}-selectionbar`);
    await controlsInside(page, `${name}-selectionbar`);
    await shot(page, FLOW, `spot320-selectionbar-${name.toLowerCase()}`);
  }
});

test("[M] spot check at 320: login page (local mode, Supabase not configured)", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const res = await page.goto("/login");
  test.info().annotations.push({ type: "login-status", description: `${res?.status()} ${page.url()}` });
  await page.waitForLoadState("networkidle");
  for (const theme of THEMES) {
    await page.evaluate((t) => { localStorage.setItem("fintrack:theme", t); document.documentElement.classList.toggle("dark", t === "dark"); }, theme);
    await expectNoPageOverflow(page, `login-${theme}`);
    await controlsInside(page, `login-${theme}`);
    await shot(page, FLOW, "spot320-login", theme);
  }
});

// ---------------------------------------------------------------- D4b: where does a huge (but legal) amount break the KPI tiles?
for (const baht of ["99999999.99", "999999999.99", "11111111100.00"]) {
  test(`[M] D4b KPI tiles with a ${baht} baht expense (probe, records the outcome)`, async ({ page }) => {
    await openApp(page);
    await patchState(page, `state.transactions.push(${expense("t-probe", Math.round(Number(baht) * 100), "food", "20")});`);
    await go(page, "Overview");
    const m = await page.evaluate(() => {
      const d = document.documentElement;
      const clipped = Array.from(document.querySelectorAll("p.num")).filter((p) => p.getBoundingClientRect().right > (p.closest("div.rounded-xl")?.getBoundingClientRect().right ?? 1e9) + 0.5).map((p) => p.textContent);
      return { scrollWidth: d.scrollWidth, clientWidth: d.clientWidth, outsideTile: clipped };
    });
    test.info().annotations.push({ type: `probe-${baht}`, description: JSON.stringify(m) });
    await shot(page, FLOW, `d4b-probe-${baht.replace(".", "_")}`);
    console.log(`PROBE ${baht}: ${JSON.stringify(m)}`);
  });
}
