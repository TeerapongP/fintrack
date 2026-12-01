import { type Page } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "@/components/ui";
import { LoadError } from "@/components/ui/load-error";
import { SyncBadge } from "@/features/finance/components/sync-provider";
import { createCloudStore } from "@/features/finance/store/create-stores";
import { StoreContext } from "@/features/finance/store/store";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { E2E_NOW } from "../helpers";
import { expect, projectName, rgbOf, setTheme, shot, test, type Theme } from "./support";

const FLOW = "loading";
const LOADER_TEXT = "กำลังโหลดข้อมูล";
const LOADER_SUBTEXT = "กำลังเตรียมข้อมูลการเงินของคุณ";
const SYNC_TEXT = "กำลังซิงค์ข้อมูล";
const CHUNK = /\/_next\/static\/chunks\/.*\.js/;
const HOLD_MS = 1500;
const CLS_LIMIT = 0.1;
const MAX_ROUND_PX = 1;

type Target = {
  name: string;
  from: string;
  to: string;
  heading: string;
  grids: Record<string, string>;
};

const TARGETS: Target[] = [
  { name: "debts", from: "/", to: "/debts", heading: "หนี้สิน", grids: { summaryMetrics: "main div.grid.border-t", termGrid: "main div.grid.items-start", debtGrid: "main section.space-y-2 > div.grid" } },
  { name: "transactions", from: "/", to: "/transactions", heading: "รายรับ-รายจ่าย", grids: { filterBar: "main > div > div.grid", list: "main ul.divide-y" } },
  { name: "planner", from: "/", to: "/planner", heading: "Monthly Financial Planner", grids: { twoColumn: "main > div > div.grid" } },
  { name: "overview", from: "/debts", to: "/", heading: "ภาพรวม", grids: { kpi: "main > div > div.grid", charts: "main > div > div.grid ~ div.grid" } },
];

async function seed(page: Page, path: string, opts: { theme?: Theme; empty?: boolean } = {}) {
  await page.context().clock.setFixedTime(E2E_NOW);
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  const transactions = [0, 1, 2, 3, 4, 5].map((index) => ({
    id: `00000000-0000-4000-8000-0000000009${String(index).padStart(2, "0")}`,
    type: "expense" as const,
    amountSatang: 10000 + index * 2500,
    occurredAt: `2026-11-${String(10 + index).padStart(2, "0")}T10:00`,
    categoryId: "food",
    paymentMethod: "cash",
    note: `seed-${index}`,
    tags: [],
    recurrence: "none" as const,
    recurrenceUntil: null,
    source: "web" as const,
  }));
  const payload = JSON.stringify({ state: { state: { ...base, transactions } }, version: 1 });
  await page.addInitScript(
    ([key, value, theme]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
      if (theme) window.localStorage.setItem("fintrack:theme", theme);
    },
    ["fintrack:v1", payload, opts.theme ?? ""] as const,
  );
  await page.addInitScript(() => {
    const w = window as unknown as { __cls: { total: number; entries: number[] }; __clsObserver: PerformanceObserver };
    w.__cls = { total: 0, entries: [] };
    try {
      w.__clsObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
          if (entry.hadRecentInput) continue;
          w.__cls.total += entry.value;
          w.__cls.entries.push(entry.value);
        }
      });
      w.__clsObserver.observe({ type: "layout-shift", buffered: true });
    } catch {
      w.__cls.total = -1;
    }
  });
  await page.goto(path);
  await expect(page.getByTestId("month-label")).toBeVisible();
}

async function clsNow(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __cls: { total: number; entries: number[] }; __clsObserver: PerformanceObserver };
    const pending = w.__clsObserver.takeRecords() as unknown as { value: number; hadRecentInput: boolean }[];
    for (const entry of pending) {
      if (entry.hadRecentInput) continue;
      w.__cls.total += entry.value;
      w.__cls.entries.push(entry.value);
    }
    return { total: w.__cls.total, count: w.__cls.entries.length };
  });
}

function chunkGate(page: Page) {
  const held: string[] = [];
  let armed = false;
  let aborting = false;
  let open: () => void = () => {};
  let current: Promise<void> = Promise.resolve();
  const ready = page.route(CHUNK, async (route) => {
    if (!armed) {
      if (aborting) await route.abort("failed").catch(() => {});
      else await route.continue().catch(() => {});
      return;
    }
    held.push(route.request().url());
    const waiting = current;
    await waiting;
    if (aborting) await route.abort("failed").catch(() => {});
    else await route.continue().catch(() => {});
  });
  return {
    ready,
    held,
    arm() {
      armed = true;
      aborting = false;
      current = new Promise<void>((resolve) => {
        open = resolve;
      });
    },
    heal() {
      aborting = false;
    },
    release(opts: { abort?: boolean } = {}) {
      armed = false;
      aborting = opts.abort === true;
      open();
    },
  };
}

async function clickNav(page: Page, href: string) {
  const visible = page.locator(`a[href="${href}"]:visible`).first();
  if ((await visible.count()) > 0) await visible.click();
  else await page.locator(`a[href="${href}"]`).first().dispatchEvent("click");
}

const loaderRegions = (page: Page) => page.locator('[role="status"]').filter({ hasText: LOADER_TEXT });

async function opacityOf(page: Page) {
  return page.evaluate((text) => {
    const el = Array.from(document.querySelectorAll('[role="status"], .animate-reveal')).find((node) => node.textContent?.includes(text));
    return el ? Number(getComputedStyle(el).opacity) : 0;
  }, LOADER_TEXT);
}

