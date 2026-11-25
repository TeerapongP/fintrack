import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SyncBadge, syncLabelOf } from "@/features/finance/components/sync-provider";
import { createCloudStore } from "@/features/finance/store/create-stores";
import { StoreContext } from "@/features/finance/store/store";
import { createNov2026State } from "./fixtures/nov-2026";
import { TODAY } from "./helpers/clock";

const NOW = new Date("2026-11-24T00:00:00Z");
const USER = "00000000-0000-4000-8000-000000000001";

function badgeFor(patch: { syncStatus: "saved" | "error" | "saving" }): string {
  const store = createCloudStore(
    { kind: "ready", userId: USER, state: createNov2026State(NOW) },
    { storage: () => null, subscribeStorage: () => () => {} },
    { getClient: () => ({}) as never, save: vi.fn(async () => {}), createSettings: vi.fn(async () => true) },
    TODAY,
  );
  store.setState(patch);
  // Server rendering reads the initial state; make it read the patched one.
  store.getInitialState = () => store.getState();
  return renderToStaticMarkup(createElement(StoreContext.Provider, { value: store }, createElement(SyncBadge)));
}

describe("SyncBadge", () => {
  it("should show no action for an import that failed and is retrying itself, whatever the status", () => {
    for (const syncStatus of ["error", "saving", "saved"] as const) {
      const html = badgeFor({ syncStatus });
      expect(html).not.toContain("<button");
      expect(html).not.toContain("ยกเลิก");
    }
    expect(Object.keys(syncLabelOf("error")).sort()).toEqual(["icon", "problem", "showTextOnMobile", "text"]);
  });

  it("should hide the icon from screen readers because the status text is always present", () => {
    for (const patch of [{ syncStatus: "saved" }, { syncStatus: "error" }] as const) {
      const html = badgeFor(patch);
      expect(html).toContain('aria-hidden="true"');
      expect(html).not.toContain("aria-label");
      expect(html).not.toContain('role="img"');
    }
  });

  it("should keep the text visible on mobile for the error state only", () => {
    expect(syncLabelOf("error")).toMatchObject({ text: "ซิงก์ไม่สำเร็จ", showTextOnMobile: true, problem: true });
    for (const status of ["local", "saved", "saving", "loading"] as const) {
      expect(syncLabelOf(status)).toMatchObject({ showTextOnMobile: false, problem: false });
    }
  });

  it("should render the error text without the screen-reader-only class and the healthy text with it", () => {
    expect(badgeFor({ syncStatus: "error" })).toMatch(/<span>ซิงก์ไม่สำเร็จ/);
    expect(badgeFor({ syncStatus: "saved" })).toMatch(/class="sr-only sm:not-sr-only">บันทึกแล้ว/);
  });
});
