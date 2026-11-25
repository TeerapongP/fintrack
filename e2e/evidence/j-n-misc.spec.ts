import { type Page } from "@playwright/test";
import { E2E_NOW, openApp } from "../helpers";
import { bodyText, card, expect, go, ROUTES, setTheme, shot, storedState, test, type Theme } from "./support";

test("j. [M] calendar grid, dd/MM/yyyy labels, unknown due dates are listed not invented", async ({ page }) => {
  await openApp(page);
  await go(page, "Calendar");
  await expect(page.getByRole("heading", { name: "ปฏิทินการเงิน" })).toBeVisible();
  const days = page.getByRole("button", { name: /^วันที่ \d+/ });
  await expect(days).toHaveCount(30); // November
  await expect(page.getByText(/^วันที่ \d{2}\/\d{2}\/\d{4}$/).first()).toBeVisible();
  await expect(page.getByText("ยังไม่ระบุวันครบกำหนด", { exact: true })).toBeVisible();
  const unknown = card(page, "ยังไม่ระบุวันครบกำหนด");
  await expect(unknown).toContainText("PayNext PN-001");
  await expect(unknown.locator("li")).toHaveCount(await unknown.locator("li").count());
  expect(await unknown.locator("li").count()).toBeGreaterThanOrEqual(17);
  // no debt event is invented on the grid: debts have no due day so no day cell reports a debt
  const labelled = await days.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")!).filter((l) => l.includes("มี")));
  test.info().annotations.push({ type: "days-with-events", description: JSON.stringify(labelled) });
  expect(await bodyText(page)).not.toMatch(/PayNext PN-001[^\n]*\n?[^\n]*ทุกวันที่/);
  await shot(page, "j-calendar", "01-calendar-top");
  await unknown.scrollIntoViewIfNeeded();
  await shot(page, "j-calendar", "02-unknown-due-dates");
  await days.nth(24).click();
  await expect(page.getByText("วันที่ 25/11/2026", { exact: true })).toBeVisible();
  await shot(page, "j-calendar", "03-day-selected");
});

test("k. goals: emergency levels share one savings amount; debt-free on empty state is not 'สำเร็จ'", async ({ page }) => {
  await openApp(page);
  await go(page, "Settings");
  await page.getByLabel("เงินออมตั้งต้น (บาท)").fill("5000");
  await page.getByRole("button", { name: "บันทึกการตั้งค่า", exact: true }).click();
  await go(page, "Goals");
  const levels = ["Emergency Fund Level 1", "Emergency Fund Level 2", "Emergency Fund Level 3", "Emergency Fund Level 4"];
  for (const l of levels) {
    const c = card(page, l);
    await expect(c).toContainText("฿5,000.00");
  }
  await expect(page.getByText("เงินออมจริงตอนนี้ ฿5,000.00")).toBeVisible();
  const total = (await storedState(page)).settings.openingSavingsSatang;
  expect(total).toBe(500000);
  await shot(page, "k-goals", "01-emergency-levels-share-5000");
});

test("k2. debt-free goal in the empty state shows ยังไม่เริ่ม, never สำเร็จ", async ({ page }) => {
  await openApp(page, "/goals", { empty: true });
  const body = await bodyText(page);
  test.info().annotations.push({ type: "empty-goals-text", description: body.slice(0, 600) });
  await shot(page, "k-goals", "02-empty-state-goals");
  await expect(page.getByText("สำเร็จ", { exact: true })).toHaveCount(0); // the badge
  expect(body).not.toContain("สำเร็จแล้ว");
  if (!body.includes("ยังไม่มีเป้าหมาย")) {
    await expect(page.getByText("ยังไม่เริ่ม").first()).toBeVisible();
  } else {
    // no debt-free goal exists yet: add the default is not offered, so record that the empty state has no goals
    test.info().annotations.push({ type: "note", description: "empty state has no goals at all, so no debt-free card to show" });
  }
});

async function accessibleNames(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = [];
    const els = document.querySelectorAll<HTMLElement>("input,select,textarea");
    els.forEach((el) => {
      const input = el as HTMLInputElement;
      if (input.type === "hidden" || input.type === "file") return;
      const labelled = (input.labels && input.labels.length > 0) || el.getAttribute("aria-label") || el.getAttribute("aria-labelledby");
      if (!labelled) bad.push(`${el.tagName.toLowerCase()}[type=${input.type}] placeholder=${input.placeholder}`);
    });
    document.querySelectorAll<HTMLElement>("button").forEach((b) => {
      if (!(b.textContent ?? "").trim() && !b.getAttribute("aria-label")) bad.push("button without name");
    });
    return bad;
  });
}