async function startSampler(page: Page) {
  await page.evaluate((text) => {
    const w = window as unknown as { __sample: { mountedAt: number | null; visibleAt: number | null; maxOpacity: number; everMounted: boolean; goneAt: number | null; stop: boolean } };
    w.__sample = { mountedAt: null, visibleAt: null, maxOpacity: 0, everMounted: false, goneAt: null, stop: false };
    const loop = () => {
      const s = w.__sample;
      const el = Array.from(document.querySelectorAll('[role="status"], .animate-reveal')).find((node) => node.textContent?.includes(text));
      const now = performance.now();
      if (el) {
        const opacity = Number(getComputedStyle(el).opacity);
        if (!s.everMounted) {
          s.everMounted = true;
          s.mountedAt = now;
        }
        s.maxOpacity = Math.max(s.maxOpacity, opacity);
        if (opacity > 0 && s.visibleAt === null) s.visibleAt = now;
      } else if (s.everMounted && s.goneAt === null) {
        s.goneAt = now;
      }
      if (!s.stop) requestAnimationFrame(loop);
    };
    loop();
  }, LOADER_TEXT);
}

async function readSampler(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __sample: { mountedAt: number | null; visibleAt: number | null; maxOpacity: number; everMounted: boolean; goneAt: number | null; stop: boolean } };
    w.__sample.stop = true;
    const s = w.__sample;
    return { ...s, visibleDelay: s.mountedAt !== null && s.visibleAt !== null ? s.visibleAt - s.mountedAt : null, shownFor: s.mountedAt !== null && s.goneAt !== null ? s.goneAt - s.mountedAt : null };
  });
}

type Rect = { top: number; left: number; width: number; height: number };
type Layout = { main: Rect; firstCard: Rect | null; grids: Record<string, { cols: number; rect: Rect } | null> };

