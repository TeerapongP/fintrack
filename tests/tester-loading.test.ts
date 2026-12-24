import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui";
import { DEFAULT_LOADING_LABEL, guardLoadingClick, isButtonDisabled } from "@/components/ui/button-loader";
import { FullScreenLoader } from "@/components/ui/fullscreen-loader";
import { isChunkLoadError } from "@/lib/chunk-error";
import { LoadError } from "@/components/ui/load-error";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { badgeStatusUnderIndicator, isBackgroundSyncing, SYNC_INDICATOR_TEXT, SyncIndicator } from "@/components/ui/sync-indicator";
import { DashboardSkeleton, PageSkeleton, PlannerSkeleton } from "@/components/skeletons/dashboard-skeleton";
import { DebtSkeleton } from "@/components/skeletons/debt-skeleton";
import { PageHeadingSkeleton, Skeleton, SkeletonRegion } from "@/components/skeletons/skeleton";
import { TransactionSkeleton } from "@/components/skeletons/transaction-skeleton";
import { SyncBadge, syncLabelOf } from "@/features/finance/components/sync-provider";
import { createCloudStore, createLocalStore, type BrowserDeps } from "@/features/finance/store/create-stores";
import { StoreContext } from "@/features/finance/store/store";
import type { SyncBackend, SyncStatus } from "@/features/finance/data/sync";
import { createNov2026State } from "./fixtures/nov-2026";
import { TODAY } from "./helpers/clock";

const ROOT = join(__dirname, "..");
const ALL_STATUSES: SyncStatus[] = ["local", "loading", "saved", "saving", "error"];
const ALL_BACKENDS: SyncBackend[] = ["local", "cloud"];
const EFFECT_NAMES = ["Effect", "LayoutEffect", "InsertionEffect"].map((name) => `use${name}`);
const HEX_COLOUR = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/;

const read = (relative: string) => readFileSync(join(ROOT, relative), "utf8");
const html = (component: unknown, props?: Record<string, unknown>) => renderToStaticMarkup(createElement(component as ComponentType<Record<string, unknown>>, props ?? {}));
const textOf = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const count = (haystack: string, needle: string | RegExp) => (typeof needle === "string" ? haystack.split(needle).length - 1 : (haystack.match(needle) ?? []).length);
const listTsx = (relativeDir: string): string[] => readdirSync(join(ROOT, relativeDir), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? listTsx(join(relativeDir, entry.name)) : entry.name.endsWith(".tsx") ? [join(relativeDir, entry.name).replaceAll("\\", "/")] : []));

const LOADING_ROUTES = listTsx("src/app").filter((file) => file.endsWith("loading.tsx"));
const SOURCE_FILES = [
  ...listTsx("src/components/ui"),
  ...listTsx("src/components/skeletons"),
  ...LOADING_ROUTES,
  "src/app/error.tsx",
  "src/components/ui.tsx",
  "src/components/app-shell.tsx",
  "src/features/auth/login-form.tsx",
  "src/features/finance/components/settings-view.tsx",
  "src/features/finance/components/net-worth-view.tsx",
  "src/features/finance/components/transactions-view.tsx",
  "src/features/finance/components/sync-provider.tsx",
  "src/features/finance/store/store-provider.tsx",
];

const SKELETONS: [string, ComponentType][] = [
  ["DashboardSkeleton", DashboardSkeleton],
  ["DebtSkeleton", DebtSkeleton],
  ["TransactionSkeleton", TransactionSkeleton],
  ["PlannerSkeleton", PlannerSkeleton],
  ["PageSkeleton", PageSkeleton],
];

function emptyBrowser(): BrowserDeps {
  return { storage: () => null, subscribeStorage: () => () => {} };
}

