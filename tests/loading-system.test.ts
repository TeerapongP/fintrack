import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui";
import { guardLoadingClick, isButtonDisabled } from "@/components/ui/button-loader";
import { FullScreenLoader } from "@/components/ui/fullscreen-loader";
import { badgeStatusUnderIndicator, isBackgroundSyncing, SYNC_INDICATOR_TEXT, SyncIndicator, SyncIndicatorSpacer } from "@/components/ui/sync-indicator";
import { DashboardSkeleton, PageSkeleton, PlannerSkeleton } from "@/components/skeletons/dashboard-skeleton";
import { DebtSkeleton } from "@/components/skeletons/debt-skeleton";
import { TransactionSkeleton } from "@/components/skeletons/transaction-skeleton";

const ROOT = join(__dirname, "..");
const LOADER_DIRS = ["src/components/ui", "src/components/skeletons"];
const loaderFiles = LOADER_DIRS.flatMap((dir) => readdirSync(join(ROOT, dir)).filter((name) => name.endsWith(".tsx")).map((name) => join(ROOT, dir, name)));
const read = (file: string) => readFileSync(file, "utf8");
const loadingRouteFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? loadingRouteFiles(join(dir, entry.name)) : entry.name === "loading.tsx" || entry.name === "error.tsx" ? [join(dir, entry.name)] : []));
const MODIFIED_FILES = ["src/components/ui.tsx", "src/features/finance/components/sync-provider.tsx", "src/features/finance/store/store-provider.tsx", "src/features/auth/login-form.tsx", "src/components/app-shell.tsx", "src/features/finance/components/settings-view.tsx"].map((file) => join(ROOT, file));
const guardedFiles = [...loaderFiles, ...MODIFIED_FILES, ...loadingRouteFiles(join(ROOT, "src/app"))];

describe("loader sources", () => {
  it("should not use any React effect hook when a loader or skeleton file is read", () => {
    expect(guardedFiles.length).toBeGreaterThan(loaderFiles.length + 6);
    const offenders = guardedFiles.filter((file) => /use(Effect|LayoutEffect|InsertionEffect)/.test(read(file)));
    expect(offenders).toEqual([]);
  });

  it("should not contain comments when a loader or skeleton file is read", () => {
    const offenders = guardedFiles.filter((file) => /(^|\s)\/\/|\/\*/.test(read(file)));
    expect(offenders).toEqual([]);
  });

  it("should disable every infinite animation for reduced motion when a loader file is read", () => {
    const offenders = loaderFiles.filter((file) => {
      const source = read(file);
      return /animate-(spin|pulse|dot)/.test(source) && !source.includes("motion-reduce:animate-none");
    });
    expect(offenders).toEqual([]);
  });

  it("should delay the fade-in with CSS so a loader that resolves within 200ms never shows", () => {
    const css = read(join(ROOT, "src/app/globals.css"));
    expect(css).toMatch(/--animate-reveal:\s*ft-reveal 0s linear 200ms forwards/);
    for (const file of ["fullscreen-loader.tsx", "sync-indicator.tsx"]) expect(read(join(ROOT, "src/components/ui", file))).toMatch(/animate-reveal[^"]*opacity-0|opacity-0[^"]*animate-reveal/);
    expect(read(join(ROOT, "src/components/skeletons/skeleton.tsx"))).toContain("animate-reveal opacity-0");
  });
});

describe("FullScreenLoader", () => {
  it("should render an accessible centered status with the branded copy when rendered", () => {
    const html = renderToStaticMarkup(createElement(FullScreenLoader));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("min-h-dvh");
    expect(html).toContain("กำลังโหลดข้อมูล");
    expect(html).toContain("กำลังเตรียมข้อมูลการเงินของคุณ");
    expect(html).not.toMatch(/\d+\s?%/);
  });
});

describe("FullScreenLoader announcements", () => {
  it("should hide the second loader from assistive tech when announce is false", () => {
    const html = renderToStaticMarkup(createElement(FullScreenLoader, { announce: false }));
    expect(html).not.toContain('role="status"');
    expect(html).toContain('aria-hidden="true"');
  });
});