async function layoutOf(page: Page, grids: Record<string, string>): Promise<Layout> {
  return page.evaluate((selectors) => {
    const rectOf = (el: Element): Rect => {
      const r = el.getBoundingClientRect();
      return { top: Math.round((r.top + window.scrollY) * 10) / 10, left: Math.round(r.left * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 };
    };
    const main = document.querySelector("main")!;
    const card = main.querySelector(".rounded-xl");
    const out: Record<string, { cols: number; rect: Rect } | null> = {};
    for (const [key, selector] of Object.entries(selectors)) {
      const el = document.querySelector(selector);
      out[key] = el ? { cols: getComputedStyle(el).gridTemplateColumns.split(" ").filter((part) => part !== "none").length, rect: rectOf(el) } : null;
    }
    return { main: rectOf(main), firstCard: card ? rectOf(card) : null, grids: out };
  }, grids);
}

function channel(hex: number) {
  const c = hex / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: string) {
  const [r, g, b] = rgb.match(/\d+(\.\d+)?/g)!.map(Number);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(foreground: string, background: string) {
  const [a, b] = [luminance(foreground), luminance(background)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

async function holdOnFirstLoad(page: Page, path: string, theme?: Theme) {
  const gate = chunkGate(page);
  await gate.ready;
  await page.context().clock.setFixedTime(E2E_NOW);
  const payload = JSON.stringify({ state: { state: createNov2026State(new Date("2026-11-24T00:00:00Z")) }, version: 1 });
  await page.addInitScript(
    ([key, value, chosen]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
      if (chosen) window.localStorage.setItem("fintrack:theme", chosen);
    },
    ["fintrack:v1", payload, theme ?? ""] as const,
  );
  gate.arm();
  await page.goto(path, { waitUntil: "domcontentloaded" });
  return gate;
}

for (const target of TARGETS) {
  test(`[M] should show the ${target.name} skeleton while the route chunk is slow, then swap to real content without layout shift`, async ({ page }, testInfo) => {
    const gate = chunkGate(page);
    await gate.ready;
    await seed(page, target.from);
    gate.arm();
    await page.waitForTimeout(900);
    const before = await clsNow(page);
    const sampler = startSampler(page);
    await sampler;
    await clickNav(page, target.to);

    await expect.poll(() => loaderRegions(page).count(), { message: "skeleton region must mount while the chunk is held", timeout: 5000 }).toBe(1);
    await expect.poll(() => opacityOf(page), { message: "skeleton must fade in after the 200ms reveal delay", timeout: 3000 }).toBe(1);
    await page.waitForTimeout(HOLD_MS - 300);

    const region = loaderRegions(page);
    await expect(region).toHaveCount(1);
    await expect(region).toHaveAttribute("aria-busy", "true");
    await expect(region.locator(".sr-only", { hasText: LOADER_TEXT })).toHaveCount(1);
    expect(await page.locator("main h1").count(), "no real heading exists while the skeleton is shown").toBe(0);
    expect(await page.locator("main .animate-pulse").count(), "skeleton blocks exist").toBeGreaterThan(5);
    expect(await page.evaluate(() => document.body.innerText.includes("%") && /\d+\s?%/.test(document.querySelector('[role="status"].animate-reveal')?.textContent ?? "")), "no fake percentages in the skeleton").toBe(false);
    expect(await page.locator("main [role=progressbar]").count(), "no progress bars").toBe(0);
    await shot(page, FLOW, `skeleton-${target.name}`);
    const skeletonLayout = await layoutOf(page, target.grids);

    gate.release();
    await expect(page.locator("main h1")).toContainText(target.heading, { timeout: 10000 });
    await expect(loaderRegions(page)).toHaveCount(0);
    await page.waitForTimeout(400);
    await shot(page, FLOW, `loaded-${target.name}`);
    const loadedLayout = await layoutOf(page, target.grids);
    const after = await clsNow(page);
    const sampled = await readSampler(page);

    const cls = after.total - before.total;
    const lines: string[] = [`${target.name} [${projectName()}] CLS delta=${cls.toFixed(4)} (${after.count - before.count} shift entries) skeleton shown ${sampled.shownFor?.toFixed(0)}ms`];
    expect(cls, `CLS for navigating to ${target.name} must stay under the 'good' 0.1 threshold (measured ${cls.toFixed(4)})`).toBeLessThan(CLS_LIMIT);

    expect(Math.abs(skeletonLayout.main.left - loadedLayout.main.left), "main container left edge is identical in skeleton and loaded states").toBeLessThanOrEqual(MAX_ROUND_PX);
    expect(Math.abs(skeletonLayout.main.width - loadedLayout.main.width), "main container width is identical in skeleton and loaded states").toBeLessThanOrEqual(MAX_ROUND_PX);
    expect(skeletonLayout.firstCard, "skeleton has a card").not.toBeNull();
    expect(loadedLayout.firstCard, "loaded view has a card").not.toBeNull();
    const cardTopDelta = Math.abs(skeletonLayout.firstCard!.top - loadedLayout.firstCard!.top);
    const cardWidthDelta = Math.abs(skeletonLayout.firstCard!.width - loadedLayout.firstCard!.width);
    const cardLeftDelta = Math.abs(skeletonLayout.firstCard!.left - loadedLayout.firstCard!.left);
    lines.push(`  first card top ${skeletonLayout.firstCard!.top} -> ${loadedLayout.firstCard!.top} (delta ${cardTopDelta.toFixed(1)}px), width ${skeletonLayout.firstCard!.width} -> ${loadedLayout.firstCard!.width}, height ${skeletonLayout.firstCard!.height} -> ${loadedLayout.firstCard!.height}`);
    expect(cardTopDelta, `first card top: skeleton ${skeletonLayout.firstCard!.top} vs loaded ${loadedLayout.firstCard!.top}; both share the heading row so more than 8px (about one text line) would be a visible jump`).toBeLessThanOrEqual(8);
    expect(cardLeftDelta, "first card left edge is identical").toBeLessThanOrEqual(MAX_ROUND_PX);
    expect(cardWidthDelta, "first card width is identical").toBeLessThanOrEqual(MAX_ROUND_PX);

    for (const key of Object.keys(target.grids)) {
      const s = skeletonLayout.grids[key];
      const l = loadedLayout.grids[key];
      expect(s, `skeleton must contain the grid '${key}' (${target.grids[key]})`).not.toBeNull();
      expect(l, `loaded view must contain the grid '${key}' (${target.grids[key]})`).not.toBeNull();
      if (!s || !l) continue;
      lines.push(`  grid ${key}: cols ${s.cols} -> ${l.cols}, left ${s.rect.left} -> ${l.rect.left}, width ${s.rect.width} -> ${l.rect.width}, top ${s.rect.top} -> ${l.rect.top} (delta ${Math.abs(s.rect.top - l.rect.top).toFixed(1)}px)`);
      if (key !== "list") expect(s.cols, `grid '${key}' column count at ${projectName()} viewport`).toBe(l.cols);
      expect(Math.abs(s.rect.left - l.rect.left), `grid '${key}' left edge`).toBeLessThanOrEqual(MAX_ROUND_PX);
      expect(Math.abs(s.rect.width - l.rect.width), `grid '${key}' width`).toBeLessThanOrEqual(MAX_ROUND_PX);
    }
    console.log(lines.join("\n"));
    testInfo.annotations.push({ type: "layout", description: lines.join(" | ") });
  });

  test(`[M] should not reveal the ${target.name} loader when the route resolves without a stall`, async ({ page }) => {
    await seed(page, target.from);
    await page.waitForTimeout(1200);
    await startSampler(page);
    await clickNav(page, target.to);
    await page.waitForTimeout(100);
    expect(await opacityOf(page), "at ~100ms no loader may be visible").not.toBeGreaterThan(0);
    await expect(page.locator("main h1")).toContainText(target.heading, { timeout: 10000 });
    await page.waitForTimeout(500);
    const sampled = await readSampler(page);
    expect(sampled.maxOpacity, `loader must never become visible on a fast navigation (mounted=${sampled.everMounted})`).toBe(0);
    await expect(loaderRegions(page)).toHaveCount(0);
  });
}

test("[M] should keep a loader invisible when the chunk resolves within the 200ms reveal delay", async ({ page }) => {
  const gate = chunkGate(page);
  await gate.ready;
  await seed(page, "/");
  gate.arm();
  await page.waitForTimeout(900);
  await startSampler(page);
  await clickNav(page, "/debts");
  await expect.poll(() => gate.held.length, { timeout: 5000 }).toBeGreaterThan(0);
  gate.release();
  await expect(page.locator("main h1")).toContainText("หนี้สิน", { timeout: 10000 });
  await page.waitForTimeout(500);
  const sampled = await readSampler(page);
  console.log(`short stall [${projectName()}]: mounted=${sampled.everMounted} shownFor=${sampled.shownFor} maxOpacity=${sampled.maxOpacity}`);
  if (sampled.shownFor === null) expect(sampled.maxOpacity, "the skeleton never even mounted, so nothing was visible").toBe(0);
  else if (sampled.shownFor < 190) expect(sampled.maxOpacity, `a loader that lived ${sampled.shownFor}ms (< 200ms) must never be visible`).toBe(0);
  else expect(sampled.visibleDelay, `a loader that lived ${sampled.shownFor}ms became visible only after the 200ms delay`).toBeGreaterThanOrEqual(180);
});

test("[M] should reveal the skeleton about 200ms after it mounts and not earlier when the chunk stays slow", async ({ page }) => {
  const gate = chunkGate(page);
  await gate.ready;
  await seed(page, "/");
  gate.arm();
  await page.waitForTimeout(900);
  await startSampler(page);
  await clickNav(page, "/transactions");
  await expect.poll(() => loaderRegions(page).count(), { timeout: 5000 }).toBe(1);
  const early = await opacityOf(page);
  expect(early, "right after mount the skeleton is still transparent").toBe(0);
  await expect.poll(() => opacityOf(page), { timeout: 3000 }).toBe(1);
  await page.waitForTimeout(200);
  gate.release();
  await expect(page.locator("main h1")).toContainText("รายรับ-รายจ่าย", { timeout: 10000 });
  const sampled = await readSampler(page);
  console.log(`reveal delay [${projectName()}]: ${sampled.visibleDelay?.toFixed(0)}ms (spec 200ms)`);
  expect(sampled.visibleDelay, "first visible frame comes after the 200ms CSS delay (frame granularity tolerance 20ms)").toBeGreaterThanOrEqual(180);
  expect(sampled.visibleDelay, "and not unreasonably later than the delay").toBeLessThanOrEqual(400);
});

test("[M] should render the full-screen loader before hydration, centred, with the ring spinner and Thai copy", async ({ page }) => {
  const gate = await holdOnFirstLoad(page, "/debts");
  await expect.poll(() => opacityOf(page), { message: "loader fades in after 200ms", timeout: 5000 }).toBe(1);
  const region = loaderRegions(page);
  await expect(region).toHaveCount(1);
  await expect(region).toContainText(LOADER_TEXT);
  await expect(region).toContainText(LOADER_SUBTEXT);
  await expect(region).toHaveAttribute("aria-busy", "true");
  expect(await region.locator("svg[aria-hidden='true']").count(), "wallet icon is decorative").toBe(1);
  expect(await page.locator("[aria-live]").count(), "no stray aria-live regions").toBe(0);
  expect(await page.evaluate(() => /\d+\s?%/.test(document.body.innerText)), "no percentage text").toBe(false);

  const geometry = await region.evaluate((root) => {
    const ring = root.querySelector(".animate-spin") as HTMLElement;
    const holder = ring.parentElement as HTMLElement;
    const holderRect = holder.getBoundingClientRect();
    const style = getComputedStyle(ring);
    const wallet = root.querySelector("svg") as SVGElement;
    const walletRect = wallet.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    const dots = Array.from(root.querySelectorAll(".animate-dot")).map((dot) => ({ name: getComputedStyle(dot).animationName, delay: getComputedStyle(dot).animationDelay, duration: getComputedStyle(dot).animationDuration }));
    return {
      holder: { width: holderRect.width, height: holderRect.height, cx: holderRect.left + holderRect.width / 2, cy: holderRect.top + holderRect.height / 2 },
      border: style.borderTopWidth,
      spinName: style.animationName,
      spinDuration: style.animationDuration,
      spinIteration: style.animationIterationCount,
      walletAnimation: getComputedStyle(wallet).animationName,
      walletParentAnimation: getComputedStyle(wallet.parentElement as Element).animationName,
      wallet: { cx: walletRect.left + walletRect.width / 2, cy: walletRect.top + walletRect.height / 2 },
      root: { cx: rootRect.left + rootRect.width / 2, width: rootRect.width, height: rootRect.height },
      dots,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  });
  console.log(`full-screen loader [${projectName()}] ${JSON.stringify(geometry)}`);
  expect(geometry.holder.width, "ring diameter within 64-76px").toBeGreaterThanOrEqual(64);
  expect(geometry.holder.width).toBeLessThanOrEqual(76);
  expect(geometry.holder.height).toBe(geometry.holder.width);
  expect(geometry.border).toBe("2px");
  expect(geometry.spinName).toBe("spin");
  expect(geometry.spinDuration).toBe("1s");
  expect(geometry.spinIteration).toBe("infinite");
  expect(geometry.walletAnimation, "wallet icon is static").toBe("none");
  expect(geometry.walletParentAnimation, "wallet holder is static").toBe("none");
  expect(Math.abs(geometry.wallet.cx - geometry.holder.cx), "wallet is centred horizontally in the ring").toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.wallet.cy - geometry.holder.cy), "wallet is centred vertically in the ring").toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.holder.cx - geometry.viewport.width / 2), "ring horizontally centred on the viewport").toBeLessThanOrEqual(8);
  expect(Math.abs(geometry.holder.cy - geometry.viewport.height / 2), "ring block vertically centred near the viewport middle (text sits below the ring)").toBeLessThanOrEqual(geometry.viewport.height * 0.2);
  expect(geometry.dots.map((dot) => dot.name)).toEqual(["ft-dot", "ft-dot", "ft-dot"]);
  expect(geometry.dots.map((dot) => dot.delay)).toEqual(["0s", "0.2s", "0.4s"]);
  await shot(page, FLOW, "fullscreen-loader");

  gate.release();
  await expect(page.getByTestId("month-label")).toBeVisible({ timeout: 15000 });
  await expect(loaderRegions(page)).toHaveCount(0);
});

test("[M] should not show the full-screen loader at all when the document and scripts load promptly", async ({ page }) => {
  await page.context().clock.setFixedTime(E2E_NOW);
  await page.addInitScript(() => {
    const w = window as unknown as { __everVisible: boolean };
    w.__everVisible = false;
    const loop = () => {
      const el = Array.from(document.querySelectorAll('[role="status"], .animate-reveal')).find((node) => node.textContent?.includes("กำลังโหลดข้อมูล"));
      if (el && Number(getComputedStyle(el).opacity) > 0) w.__everVisible = true;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  await seed(page, "/transactions");
  await page.waitForTimeout(600);
  const visible = await page.evaluate(() => (window as unknown as { __everVisible: boolean }).__everVisible);
  expect(visible, "a local-storage load completes well under 200ms of loader reveal, so the loader never appears").toBe(false);
});

for (const theme of ["light", "dark"] as const) {
  test(`[M] should render a readable full-screen loader with at least 4.5:1 secondary text contrast in ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const gate = await holdOnFirstLoad(page, "/planner", theme);
    await expect.poll(() => opacityOf(page), { timeout: 5000 }).toBe(1);
    const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    expect(dark, `theme class matches ${theme}`).toBe(theme === "dark");
    const region = loaderRegions(page);
    const background = await rgbOf(region, "backgroundColor");
    const secondary = await rgbOf(region.getByText(LOADER_SUBTEXT, { exact: true }), "color");
    const primary = await rgbOf(region.getByText(LOADER_TEXT, { exact: true }), "color");
    const secondaryRatio = contrast(secondary.rgb, background.rgb);
    const primaryRatio = contrast(primary.rgb, background.rgb);
    console.log(`loader contrast ${theme} [${projectName()}]: secondary ${secondary.rgb} on ${background.rgb} = ${secondaryRatio.toFixed(2)}:1, primary ${primary.rgb} = ${primaryRatio.toFixed(2)}:1`);
    expect(secondaryRatio, `secondary text ${secondary.rgb} on ${background.rgb}`).toBeGreaterThanOrEqual(4.5);
    expect(primaryRatio, `primary text ${primary.rgb} on ${background.rgb}`).toBeGreaterThanOrEqual(4.5);
    await shot(page, FLOW, "fullscreen-loader", theme);
    gate.release();
    await expect(page.getByTestId("month-label")).toBeVisible({ timeout: 15000 });
  });

  test(`[M] should render a visible skeleton with readable chrome in ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const gate = chunkGate(page);
    await gate.ready;
    await seed(page, "/", { theme });
    await setTheme(page, theme);
    gate.arm();
    await page.waitForTimeout(900);
    await clickNav(page, "/debts");
    await expect.poll(() => opacityOf(page), { timeout: 5000 }).toBe(1);
    const block = page.locator("main .animate-pulse").first();
    const card = page.locator("main .rounded-xl").first();
    const blockBackground = await rgbOf(block, "backgroundColor");
    const cardBackground = await rgbOf(card, "backgroundColor");
    const pageBackground = await rgbOf(page.locator("body"), "backgroundColor");
    const blockVsCard = contrast(blockBackground.rgb, cardBackground.rgb);
    const cardVsPage = contrast(cardBackground.rgb, pageBackground.rgb);
    console.log(`skeleton ${theme} [${projectName()}]: block ${blockBackground.rgb} on card ${cardBackground.rgb} = ${blockVsCard.toFixed(2)}:1, card on page ${pageBackground.rgb} = ${cardVsPage.toFixed(2)}:1`);
    expect(blockVsCard, "skeleton block must be distinguishable from the card").toBeGreaterThan(1.02);
    const headerSecondary = await rgbOf(page.locator("header").getByText("Personal Finance Dashboard").or(page.locator("header .text-muted").first()).first(), "color");
    expect(contrast(headerSecondary.rgb, pageBackground.rgb), "header secondary text stays readable while the skeleton is shown").toBeGreaterThanOrEqual(4.5);
    await shot(page, FLOW, "skeleton-debts", theme);
    gate.release();
    await expect(page.locator("main h1")).toContainText("หนี้สิน", { timeout: 10000 });
  });
}

test("[M] should disable spin, pulse and dot animations but keep content readable when reduced motion is requested", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const gate = await holdOnFirstLoad(page, "/debts");
  await expect.poll(() => opacityOf(page), { message: "loader still appears (readable) under reduced motion", timeout: 5000 }).toBe(1);
  const loader = await page.evaluate(() => {
    const root = document.querySelector('[role="status"]') as HTMLElement;
    const names = (selector: string) => Array.from(root.querySelectorAll(selector)).map((el) => ({ name: getComputedStyle(el).animationName, opacity: getComputedStyle(el).opacity }));
    return { spin: names(".animate-spin"), dots: names("span.rounded-full.size-1\\.5"), text: root.textContent };
  });
  console.log(`reduced-motion loader [${projectName()}]: ${JSON.stringify(loader)}`);
  expect(loader.spin.length).toBeGreaterThan(0);
  for (const spin of loader.spin) expect(spin.name, "spinner animation is disabled").toBe("none");
  expect(loader.dots.length).toBe(3);
  for (const dot of loader.dots) {
    expect(dot.name, "dot animation is disabled").toBe("none");
    expect(Number(dot.opacity), "static dots stay visible").toBeGreaterThan(0.3);
  }
  expect(loader.text).toContain(LOADER_TEXT);
  expect(loader.text).toContain(LOADER_SUBTEXT);
  await shot(page, FLOW, "reduced-motion-fullscreen-loader");
  gate.release();
  await expect(page.getByTestId("month-label")).toBeVisible({ timeout: 15000 });

});

test("[M] should not pulse skeleton blocks but keep their fill when reduced motion is requested", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const gate = chunkGate(page);
  await gate.ready;
  await seed(page, "/");
  gate.arm();
  await page.waitForTimeout(900);
  await clickNav(page, "/transactions");
  await expect.poll(() => opacityOf(page), { timeout: 5000 }).toBe(1);
  const skeletonNames = await page.evaluate(() => Array.from(document.querySelectorAll("main .animate-pulse")).map((el) => getComputedStyle(el).animationName));
  expect(skeletonNames.length, "skeleton blocks present").toBeGreaterThan(5);
  expect(new Set(skeletonNames), "no skeleton block pulses under reduced motion").toEqual(new Set(["none"]));
  expect(await page.locator("main .animate-pulse").first().evaluate((el) => getComputedStyle(el).backgroundColor), "static skeleton blocks keep their fill").not.toBe("rgba(0, 0, 0, 0)");
  await shot(page, FLOW, "reduced-motion-skeleton");
  gate.release();
  await expect(page.locator("main h1")).toContainText("รายรับ-รายจ่าย", { timeout: 10000 });
});

test("[M] should animate spin, pulse and dots when reduced motion is not requested", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const gate = await holdOnFirstLoad(page, "/debts");
  await expect.poll(() => opacityOf(page), { timeout: 5000 }).toBe(1);
  const loader = await page.evaluate(() => {
    const root = document.querySelector('[role="status"]') as HTMLElement;
    return {
      spin: Array.from(root.querySelectorAll(".animate-spin")).map((el) => getComputedStyle(el).animationName),
      dots: Array.from(root.querySelectorAll(".animate-dot")).map((el) => getComputedStyle(el).animationName),
    };
  });
  expect(loader.spin).toEqual(["spin"]);
  expect(loader.dots).toEqual(["ft-dot", "ft-dot", "ft-dot"]);
  gate.release();
  await expect(page.getByTestId("month-label")).toBeVisible({ timeout: 15000 });
});