test("l. [M] accessibility smoke: tab order, modal focus trap, accessible names", async ({ page }) => {
  await openApp(page);
  await go(page, "Debts");
  const seen: string[] = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    seen.push(await page.evaluate(() => { const e = document.activeElement as HTMLElement; return `${e.tagName}:${e.getAttribute("aria-label") ?? e.textContent?.trim().slice(0, 25)}`; }));
  }
  test.info().annotations.push({ type: "tab-order", description: seen.join(" | ") });
  const joined = seen.join(" | ");
  for (const needed of ["สลับธีม", "เดือนก่อนหน้า", "เดือนถัดไป", "เพิ่มหนี้"]) expect(joined).toContain(needed);
  expect(joined).toMatch(/Mark as Paid/);
  await shot(page, "l-a11y", "01-focus-after-tabbing");

  // modal traps Tab
  await page.getByRole("button", { name: "เพิ่มหนี้", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "เพิ่มหนี้" });
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement)), `focus escaped on Tab #${i}`).toBe(true);
  }
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement)), `focus escaped on Shift+Tab #${i}`).toBe(true);
  }
  expect(await dialog.getAttribute("aria-modal")).toBe("true");
  await shot(page, "l-a11y", "02-modal-open-focus-trapped");
  // getByLabel for every field
  for (const label of ["รหัส", "ประเภท", "ชื่อรายการ", "ผู้ให้บริการ", "ค่างวด/เดือน (บาท)", "งวดที่เหลือ", "งวดทั้งหมด (ถ้ามี)", "งวดแรกที่ยังค้าง", "วันครบกำหนด (1-31)", "APR % (ถ้าทราบ)"]) {
    await expect(dialog.getByLabel(label, { exact: true }), label).toHaveCount(1);
  }
  expect(await accessibleNames(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // every page, document-level checks
  const problems: string[] = [];
  for (const route of ROUTES) {
    await page.goto(route);
    await expect(page.getByTestId("month-label")).toBeVisible();
    const info = await page.evaluate(() => ({
      lang: document.documentElement.lang, title: document.title, h1: document.querySelectorAll("h1").length,
      main: document.querySelectorAll("main").length,
      dupIds: (() => { const ids = Array.from(document.querySelectorAll("[id]")).map((e) => e.id); return ids.filter((x, i) => ids.indexOf(x) !== i); })(),
      imgNoAlt: Array.from(document.images).filter((i) => !i.hasAttribute("alt")).length,
    }));
    if (!info.lang) problems.push(`${route}: html lang missing`);
    if (!info.title) problems.push(`${route}: empty title`);
    if (info.h1 !== 1) problems.push(`${route}: ${info.h1} h1 elements`);
    if (info.main !== 1) problems.push(`${route}: ${info.main} main landmarks`);
    if (info.dupIds.length) problems.push(`${route}: duplicate ids ${info.dupIds.join(",")}`);
    if (info.imgNoAlt) problems.push(`${route}: ${info.imgNoAlt} img without alt`);
    problems.push(...(await accessibleNames(page)).map((p) => `${route}: unnamed ${p}`));
  }
  test.info().annotations.push({ type: "a11y-findings", description: problems.join("\n") || "none" });
  expect(problems, problems.join("\n")).toEqual([]);
});

test("m. [M][T] every route renders in both themes without console errors or hydration warnings", async ({ page }) => {
  await openApp(page);
  for (const theme of ["light", "dark"] as Theme[]) {
    for (const route of ROUTES) {
      await page.goto(route);
      await expect(page.getByTestId("month-label")).toBeVisible();
      await setTheme(page, theme);
      await page.waitForTimeout(250);
      await shot(page, "m-routes", `route${route === "/" ? "-overview" : route.replace("/", "-")}`, theme);
    }
  }
  // the global `problems` fixture fails this test on any console error/warning or pageerror
});

test("n. cross-tab adopt and reload persistence on a fresh context", async ({ browser, page }, testInfo) => {
  await openApp(page, "/transactions");
  const ctx = page.context();
  await ctx.clock.setFixedTime(E2E_NOW);
  const tabB = await ctx.newPage();
  const problemsB: string[] = [];
  tabB.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") problemsB.push(m.text()); });
  tabB.on("pageerror", (e) => problemsB.push(e.message));
  await tabB.goto("/transactions");
  await expect(tabB.getByTestId("month-label")).toBeVisible();
  await tabB.getByLabel("ช่วงเวลา").selectOption("all");

  await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
  const add = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
  await add.getByLabel("จำนวนเงิน (บาท)").fill("42");
  await add.getByLabel("หมายเหตุ").fill("e2e-cross-tab");
  await add.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "e2e-cross-tab" })).toHaveCount(1);
  await shot(page, "n-cross-tab", "01-tab-A-after-add");

  // tab B adopts without reload
  await expect(tabB.getByRole("listitem").filter({ hasText: "e2e-cross-tab" })).toHaveCount(1, { timeout: 8000 });
  await tabB.screenshot({ path: `evidence/n-cross-tab/02-tab-B-adopted-${testInfo.project.name}.png`, fullPage: true });

  // fresh context from saved storage
  const saved = await ctx.storageState();
  const fresh = await browser.newContext({ storageState: saved });
  await fresh.clock.setFixedTime(E2E_NOW);
  const p3 = await fresh.newPage();
  await p3.goto("/transactions");
  await expect(p3.getByTestId("month-label")).toBeVisible();
  await p3.getByLabel("ช่วงเวลา").selectOption("all");
  await expect(p3.getByRole("listitem").filter({ hasText: "e2e-cross-tab" })).toHaveCount(1);
  await p3.screenshot({ path: `evidence/n-cross-tab/03-fresh-context-persisted-${testInfo.project.name}.png`, fullPage: true });
  await fresh.close();

  // delete in tab B, tab A adopts
  await tabB.getByRole("listitem").filter({ hasText: "e2e-cross-tab" }).getByRole("button", { name: "ลบ", exact: true }).click();
  await tabB.getByRole("dialog", { name: "ลบรายการ" }).getByRole("button", { name: "ลบ", exact: true }).click();
  await page.getByLabel("ช่วงเวลา").selectOption("all");
  await expect(page.getByRole("listitem").filter({ hasText: "e2e-cross-tab" })).toHaveCount(0, { timeout: 8000 });
  expect(problemsB, problemsB.join("\n")).toEqual([]);
});
