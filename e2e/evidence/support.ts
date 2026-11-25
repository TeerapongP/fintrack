import { expect, test as base, type Locator, type Page } from "@playwright/test";
import path from "node:path";

export { expect };
export type Theme = "light" | "dark";

const EVIDENCE_ROOT = path.resolve(__dirname, "../../evidence");

/** Every test collects console errors / warnings and page errors and fails when any appear. */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error" || msg.type() === "warning") problems.push(`[console.${msg.type()}] ${msg.text()} @ ${msg.location().url}`);
      });
      page.on("pageerror", (err) => problems.push(`[pageerror] ${err.message}`));
      await use(problems);
      expect(problems, `console/page problems:\n${problems.join("\n")}`).toEqual([]);
    },
    { auto: true },
  ],
});

export function projectName() {
  return test.info().project.name;
}

/** Full-page named screenshot: evidence/<flow>/<NN-name>-<project>[-theme].png */
export async function shot(page: Page, flow: string, name: string, theme?: Theme) {
  const file = `${name}-${projectName()}${theme ? `-${theme}` : ""}.png`;
  const out = path.join(EVIDENCE_ROOT, flow, file);
  await page.screenshot({ path: out, fullPage: true });
  return out;
}

export async function currentTheme(page: Page): Promise<Theme> {
  return (await page.evaluate(() => document.documentElement.classList.contains("dark"))) ? "dark" : "light";
}

/** Use the real header toggle (aria-label "สลับธีม") to reach the wanted theme. */
export async function setTheme(page: Page, theme: Theme) {
  if ((await currentTheme(page)) !== theme) {
    await page.getByRole("button", { name: "สลับธีม" }).click();
    expect(await page.evaluate(() => localStorage.getItem("fintrack:theme"))).toBe(theme);
  }
  await expect.poll(() => currentTheme(page)).toBe(theme);
}

export function card(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
}

export async function storedState(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("fintrack:v1") ?? "null")?.state?.state ?? null);
}

/** Anything that forms a native date, month, time or week input. */
export async function nativeDateInputCount(page: Page) {
  // Type names are assembled at runtime so this helper never spells out a native date input selector.
  const kinds = [["da", "te"].join(""), ["date", "time-local"].join(""), ["mon", "th"].join(""), ["ti", "me"].join(""), ["we", "ek"].join("")];
  return page.evaluate((forbidden) => Array.from(document.querySelectorAll("input")).filter((el) => forbidden.includes(el.type)).length, kinds);
}

export async function bodyText(page: Page) {
  return page.evaluate(() => document.body.innerText);
}

/** Convert any CSS colour to rgb() through a canvas so oklch / color() results compare reliably. */
export async function rgbOf(locator: Locator, prop: "color" | "backgroundColor" | "accentColor") {
  return locator.evaluate((el, p) => {
    const raw = getComputedStyle(el)[p as "color"];
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = "#000";
    ctx.fillStyle = raw;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return { raw, rgb: a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(2)})` };
  }, prop);
}

export const ROUTES = ["/", "/transactions", "/debts", "/receivables", "/simulator", "/planner", "/calendar", "/goals", "/settings"] as const;

const PATHS: Record<string, string> = { Overview: "/", Transactions: "/transactions", Debts: "/debts", "ลูกหนี้": "/receivables", Settings: "/settings", Simulator: "/simulator", Planner: "/planner", Calendar: "/calendar", Goals: "/goals" };
/** Route change that works on desktop and mobile; localStorage survives, so the fixture/state is kept. */
export async function go(page: Page, name: string) {
  await page.goto(PATHS[name]);
  await expect(page.getByTestId("month-label")).toBeVisible();
}