test("[M] should pulse skeleton blocks when reduced motion is not requested", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const gate = chunkGate(page);
  await gate.ready;
  await seed(page, "/");
  gate.arm();
  await page.waitForTimeout(900);
  await clickNav(page, "/transactions");
  await expect.poll(() => opacityOf(page), { timeout: 5000 }).toBe(1);
  const pulses = await page.evaluate(() => Array.from(document.querySelectorAll("main .animate-pulse")).map((el) => getComputedStyle(el).animationName));
  expect(new Set(pulses)).toEqual(new Set(["pulse"]));
  gate.release();
  await expect(page.locator("main h1")).toContainText("รายรับ-รายจ่าย", { timeout: 10000 });
});

async function failRouteChunk(page: Page, problems: string[]) {
  const gate = chunkGate(page);
  await gate.ready;
  await seed(page, "/");
  gate.arm();
  await page.waitForTimeout(900);
  await clickNav(page, "/debts");
  await expect.poll(() => opacityOf(page), { message: "skeleton shows while the chunk is pending", timeout: 5000 }).toBe(1);
  await shot(page, FLOW, "error-1-skeleton");
  gate.release({ abort: true });
  const alert = page.getByRole("alert").filter({ hasText: "โหลดหน้านี้ไม่สำเร็จ" });
  await expect(alert).toBeVisible({ timeout: 15000 });
  const unexpected = problems.filter((entry) => !/Failed to load resource|Failed to load chunk|ChunkLoadError|ERR_FAILED/.test(entry));
  expect(unexpected, "only the induced chunk failures may be logged").toEqual([]);
  return { gate, alert };
}