describe("skeletons", () => {
  it("should expose a busy polite status region with sr-only text when rendered", () => {
    for (const Skeleton of [DashboardSkeleton, DebtSkeleton, TransactionSkeleton, PlannerSkeleton, PageSkeleton]) {
      const html = renderToStaticMarkup(createElement(Skeleton));
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-busy="true"');
      expect(html).toContain("sr-only");
    }
  });

  it("should reuse the real grid breakpoints of the overview when the dashboard skeleton renders", () => {
    const html = renderToStaticMarkup(createElement(DashboardSkeleton));
    expect(html).toContain("grid grid-cols-2 gap-3 lg:grid-cols-4");
    expect(html).toContain("grid gap-4 lg:grid-cols-2");
    expect(html).toContain("h-[240px]");
    expect(html.match(/rounded-xl border border-border bg-surface p-4/g)?.length).toBe(13);
  });
});

describe("Button loading", () => {
  it("should be disabled when loading even if disabled is false", () => {
    expect(isButtonDisabled(true, false)).toBe(true);
    expect(isButtonDisabled(false, true)).toBe(true);
    expect(isButtonDisabled(false, false)).toBe(false);
    expect(isButtonDisabled(undefined, undefined)).toBe(false);
  });

  it("should ignore clicks when loading and pass them through otherwise", () => {
    const onClick = vi.fn();
    guardLoadingClick(true, onClick)?.("event");
    expect(onClick).not.toHaveBeenCalled();
    guardLoadingClick(false, onClick)?.("event");
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("should render aria-busy, disabled and the invisible label plus loading label when loading", () => {
    const html = renderToStaticMarkup(createElement(Button, { loading: true, loadingLabel: "กำลังบันทึก…" }, "บันทึก"));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("disabled");
    expect(html).toContain("invisible");
    expect(html).toContain("กำลังบันทึก…");
    expect(html).toContain("บันทึก");
  });

  it("should render the plain label without aria-busy when not loading", () => {
    const html = renderToStaticMarkup(createElement(Button, null, "บันทึก"));
    expect(html).not.toContain("aria-busy");
    expect(html).not.toContain("invisible");
    expect(html).not.toContain("disabled=");
  });
});

describe("route error boundary", () => {
  it("should offer a retry wired to reset using the shared LoadError when the route fails", () => {
    const source = read(join(ROOT, "src/app/error.tsx"));
    expect(source.startsWith('"use client"')).toBe(true);
    expect(source).toContain("LoadError");
    expect(source).toContain("onRetry={retry}");
    expect(guardedFiles).toContain(join(ROOT, "src/app/error.tsx"));
  });
});

describe("button width reservation", () => {
  it("should reserve the loading label width without adding text when idle with a loading label", () => {
    const html = renderToStaticMarkup(createElement(Button, { loadingLabel: "กำลังโหลดใหม่…" }, "ลองใหม่"));
    expect(html).toContain('data-reserve="กำลังโหลดใหม่…"');
    expect(html).toContain("invisible");
    expect(html).not.toContain(">กำลังโหลดใหม่…<");
    expect(html).not.toContain("aria-busy");
  });
});

describe("background sync indicator", () => {
  it("should render a status-free invisible spacer so the header cell width is constant when idle", () => {
    const html = renderToStaticMarkup(createElement(SyncIndicatorSpacer));
    expect(html).toContain("invisible");
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain("aria-busy");
    expect(html).not.toContain(`${SYNC_INDICATOR_TEXT}<`);
  });

  it("should show only for loading and saving statuses when mapping store status", () => {
    expect(isBackgroundSyncing("saving")).toBe(true);
    expect(isBackgroundSyncing("loading")).toBe(true);
    for (const status of ["local", "saved", "error"] as const) expect(isBackgroundSyncing(status)).toBe(false);
  });

  it("should keep the last settled badge underneath the indicator when saving or loading", () => {
    expect(badgeStatusUnderIndicator("saving", "cloud")).toBe("saved");
    expect(badgeStatusUnderIndicator("loading", "cloud")).toBe("saved");
    expect(badgeStatusUnderIndicator("saving", "local")).toBe("local");
    for (const status of ["local", "saved", "error"] as const) expect(badgeStatusUnderIndicator(status, "cloud")).toBe(status);
  });

  it("should render a non-blocking status with the sync text when rendered", () => {
    const html = renderToStaticMarkup(createElement(SyncIndicator));
    expect(html).toContain('role="status"');
    expect(html).toContain(SYNC_INDICATOR_TEXT);
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("fixed");
  });
});