function badgeMarkup(backend: SyncBackend, syncStatus: SyncStatus): string {
  const store =
    backend === "cloud"
      ? createCloudStore(
          { kind: "ready", userId: "00000000-0000-4000-8000-000000000001", state: createNov2026State(new Date("2026-11-24T00:00:00Z")) },
          emptyBrowser(),
          { getClient: () => ({}) as never, save: vi.fn(async () => {}), createSettings: vi.fn(async () => true) },
          TODAY,
        )
      : createLocalStore(emptyBrowser(), TODAY);
  store.setState({ syncStatus });
  store.getInitialState = () => store.getState();
  return renderToStaticMarkup(createElement(StoreContext.Provider, { value: store }, createElement(SyncBadge)));
}

describe("FullScreenLoader markup contract", () => {
  const markup = html(FullScreenLoader);

  it("should render exactly one role=status region when announced", () => {
    expect(count(markup, 'role="status"')).toBe(1);
  });

  it("should render zero status regions and hide itself from assistive tech when announce is false", () => {
    const silent = html(FullScreenLoader, { announce: false });
    expect(count(silent, 'role="status"')).toBe(0);
    expect(silent).toContain('aria-hidden="true"');
    expect(silent).not.toContain("aria-busy");
  });

  it("should not declare any aria-live region when rendered", () => {
    expect(markup).not.toContain("aria-live");
  });

  it("should render both required Thai strings when rendered with defaults", () => {
    expect(textOf(markup)).toContain("กำลังโหลดข้อมูล");
    expect(textOf(markup)).toContain("กำลังเตรียมข้อมูลการเงินของคุณ");
  });

  it("should accept custom copy when title and description are passed", () => {
    const custom = html(FullScreenLoader, { title: "หัวข้อ", description: "คำอธิบาย" });
    expect(textOf(custom)).toContain("หัวข้อ");
    expect(textOf(custom)).toContain("คำอธิบาย");
    expect(textOf(custom)).not.toContain("กำลังโหลดข้อมูล");
  });

  it("should reveal through animate-reveal starting from opacity-0 when rendered", () => {
    expect(markup).toContain("animate-reveal");
    expect(markup).toContain("opacity-0");
  });

  it("should mark the spinner and the wallet icon as decorative when rendered", () => {
    expect(markup).toMatch(/<span aria-hidden="true" class="relative inline-flex/);
    expect(markup).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("should size the ring between 64 and 76 pixels with a 2px border when rendered", () => {
    const size = Number(markup.match(/width:(\d+)px;height:(\d+)px/)?.[1]);
    expect(size).toBeGreaterThanOrEqual(64);
    expect(size).toBeLessThanOrEqual(76);
    expect(markup.match(/width:(\d+)px;height:(\d+)px/)?.[2]).toBe(String(size));
    expect(markup).toContain("border-2");
    expect(markup).toContain("animate-spin");
    expect(markup).toContain("border-t-accent");
  });

  it("should centre its content on the viewport when rendered", () => {
    expect(markup).toContain("min-h-dvh");
    expect(markup).toContain("place-items-center");
    expect(markup).toContain("items-center");
  });

  it("should render three animated dots that all opt out of motion when reduced motion is on", () => {
    expect(count(markup, "animate-dot")).toBe(3);
    expect(count(markup, "motion-reduce:animate-none")).toBe(4);
    expect(markup).toContain("animation-delay:0ms");
    expect(markup).toContain("animation-delay:200ms");
    expect(markup).toContain("animation-delay:400ms");
  });

  it("should not render hex colours, percentages or numeric progress when rendered", () => {
    expect(markup).not.toMatch(HEX_COLOUR);
    expect(textOf(markup)).not.toContain("%");
    expect(textOf(markup)).not.toMatch(/\d/);
    expect(markup).not.toMatch(/role="progressbar"|<progress|aria-valuenow/);
  });

  it("should render the wallet icon as the only svg when rendered", () => {
    expect(count(markup, "<svg")).toBe(1);
    expect(markup).toContain("lucide-wallet");
  });
});

describe("LoadingSpinner", () => {
  it("should be aria-hidden with the requested size and a reduced-motion opt-out when rendered", () => {
    const markup = html(LoadingSpinner, { size: 20 });
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("width:20px;height:20px");
    expect(markup).toContain("animate-spin motion-reduce:animate-none");
    expect(markup).not.toContain("role=");
  });

  it("should default to 16 pixels when no size is given", () => {
    expect(html(LoadingSpinner)).toContain("width:16px;height:16px");
  });
});

describe("SyncIndicator markup contract", () => {
  const markup = html(SyncIndicator);

  it("should render the Thai text with one status role and a decorative icon when rendered", () => {
    expect(SYNC_INDICATOR_TEXT).toBe("กำลังซิงค์ข้อมูล");
    expect(textOf(markup)).toBe(SYNC_INDICATOR_TEXT);
    expect(count(markup, 'role="status"')).toBe(1);
    expect(markup).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(markup).toContain("lucide-refresh-cw");
    expect(markup).not.toContain("aria-live");
  });

  it("should delay its reveal and respect reduced motion when rendered", () => {
    expect(markup).toContain("animate-reveal");
    expect(markup).toContain("opacity-0");
    expect(markup).toContain("animate-spin motion-reduce:animate-none");
  });

  it("should keep the text reachable for screen readers on narrow screens when rendered", () => {
    expect(markup).toContain("sr-only sm:not-sr-only");
  });

  it("should forward title and className when provided", () => {
    const withProps = html(SyncIndicator, { title: "เหตุผล", className: "col-start-1 row-start-1" });
    expect(withProps).toContain('title="เหตุผล"');
    expect(withProps).toContain("col-start-1 row-start-1");
  });

  it("should not add percentages or hex colours when rendered", () => {
    expect(textOf(markup)).not.toContain("%");
    expect(markup).not.toMatch(HEX_COLOUR);
  });
});

describe("skeleton markup contract", () => {
  it.each(SKELETONS)("should render exactly one polite status region with sr-only Thai text when %s renders", (_name, Component) => {
    const markup = html(Component);
    expect(count(markup, 'role="status"')).toBe(1);
    expect(count(markup, 'aria-busy="true"')).toBe(1);
    expect(markup).toContain('<span class="sr-only">กำลังโหลดข้อมูล</span>');
    expect(markup).not.toContain("aria-live");
  });

  it.each(SKELETONS)("should reveal after the delay and hide every block from assistive tech when %s renders", (_name, Component) => {
    const markup = html(Component);
    expect(markup).toMatch(/^<div role="status" aria-busy="true" class="animate-reveal opacity-0/);
    const blocks = count(markup, "animate-pulse");
    expect(blocks).toBeGreaterThan(5);
    expect(count(markup, "motion-reduce:animate-none")).toBe(blocks);
    const visibleText = textOf(markup);
    expect(visibleText).toBe("กำลังโหลดข้อมูล");
  });

  it.each(SKELETONS)("should contain no percentage text, hex colours or progress semantics when %s renders", (_name, Component) => {
    const markup = html(Component);
    expect(textOf(markup)).not.toContain("%");
    expect(markup).not.toMatch(HEX_COLOUR);
    expect(markup).not.toMatch(/role="progressbar"|<progress|aria-valuenow/);
    expect(markup).not.toMatch(/style="[^"]*%/);
  });

  it("should use only the surface-2 token for shimmer blocks when a Skeleton renders", () => {
    const markup = html(Skeleton, { className: "h-4 w-10" });
    expect(markup).toContain("bg-surface-2");
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("animate-pulse");
  });

  it("should use a custom label when SkeletonRegion receives one", () => {
    const markup = renderToStaticMarkup(createElement(SkeletonRegion as ComponentType<Record<string, unknown>>, { label: "รอสักครู่" }, "x"));
    expect(markup).toContain('<span class="sr-only">รอสักครู่</span>');
  });

  it("should render an action placeholder only when PageHeadingSkeleton asks for one", () => {
    const plain = html(PageHeadingSkeleton);
    const withAction = html(PageHeadingSkeleton, { withAction: true, withSubtitle: true });
    expect(plain).not.toContain("justify-between");
    expect(withAction).toContain("flex items-center justify-between");
    expect(withAction).toContain("h-10 w-28 rounded-lg");
    expect(count(withAction, "animate-pulse")).toBeGreaterThan(count(plain, "animate-pulse"));
  });
});

describe("skeleton structure versus the real views", () => {
  it("should share the Card container recipe with the real Card when the skeleton card renders", () => {
    const real = read("src/components/ui.tsx").match(/export function Card\([^)]*\)[^{]*\{\s*return <div className=\{cn\("([^"]+)"/)?.[1];
    expect(real).toBe("min-w-0 rounded-xl border border-border bg-surface p-4");
    expect(read("src/components/skeletons/skeleton.tsx")).toContain(`cn("${real}"`);
  });

  it("should match the overview grid, breakpoints, chart height and page rhythm when the dashboard skeleton renders", () => {
    const real = read("src/features/finance/components/overview-view.tsx");
    const markup = html(DashboardSkeleton);
    for (const classes of ["space-y-5", "grid grid-cols-2 gap-3 lg:grid-cols-4", "grid gap-4 lg:grid-cols-2"]) {
      expect(real, `real overview must still use ${classes}`).toContain(`className="${classes}"`);
      expect(markup).toContain(classes);
    }
    expect(real).toContain("height={240}");
    expect(markup).toContain("h-[240px]");
    expect(count(markup, "grid-cols-2 gap-3 lg:grid-cols-4")).toBe(1);
    expect(count(markup, /<div aria-hidden="true" class="min-w-0 rounded-xl border border-border bg-surface p-4">/g)).toBe(1 + 8 + 4);
  });

  it("should render eight KPI cards and four chart cards when the dashboard skeleton renders", () => {
    const real = read("src/features/finance/components/overview-view.tsx");
    expect(count(real, "<Kpi ")).toBe(8);
    const markup = html(DashboardSkeleton);
    expect(count(markup, "h-[240px]")).toBe(4);
  });

  it("should match the debt summary and debt list containers when the debt skeleton renders", () => {
    const summary = read("src/features/finance/components/debt-summary.tsx");
    const view = read("src/features/finance/components/debts-view.tsx");
    const markup = html(DebtSkeleton);
    const fromSummary = [
      "min-w-0 rounded-xl border border-border bg-surface p-4 sm:p-5",
      "mt-4 grid grid-cols-1 gap-x-6 gap-y-3 border-t border-border pt-4 sm:grid-cols-3",
      "mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2",
      "grid items-start gap-3 md:grid-cols-2",
      "flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2",
    ];
    for (const classes of fromSummary) {
      expect(summary, `real debt-summary must still use ${classes}`).toContain(classes);
      expect(markup, `skeleton must reuse ${classes}`).toContain(classes);
    }
    const fromView = ["space-y-5", "grid gap-3 md:grid-cols-2", "flex items-center justify-between", "space-y-2"];
    for (const classes of fromView) {
      expect(view, `real debts-view must still use ${classes}`).toContain(`"${classes}"`);
      expect(markup).toContain(classes);
    }
    expect(summary).toContain('"space-y-3"');
    expect(markup).toContain('class="space-y-3"');
  });

  it("should match the transaction filter bar, list and row containers when the transaction skeleton renders", () => {
    const real = read("src/features/finance/components/transactions-view.tsx");
    const markup = html(TransactionSkeleton);
    for (const classes of ["space-y-5", "grid grid-cols-2 gap-2 md:grid-cols-4", "divide-y divide-border rounded-xl border border-border bg-surface", "flex items-center gap-3 p-3", "flex items-center justify-between", "space-y-3"]) {
      expect(real, `real transactions view must still use ${classes}`).toContain(`"${classes}"`);
      expect(markup).toContain(classes);
    }
    expect(real).toContain("col-span-2 md:col-span-1");
    expect(markup).toContain("col-span-2");
    expect(markup).toContain("md:col-span-1");
    expect(count(markup, '<li class="flex items-center gap-3 p-3">')).toBe(8);
  });

  it("should match the planner two-column grid and spacing when the planner skeleton renders", () => {
    const real = read("src/features/finance/components/planner-view.tsx");
    const markup = html(PlannerSkeleton);
    for (const classes of ["space-y-5", "grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]", "space-y-4", "space-y-3"]) {
      expect(real, `real planner must still use ${classes}`).toContain(`"${classes}"`);
      expect(markup).toContain(classes);
    }
  });

  it("should match the page heading size contract so the heading row keeps its height when skeletons render", () => {
    const heading = html(PageHeadingSkeleton);
    expect(heading).toContain("my-1 h-5");
    for (const view of ["overview-view", "debts-view", "transactions-view", "planner-view"]) {
      expect(read(`src/features/finance/components/${view}.tsx`)).toContain('<h1 className="text-lg font-semibold">');
    }
  });
});

describe("Button loading", () => {
  const combos: [boolean | undefined, boolean | undefined, boolean][] = [
    [undefined, undefined, false],
    [false, false, false],
    [false, true, true],
    [true, false, true],
    [true, true, true],
    [true, undefined, true],
    [undefined, true, true],
  ];

  it.each(combos)("should resolve isButtonDisabled for loading=%s disabled=%s as %s", (loading, disabled, expected) => {
    expect(isButtonDisabled(loading, disabled)).toBe(expected);
  });

  it("should swallow the click event and never call the handler when loading", () => {
    const handler = vi.fn();
    const guarded = guardLoadingClick(true, handler);
    expect(guarded).not.toBe(handler);
    guarded?.({ type: "click" });
    guarded?.({ type: "click" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("should return the very same handler when not loading", () => {
    const handler = vi.fn();
    expect(guardLoadingClick(false, handler)).toBe(handler);
    expect(guardLoadingClick(undefined, handler)).toBe(handler);
  });

  it("should return an inert function when loading without a handler and undefined when idle without one", () => {
    expect(guardLoadingClick(true, undefined)).toBeTypeOf("function");
    expect(guardLoadingClick(true, undefined)?.({})).toBeUndefined();
    expect(guardLoadingClick(false, undefined)).toBeUndefined();
  });

  it.each([
    [false, false, false],
    [false, true, true],
    [true, false, true],
    [true, true, true],
  ])("should render disabled and aria-busy correctly when loading=%s and disabled=%s", (loading, disabled, expectDisabled) => {
    const markup = renderToStaticMarkup(createElement(Button, { loading, disabled }, "บันทึก"));
    expect(/<button[^>]*\sdisabled(=""|\s|>)/.test(markup)).toBe(expectDisabled);
    expect(markup.includes('aria-busy="true"')).toBe(loading);
  });

  it("should render no loader artefacts when idle", () => {
    const markup = renderToStaticMarkup(createElement(Button, null, "บันทึก"));
    for (const artefact of ["aria-busy", "invisible", "animate-spin", "role=", "sr-only"]) expect(markup).not.toContain(artefact);
    expect(textOf(markup)).toBe("บันทึก");
  });

  it("should reserve the idle label width by rendering it invisible and overlaid in the same grid cell when loading", () => {
    const markup = renderToStaticMarkup(createElement(Button, { loading: true, loadingLabel: "กำลังเข้าสู่ระบบ…" }, "เข้าสู่ระบบ"));
    expect(markup).toContain('<span aria-hidden="true" class="invisible col-start-1 row-start-1');
    expect(markup).toMatch(/<span aria-hidden="true" class="invisible[^"]*">เข้าสู่ระบบ<\/span>/);
    expect(markup).toMatch(/<span class="col-start-1 row-start-1[^"]*">[\s\S]*กำลังเข้าสู่ระบบ…/);
    expect(markup).toContain("inline-grid");
  });

  it("should keep both labels from being read twice by hiding the idle label from assistive tech when loading", () => {
    const markup = renderToStaticMarkup(createElement(Button, { loading: true, loadingLabel: "กำลังบันทึก…" }, "บันทึก"));
    expect(count(markup, 'aria-hidden="true"')).toBeGreaterThanOrEqual(2);
    expect(markup).toContain(">กำลังบันทึก…</span>");
  });

  it("should fall back to a screen-reader-only default label when loading without a loadingLabel", () => {
    const markup = renderToStaticMarkup(createElement(Button, { loading: true }, "บันทึก"));
    expect(DEFAULT_LOADING_LABEL).toBe("กำลังดำเนินการ");
    expect(markup).toContain(`<span class="sr-only">${DEFAULT_LOADING_LABEL}</span>`);
  });

  it("should keep the idle label width contract for icon-plus-text children when loading", () => {
    const markup = renderToStaticMarkup(createElement(Button, { loading: true, loadingLabel: "กำลังโหลดใหม่…" }, createElement("b", null, "ลองใหม่")));
    expect(markup).toMatch(/class="invisible[^"]*"><b>ลองใหม่<\/b><\/span>/);
  });

  it("should keep variant classes and merge the loading cursor when loading", () => {
    const markup = renderToStaticMarkup(createElement(Button, { loading: true, variant: "primary", className: "w-full" }, "x"));
    expect(markup).toContain("w-full");
    expect(markup).toContain("disabled:cursor-progress");
    expect(markup).toContain("whitespace-nowrap");
  });

  it("should expose a spinner that is aria-hidden when loading", () => {
    const markup = renderToStaticMarkup(createElement(Button, { loading: true, loadingLabel: "รอ" }, "x"));
    expect(markup).toMatch(/<span aria-hidden="true" class="relative inline-flex shrink-0/);
    expect(markup).toContain("motion-reduce:animate-none");
  });

  it("should wire every documented Thai loading label at its call site when sources are read", () => {
    expect(read("src/features/auth/login-form.tsx")).toContain("กำลังเข้าสู่ระบบ…");
    expect(read("src/features/auth/login-form.tsx")).toContain("กำลังสมัครสมาชิก…");
    expect(read("src/features/auth/login-form.tsx")).toContain("กำลังเชื่อมต่อ Google…");
    expect(read("src/features/finance/components/settings-view.tsx")).toContain("กำลังสร้างรหัส…");
    expect(read("src/components/ui/load-error.tsx")).toContain("กำลังโหลดใหม่…");
  });
});

describe("idle width reservation", () => {
  it("should reserve the loading label width invisibly and expose no busy state when idle with a loadingLabel", () => {
    const markup = renderToStaticMarkup(createElement(Button, { loadingLabel: "กำลังโหลดใหม่…" }, "ลองใหม่"));
    expect(markup).toContain('data-reserve="กำลังโหลดใหม่…"');
    expect(markup).toMatch(/aria-hidden="true" class="invisible/);
    expect(markup).not.toContain("aria-busy");
    expect(markup).not.toContain("role=");
    expect(textOf(markup)).toBe("ลองใหม่");
  });

  it("should render no reserve markup when idle without a loadingLabel", () => {
    expect(renderToStaticMarkup(createElement(Button, null, "ลองใหม่"))).not.toContain("data-reserve");
  });

  it("should keep a hidden spacer in the badge cell when the cloud status is idle", () => {
    for (const status of ["saved", "error", "local"] as const) {
      const markup = badgeMarkup("cloud", status);
      expect(markup).toContain("invisible");
      expect(markup).not.toContain(SYNC_INDICATOR_TEXT);
    }
    expect(badgeMarkup("cloud", "saving")).toContain(SYNC_INDICATOR_TEXT);
  });
});

describe("isChunkLoadError", () => {
  it.each([
    [{ name: "ChunkLoadError", message: "x" }, true],
    [{ name: "Error", message: "Loading chunk 12 failed" }, true],
    [{ name: "Error", message: "Failed to fetch dynamically imported module: /a.js" }, true],
    [{ name: "TypeError", message: "x is not a function" }, false],
    [{}, false],
    [null, false],
    [undefined, false],
  ])("should classify %j as %s", (error, expected) => {
    expect(isChunkLoadError(error)).toBe(expected);
  });
});

describe("route error boundary", () => {
  it("should be a client component wiring reset to the Thai retry when the source is read", () => {
    const source = read("src/app/error.tsx");
    expect(source.startsWith('"use client"')).toBe(true);
    expect(source).toContain("onRetry={retry}");
    expect(source).toContain("isChunkLoadError(error)");
    expect(source).toContain("window.location.reload()");
    expect(source).toMatch(/\n\s*reset\(\);/);
    expect(source).toContain("retrying={reloading}");
    expect(source).toContain("โหลดหน้านี้ไม่สำเร็จ");
  });
});

describe("LoadError", () => {
  it("should render an alert with title, message, hint and a retry button when rendered", () => {
    const markup = html(LoadError, { title: "โหลดไม่สำเร็จ", message: "เครือข่ายขัดข้อง", hint: "ลองอีกครั้ง", onRetry: () => {} });
    expect(count(markup, 'role="alert"')).toBe(1);
    expect(textOf(markup)).toContain("โหลดไม่สำเร็จ");
    expect(textOf(markup)).toContain("เครือข่ายขัดข้อง");
    expect(markup).toContain("ลองใหม่");
    expect(markup).toMatch(/<button[^>]*>/);
    expect(/<button[^>]*\sdisabled(=""|\s|>)/.test(markup)).toBe(false);
    expect(markup).not.toContain("aria-busy");
  });

  it("should omit optional paragraphs when message and hint are absent", () => {
    const markup = html(LoadError, { title: "x", onRetry: () => {} });
    expect(count(markup, "<p")).toBe(1);
  });

  it("should disable the retry and show the loading label while retrying", () => {
    const markup = html(LoadError, { title: "x", onRetry: () => {}, retrying: true });
    expect(/<button[^>]*\sdisabled(=""|\s|>)/.test(markup)).toBe(true);
    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain("กำลังโหลดใหม่…");
    expect(markup).toContain("invisible");
  });
});

describe("badge status mapping", () => {
  it.each(ALL_STATUSES)("should classify %s consistently when isBackgroundSyncing runs", (status) => {
    expect(isBackgroundSyncing(status)).toBe(status === "loading" || status === "saving");
  });

  it.each(ALL_BACKENDS.flatMap((backend) => ALL_STATUSES.map((status) => [backend, status] as const)))(
    "should map %s backend with %s status to a settled badge status when badgeStatusUnderIndicator runs",
    (backend, status) => {
      const under = badgeStatusUnderIndicator(status, backend);
      expect(isBackgroundSyncing(under)).toBe(false);
      if (!isBackgroundSyncing(status)) expect(under).toBe(status);
      else expect(under).toBe(backend === "local" ? "local" : "saved");
    },
  );
});

describe("SyncBadge rendering per status and backend", () => {
  it.each(ALL_BACKENDS.flatMap((backend) => ALL_STATUSES.map((status) => [backend, status] as const)))(
    "should render the indicator only when backend=%s status=%s is a background sync",
    (backend, status) => {
      const markup = badgeMarkup(backend, status);
      const busy = isBackgroundSyncing(status);
      expect(markup.includes(SYNC_INDICATOR_TEXT)).toBe(busy);
      expect(count(markup, 'role="status"')).toBe(1);
      expect(markup).toContain("inline-grid");
      expect(markup).toContain("col-start-1 row-start-1");
      expect(markup.includes('aria-hidden="true" title') || markup.includes('<span aria-hidden="true"')).toBe(busy);
    },
  );

  it.each(ALL_STATUSES)("should keep the settled badge text visible underneath when cloud status=%s", (status) => {
    const markup = badgeMarkup("cloud", status);
    const settled = isBackgroundSyncing(status) ? "saved" : status;
    expect(markup).toMatch(/lucide/);
    expect(textOf(markup)).toContain(syncLabelOf(settled).text);
  });

  it("should never emit duplicate status roles when saving", () => {
    expect(count(badgeMarkup("cloud", "saving"), 'role="status"')).toBe(1);
    expect(count(badgeMarkup("cloud", "loading"), 'role="status"')).toBe(1);
  });

  it("should stay silent about syncing when local mode is idle", () => {
    expect(badgeMarkup("local", "local")).not.toContain(SYNC_INDICATOR_TEXT);
    expect(badgeMarkup("local", "error")).not.toContain(SYNC_INDICATOR_TEXT);
  });
});

describe("source guards over new and changed files", () => {
  it("should cover every loading route, ui loader and skeleton file when the guard list is built", () => {
    expect(LOADING_ROUTES.length).toBe(7);
    expect(SOURCE_FILES.filter((file) => file.includes("components/ui/")).length).toBe(5);
    expect(SOURCE_FILES.filter((file) => file.includes("components/skeletons/")).length).toBe(5);
  });

  it("should not use any React effect hook in any new or changed file when sources are read", () => {
    const offenders = SOURCE_FILES.filter((file) => EFFECT_NAMES.some((name) => read(file).includes(name)));
    expect(offenders).toEqual([]);
  });

  it("should not contain line, block or JSX comments in any new or changed file when sources are read", () => {
    const offenders = SOURCE_FILES.filter((file) => /(^|[^:\w"'`])\/\/|\/\*|\*\//.test(read(file).replace(/https?:\/\/\S+/g, "")));
    expect(offenders).toEqual([]);
  });

  it("should not hardcode hex colours in any new or changed file when sources are read", () => {
    const offenders = SOURCE_FILES.filter((file) => HEX_COLOUR.test(read(file)));
    expect(offenders).toEqual([]);
  });

  it("should not hardcode rgb or hsl colour functions or arbitrary colour utilities in loader and skeleton files when sources are read", () => {
    const loaderFiles = SOURCE_FILES.filter((file) => /components\/(ui|skeletons)\//.test(file) || file.endsWith("loading.tsx"));
    const offenders = loaderFiles.filter((file) => /rgba?\(|hsla?\(|oklch\(|(bg|text|border)-\[#/.test(read(file)));
    expect(offenders).toEqual([]);
  });

  it("should contain no fake progress, timers or artificial delays in any loader or skeleton file when sources are read", () => {
    const loaderFiles = SOURCE_FILES.filter((file) => /components\/(ui|skeletons)\//.test(file) || file.endsWith("loading.tsx"));
    const offenders = loaderFiles.filter((file) => /setTimeout|setInterval|requestAnimationFrame|progress|Math\.random|%\s*complete/i.test(read(file).replace(/[a-z-]*progress[a-z-]*/g, (m) => (m.startsWith("disabled:cursor") ? "" : m))));
    expect(offenders).toEqual([]);
  });

  it("should keep loading routes as server components without client directives when sources are read", () => {
    for (const file of LOADING_ROUTES) expect(read(file)).not.toMatch(/["']use client["']/);
  });

  it("should keep the overview page reachable at the root URL when the route group is read", () => {
    const files = listTsx("src/app");
    expect(files).toContain("src/app/(app)/(overview)/page.tsx");
    expect(files).not.toContain("src/app/(app)/page.tsx");
  });

  it("should register animate-reveal with a 200ms delay and both keyframes in the stylesheet when css is read", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/--animate-reveal:\s*ft-reveal 0s linear 200ms forwards/);
    expect(css).toMatch(/--animate-dot:\s*ft-dot 1\.2s ease-in-out infinite/);
    expect(css).toMatch(/@keyframes ft-reveal \{ to \{ opacity: 1; \} \}/);
    expect(css).toMatch(/@keyframes ft-dot/);
  });
});