test("[M] should surface the project Thai error UI instead of the Next default when the route chunk fails to load", async ({ page, problems }) => {
  const { gate, alert } = await failRouteChunk(page, problems);
  await expect(page.getByText("This page couldn’t load")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reload" })).toHaveCount(0);
  await expect(loaderRegions(page)).toHaveCount(0);
  await expect(alert).toContainText("เกิดข้อผิดพลาดขณะแสดงหน้านี้");
  await expect(alert).toContainText("ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่");
  await expect(alert.getByRole("button", { name: "ลองใหม่" })).toBeEnabled();
  await shot(page, FLOW, "error-2-thai-error");
  problems.splice(0);
  gate.heal();
  await page.reload();
  await expect(page.locator("main h1")).toContainText("หนี้สิน", { timeout: 15000 });
  await shot(page, FLOW, "error-3-recovered-by-full-reload");
});

test("[M] should recover the page when the retry button is pressed after the network is healed", async ({ page, problems }) => {
  const { gate, alert } = await failRouteChunk(page, problems);
  problems.splice(0);
  gate.heal();
  await alert.getByRole("button", { name: "ลองใหม่" }).click();
  await expect(page.locator("main h1"), "retry (reset) must bring the debts page back without a manual reload").toContainText("หนี้สิน", { timeout: 8000 });
  await expect(page.getByRole("alert").filter({ hasText: "โหลดหน้านี้ไม่สำเร็จ" })).toHaveCount(0);
  await shot(page, FLOW, "error-4-recovered-by-retry");
});

test("[M] should not offer the boot LoadError retry in local-storage mode because the cloud boot error is unreachable", async ({ page }) => {
  await seed(page, "/");
  await expect(page.getByRole("button", { name: "ลองใหม่" })).toHaveCount(0);
  await expect(page.getByText("ซิงก์ข้อมูลไม่สำเร็จ โหลดข้อมูลจากบัญชีไม่ได้")).toHaveCount(0);
  await expect(page.locator('[role="alert"]').filter({ hasText: /\S/ })).toHaveCount(0);
});

test("[M] should have no login form buttons to put in a loading state when Supabase env is empty", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "เข้าสู่ระบบ" })).toBeVisible();
  await expect(page.getByText("ยังไม่ได้ตั้งค่า Supabase")).toBeVisible();
  await expect(page.getByRole("button", { name: "เข้าสู่ระบบด้วย Google" })).toHaveCount(0);
  await expect(page.locator("form")).toHaveCount(0);
  await shot(page, FLOW, "login-unconfigured");
});

