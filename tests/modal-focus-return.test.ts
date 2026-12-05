import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { focusReturnTarget, Modal as ModalComponent } from "@/components/ui";

const Modal = ModalComponent as unknown as ComponentType<{ open: boolean; title: string; onClose: () => void }>;

const element = (over: Partial<{ isConnected: boolean; focus: () => void }> = {}) =>
  ({ isConnected: true, focus: vi.fn(), ...over }) as unknown as Element;

describe("focusReturnTarget", () => {
  it("should return the opener when it is still in the document and focusable", () => {
    const opener = element();
    expect(focusReturnTarget(opener, element())).toBe(opener);
  });

  it("should return null when the opener was removed while the dialog was open", () => {
    expect(focusReturnTarget(element({ isConnected: false }), element())).toBeNull();
  });

  it("should return null when nothing was focused before the dialog opened", () => {
    const body = element();
    expect(focusReturnTarget(body, body)).toBeNull();
    expect(focusReturnTarget(null, body)).toBeNull();
  });

  it("should return null when the opener cannot take focus", () => {
    expect(focusReturnTarget({ isConnected: true } as unknown as Element, element())).toBeNull();
  });
});

describe("Modal server render", () => {
  it("should render the dialog without touching document when it starts open on the server", () => {
    const html = renderToStaticMarkup(createElement(Modal, { open: true, title: "ทดสอบ", onClose: () => {} }, "เนื้อหา"));
    expect(html).toContain('role="dialog"');
    expect(html).toContain("เนื้อหา");
  });

  it("should render nothing when it is closed", () => {
    expect(renderToStaticMarkup(createElement(Modal, { open: false, title: "ทดสอบ", onClose: () => {} }, "x"))).toBe("");
  });
});
