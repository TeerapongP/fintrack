import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfirmModal, MODAL_FOOTER } from "@/components/ui";

const ROOT = join(__dirname, "..");
const COMPONENT_FILES = [
  join(ROOT, "src/components/app-shell.tsx"),
  ...readdirSync(join(ROOT, "src/features/finance/components"))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => join(ROOT, "src/features/finance/components", name)),
];

describe("modal footers", () => {
  it("should wrap the buttons of a ConfirmModal footer so long labels cannot be clipped", () => {
    const html = renderToStaticMarkup(
      createElement(ConfirmModal, { open: true, title: "t", body: "b", cancelLabel: "ไม่นำขึ้น เก็บไว้ในเครื่องนี้", confirmLabel: "นำขึ้นบัญชี", onConfirm: () => {} }) as ReactElement,
    );
    const escaped = MODAL_FOOTER.replace(/&/g, "&amp;").replace(/>/g, "&gt;");
    expect(html).toContain(`class="${escaped}"`);
    expect(MODAL_FOOTER).toContain("flex-wrap");
  });

  it("should not use the old non-wrapping footer class in any dialog component", () => {
    const offenders = COMPONENT_FILES.filter((file) => readFileSync(file, "utf8").includes("flex justify-end gap-2"));
    expect(
      offenders.map((file) => file.slice(ROOT.length + 1)),
      'a dialog footer uses "flex justify-end gap-2", which clips long button labels at 320px; use MODAL_FOOTER from "@/components/ui"',
    ).toEqual([]);
  });

  it("should use MODAL_FOOTER for the footer of every two-button Modal", () => {
    const missing = COMPONENT_FILES.filter((file) => {
      const source = readFileSync(file, "utf8");
      // A file that renders a <Modal that has cancel/save style buttons must take its footer from MODAL_FOOTER.
      return /<Modal\b/.test(source) && /<Button[^>]*>(?:ยกเลิก|ปิด)<\/Button>/.test(source) && !source.includes("MODAL_FOOTER");
    });
    expect(missing.map((file) => file.slice(ROOT.length + 1)), "two-button dialogs must use MODAL_FOOTER").toEqual([]);
  });

  it("should give the migration dialog in the app shell the shared ConfirmModal footer", () => {
    const source = readFileSync(join(ROOT, "src/components/app-shell.tsx"), "utf8");
    expect(source).toContain('cancelLabel="ไม่นำขึ้น เก็บไว้ในเครื่องนี้"');
    expect(source).toMatch(/<ConfirmModal[\s\S]*?ไม่นำขึ้น เก็บไว้ในเครื่องนี้/);
  });
});