function renderHeaderBadge(status: "saved" | "saving") {
  const store = createCloudStore(
    { kind: "ready", userId: "00000000-0000-4000-8000-000000000001", state: createNov2026State(new Date("2026-11-24T00:00:00Z")) },
    { storage: () => null, subscribeStorage: () => () => {} },
    { getClient: () => ({}) as never, save: async () => {}, createSettings: async () => true },
    "2026-11-24",
  );
  store.setState({ syncStatus: status });
  store.getInitialState = () => store.getState();
  return renderToStaticMarkup(createElement(StoreContext.Provider, { value: store }, createElement(SyncBadge)));
}

async function injectedWidth(page: Page, markup: string) {
  return page.evaluate((html) => {
    document.body.innerHTML = `<div id="probe" style="display:inline-flex;padding:16px">${html}</div>`;
    const target = document.querySelector("#probe > *") as HTMLElement;
    const rect = target.getBoundingClientRect();
    return { width: rect.width, height: rect.height, x: rect.left, y: rect.top, text: target.innerText };
  }, markup);
}

test("[M] should keep the Button the same width when switching between idle and loading with the real stylesheet", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "เข้าสู่ระบบ" })).toBeVisible();
  const cases: { idle: string; busy: string; variant: "primary" | "secondary"; fullWidth: boolean }[] = [
    { idle: "เข้าสู่ระบบ", busy: "กำลังเข้าสู่ระบบ…", variant: "primary", fullWidth: true },
    { idle: "สมัครสมาชิก", busy: "กำลังสมัครสมาชิก…", variant: "primary", fullWidth: true },
    { idle: "เข้าสู่ระบบด้วย Google", busy: "กำลังเชื่อมต่อ Google…", variant: "secondary", fullWidth: true },
    { idle: "สร้างรหัสเชื่อม LINE", busy: "กำลังสร้างรหัส…", variant: "primary", fullWidth: false },
    { idle: "สร้างรหัสใหม่", busy: "กำลังสร้างรหัส…", variant: "primary", fullWidth: false },
    { idle: "ลองใหม่", busy: "กำลังโหลดใหม่…", variant: "secondary", fullWidth: false },
  ];
  const lines: string[] = [];
  for (const entry of cases) {
    const className = entry.fullWidth ? "w-full" : undefined;
    const idle = renderToStaticMarkup(createElement(Button, { variant: entry.variant, className, loadingLabel: entry.busy }, entry.idle));
    const busy = renderToStaticMarkup(createElement(Button, { variant: entry.variant, className, loading: true, loadingLabel: entry.busy }, entry.idle));
    const idleBox = await injectedWidth(page, `<div style="width:360px">${idle}</div>`);
    const idleButton = await page.evaluate(() => {
      const el = document.querySelector("#probe button") as HTMLElement;
      const r = el.getBoundingClientRect();
      return { width: r.width, height: r.height };
    });
    await injectedWidth(page, `<div style="width:360px">${busy}</div>`);
    const busyButton = await page.evaluate(() => {
      const el = document.querySelector("#probe button") as HTMLButtonElement;
      const r = el.getBoundingClientRect();
      const label = el.querySelector("span.invisible") as HTMLElement | null;
      return { width: r.width, height: r.height, disabled: el.disabled, busy: el.getAttribute("aria-busy"), idleLabelVisibility: label ? getComputedStyle(label).visibility : null, overlayText: el.innerText.trim() };
    });
    lines.push(`${entry.idle} -> ${entry.busy}: width ${idleButton.width} -> ${busyButton.width}, height ${idleButton.height} -> ${busyButton.height}`);
    expect(idleBox.text).toContain(entry.idle);
    expect(busyButton.disabled, "loading button is disabled").toBe(true);
    expect(busyButton.busy, "loading button has aria-busy").toBe("true");
    expect(busyButton.idleLabelVisibility, "idle label is kept but invisible to reserve width").toBe("hidden");
    expect(busyButton.overlayText, "the loading label is what the user sees").toContain(entry.busy);
    expect(busyButton.height, `height of "${entry.idle}" button`).toBe(idleButton.height);
    expect(Math.abs(busyButton.width - idleButton.width), `"${entry.idle}" button width idle ${idleButton.width} vs loading ${busyButton.width}`).toBeLessThanOrEqual(0.05);
  }
  console.log(`button width idle vs loading [${projectName()}]\n${lines.join("\n")}`);
  await shot(page, FLOW, "button-loading-states");
});

