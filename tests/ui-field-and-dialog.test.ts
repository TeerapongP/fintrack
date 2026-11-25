import { type ComponentType, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { wrapTabIndex } from "@/components/focus-trap";
import { ConfirmModal, DateInput, Field as FieldComponent, Input, Select } from "@/components/ui";

/** Field requires children in its props type; tests pass them the createElement way. */
const Field = FieldComponent as unknown as ComponentType<{ label: string; error?: string }>;
const render = (node: ReactNode) => renderToStaticMarkup(node as ReactElement);

describe("Field", () => {
  it("should connect a sibling label to the control instead of wrapping it", () => {
    const html = render(createElement(Field, { label: "ชื่อ" }, createElement(Input, { value: "", onChange: () => {} })));
    const label = html.match(/<label[^>]*for="([^"]+)"[^>]*>([^<]*)<\/label>/);
    expect(label?.[2]).toBe("ชื่อ");
    expect(html).toContain(`id="${label?.[1]}"`);
    expect(html.match(/<label[^>]*>(.*?)<\/label>/)?.[1]).toBe("ชื่อ");
  });

  it("should keep the calendar button and the error text out of the label", () => {
    const html = render(
      createElement(Field, { label: "วันที่", error: "วันที่ไม่ถูกต้อง" }, createElement(DateInput, { value: "", onChange: () => {} })),
    );
    expect(html.match(/<label[^>]*>(.*?)<\/label>/)?.[1]).toBe("วันที่");
    expect(html).toContain("เปิดปฏิทิน");
    const errorId = html.match(/<span id="([^"]+)" class="text-danger-text">วันที่ไม่ถูกต้อง/)?.[1];
    expect(errorId).toBeTruthy();
    expect(html).toContain(`aria-describedby="${errorId}"`);
    expect(html.indexOf("</label>")).toBeLessThan(html.indexOf("เปิดปฏิทิน"));
  });

  it("should give every field its own id and let a control override it", () => {
    const html = render(
      createElement("div", null,
        createElement(Field, { label: "ก" }, createElement(Select, { defaultValue: "" }, createElement("option"))),
        createElement(Field, { label: "ข" }, createElement(Input, { id: "mine", value: "", onChange: () => {} })),
      ),
    );
    const ids = [...html.matchAll(/<(?:select|input)[^>]* id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(ids).toContain("mine");
    expect(new Set(ids).size).toBe(2);
  });

  it("should leave a control outside a field without an id", () => {
    expect(render(createElement(Input, { value: "", onChange: () => {} }))).not.toContain(" id=");
  });
});

describe("ConfirmModal outcomes", () => {
  function setup() {
    const handlers = { onConfirm: vi.fn(), onCancel: vi.fn(), onDismiss: vi.fn(), onClose: vi.fn() };
    const modal = ConfirmModal({ open: true, title: "t", body: "b", ...handlers }) as ReactElement<{ onClose: () => void; children: ReactNode }>;
    const buttons: { label: string; click: () => void }[] = [];
    const walk = (node: ReactNode) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (isValidElement(node)) {
        const props = node.props as { onClick?: () => void; children?: ReactNode };
        if (props.onClick) buttons.push({ label: String(props.children), click: props.onClick });
        walk(props.children);
      }
    };
    walk(modal.props.children);
    return { handlers, dismiss: modal.props.onClose, cancel: buttons[0], confirm: buttons[1] };
  }

  it("should call only onDismiss and onClose for Esc, the backdrop and the X", () => {
    const { handlers, dismiss } = setup();
    dismiss();
    expect(handlers.onDismiss).toHaveBeenCalledTimes(1);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    expect(handlers.onCancel).not.toHaveBeenCalled();
    expect(handlers.onConfirm).not.toHaveBeenCalled();
  });

  it("should call only onCancel and onClose for the cancel button", () => {
    const { handlers, cancel } = setup();
    expect(cancel.label).toBe("ยกเลิก");
    cancel.click();
    expect(handlers.onCancel).toHaveBeenCalledTimes(1);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    expect(handlers.onDismiss).not.toHaveBeenCalled();
    expect(handlers.onConfirm).not.toHaveBeenCalled();
  });

  it("should call onConfirm then onClose and never the cancel or dismiss handlers for the confirm button", () => {
    const { handlers, confirm } = setup();
    confirm.click();
    expect(handlers.onConfirm).toHaveBeenCalledTimes(1);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    expect(handlers.onConfirm.mock.invocationCallOrder[0]).toBeLessThan(handlers.onClose.mock.invocationCallOrder[0]);
    expect(handlers.onCancel).not.toHaveBeenCalled();
    expect(handlers.onDismiss).not.toHaveBeenCalled();
  });
});

describe("wrapTabIndex", () => {
  it("should wrap forward from the last item and backward from the first", () => {
    expect(wrapTabIndex(4, 3, false)).toBe(0);
    expect(wrapTabIndex(4, 0, true)).toBe(3);
  });

  it("should leave movement inside the list to the browser", () => {
    expect(wrapTabIndex(4, 1, false)).toBeNull();
    expect(wrapTabIndex(4, 2, true)).toBeNull();
    expect(wrapTabIndex(1, 0, false)).toBe(0);
  });

  it("should pull focus in when it is on the dialog itself or outside the list", () => {
    expect(wrapTabIndex(3, -1, false)).toBe(0);
    expect(wrapTabIndex(3, -1, true)).toBe(2);
  });

  it("should do nothing for a dialog with no focusable items", () => {
    expect(wrapTabIndex(0, -1, false)).toBeNull();
  });
});