test("[M] should render the LoadError retry block with the real stylesheet, centred and readable", async ({ page }) => {
  await page.goto("/login");
  const idle = renderToStaticMarkup(createElement(LoadError, { title: "ซิงก์ข้อมูลไม่สำเร็จ โหลดข้อมูลจากบัญชีไม่ได้", message: "เครือข่ายขัดข้อง", hint: "ระบบยังไม่แตะข้อมูลในบัญชีของคุณ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่", onRetry: () => {} }));
  const retrying = renderToStaticMarkup(createElement(LoadError, { title: "ซิงก์ข้อมูลไม่สำเร็จ โหลดข้อมูลจากบัญชีไม่ได้", message: "เครือข่ายขัดข้อง", hint: "ระบบยังไม่แตะข้อมูลในบัญชีของคุณ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่", onRetry: () => {}, retrying: true }));
  await page.evaluate((html) => {
    document.body.innerHTML = `<div class="grid min-h-dvh place-items-center px-4">${html}</div>`;
  }, idle);
  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible();
  const idleButton = await page.getByRole("button", { name: "ลองใหม่" }).boundingBox();
  const alertBox = await alert.boundingBox();
  const viewport = page.viewportSize()!;
  expect(Math.abs(alertBox!.x + alertBox!.width / 2 - viewport.width / 2), "error block centred horizontally").toBeLessThanOrEqual(2);
  expect(alertBox!.width, "error block never exceeds the viewport").toBeLessThanOrEqual(viewport.width);
  const scroll = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll.scroll, "no horizontal overflow").toBeLessThanOrEqual(scroll.client);
  const background = await rgbOf(page.locator("body"), "backgroundColor");
  const muted = await rgbOf(alert.locator("p.text-muted").first(), "color");
  const danger = await rgbOf(alert.locator("p.font-medium"), "color");
  console.log(`LoadError contrast [${projectName()}]: muted ${contrast(muted.rgb, background.rgb).toFixed(2)}:1, danger title ${contrast(danger.rgb, background.rgb).toFixed(2)}:1`);
  expect(contrast(muted.rgb, background.rgb)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(danger.rgb, background.rgb)).toBeGreaterThanOrEqual(4.5);
  await shot(page, FLOW, "load-error-idle");
  await page.evaluate((html) => {
    document.body.innerHTML = `<div class="grid min-h-dvh place-items-center px-4">${html}</div>`;
  }, retrying);
  const busyButton = page.getByRole("button").first();
  await expect(busyButton).toBeDisabled();
  await expect(busyButton).toHaveAttribute("aria-busy", "true");
  await expect(busyButton).toContainText("กำลังโหลดใหม่…");
  const busyBox = await busyButton.boundingBox();
  console.log(`LoadError retry button [${projectName()}]: ${idleButton!.width}x${idleButton!.height} -> ${busyBox!.width}x${busyBox!.height}`);
  expect(busyBox!.height).toBe(idleButton!.height);
  expect(Math.abs(busyBox!.width - idleButton!.width), `retry button idle ${idleButton!.width} vs retrying ${busyBox!.width}`).toBeLessThanOrEqual(0.05);
  await shot(page, FLOW, "load-error-retrying");
});

test("[M] should keep the cloud SyncBadge cell width stable between settled and saving states with the real stylesheet", async ({ page }) => {
  await page.goto("/login");
  const saved = await injectedWidth(page, renderHeaderBadge("saved"));
  const saving = await injectedWidth(page, renderHeaderBadge("saving"));
  const overlay = await page.evaluate(() => {
    const cell = document.querySelector("#probe > span") as HTMLElement;
    const children = Array.from(cell.children) as HTMLElement[];
    return children.map((child) => ({ text: child.innerText.trim(), role: child.getAttribute("role"), ariaHidden: child.getAttribute("aria-hidden"), left: child.getBoundingClientRect().left, width: child.getBoundingClientRect().width }));
  });
  console.log(`SyncBadge cell [${projectName()}]: saved ${saved.width}x${saved.height} "${saved.text}" -> saving ${saving.width}x${saving.height} "${saving.text}" children=${JSON.stringify(overlay)}`);
  expect(saving.height, "saving cell keeps the same height").toBe(saved.height);
  expect(overlay.length, "saving state holds settled badge + indicator in one grid cell").toBe(2);
  expect(overlay[1].text).toContain(SYNC_TEXT);
  expect(overlay[0].ariaHidden, "settled badge is hidden from AT while indicator speaks").toBe("true");
  const spacerCell = await injectedWidth(page, renderHeaderBadge("saved"));
  const idleChildren = await page.evaluate(() => Array.from((document.querySelector("#probe > span") as HTMLElement).children).map((child) => ({ visibility: getComputedStyle(child).visibility, ariaHidden: child.getAttribute("aria-hidden"), role: child.getAttribute("role") })));
  console.log(`SyncBadge idle slots [${projectName()}]: ${JSON.stringify(idleChildren)} width ${spacerCell.width}`);
  expect(idleChildren.length, "idle cell holds the badge and a spacer").toBe(2);
  expect(idleChildren[1].visibility, "spacer is invisible").toBe("hidden");
  expect(idleChildren[1].ariaHidden, "spacer is aria-hidden").toBe("true");
  expect(idleChildren[1].role, "spacer is not a status").toBeNull();
  expect(saving.width, `header SyncBadge width must not change when saving starts (saved ${saved.width}px, saving ${saving.width}px)`).toBeLessThanOrEqual(saved.width + 0.05);
  expect(Math.abs(saving.width - saved.width), "idle and saving widths are equal").toBeLessThanOrEqual(0.05);
});

test("[M] should never show the syncing indicator or shift the header when local edits happen", async ({ page }) => {
  await seed(page, "/transactions");
  const watchHeader = () => page.evaluate(() => {
    const w = window as unknown as { __syncSeen: string[]; __syncObserver: MutationObserver };
    w.__syncSeen = [];
    const scan = () => {
      const header = document.querySelector("header");
      if (header?.textContent?.includes("กำลังซิงค์")) w.__syncSeen.push(header.textContent);
    };
    w.__syncObserver = new MutationObserver(scan);
    w.__syncObserver.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    scan();
  });
  const seenBefore = async () => page.evaluate(() => (window as unknown as { __syncSeen: string[] }).__syncSeen);
  await watchHeader();

  const header = page.locator("header");
  const badge = header.locator('[role="status"]').first();
  const snapshot = async () => {
    const h = await header.boundingBox();
    const b = await badge.boundingBox();
    const m = await page.getByTestId("month-label").boundingBox();
    const text = (await badge.innerText()).trim();
    return { h, b, m, text };
  };
  const idle = await snapshot();
  expect(idle.text).not.toContain("กำลังซิงค์");
  expect(await header.locator("[aria-busy]").count()).toBe(0);

  const edits: string[] = [];
  const remember = async (label: string) => {
    const now = await snapshot();
    edits.push(label);
    expect(now.text, `badge text after ${label}`).not.toBe(SYNC_TEXT);
    expect(now.text, `badge text after ${label}`).not.toContain("กำลังซิงค์");
    expect(now.h, `header box after ${label}`).toEqual(idle.h);
    expect(now.b, `badge box after ${label}`).toEqual(idle.b);
    expect(now.m, `month selector box after ${label}`).toEqual(idle.m);
    expect(await header.locator("[aria-busy]").count(), `no busy marker in header after ${label}`).toBe(0);
  };

  for (const note of ["loading-a", "loading-b", "loading-c"]) {
    await page.getByRole("button", { name: "เพิ่มรายการ", exact: true }).first().click();
    const add = page.getByRole("dialog", { name: "เพิ่มรายการ", exact: true });
    await add.getByLabel("จำนวนเงิน (บาท)").fill("10");
    await add.getByLabel("หมายเหตุ").fill(note);
    await add.getByRole("button", { name: "บันทึก", exact: true }).click();
    await expect(add).toBeHidden();
    await remember(`adding ${note}`);
  }
  await shot(page, FLOW, "header-after-edits");

  const seenFirst = await seenBefore();
  await page.goto("/debts");
  await expect(page.getByTestId("month-label")).toBeVisible();
  await watchHeader();
  const card = page.getByText("PN-001 · PayNext").locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await card.getByRole("button", { name: "Mark as Paid", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "ยืนยันการชำระ" });
  await confirm.getByRole("button", { name: "ยืนยันชำระ", exact: true }).click();
  await expect(confirm).toBeHidden();
  const afterPay = await snapshot();
  expect(afterPay.text).not.toContain("กำลังซิงค์");
  edits.push("mark as paid");

  const seen = [...seenFirst, ...(await seenBefore())];
  expect(seen, "the header text never contained the syncing label at any DOM mutation").toEqual([]);
  expect(edits.length).toBe(4);
  console.log(`header badge [${projectName()}]: idle ${JSON.stringify(idle.b)} text "${idle.text}", never changed across ${edits.join(", ")}`);
});
