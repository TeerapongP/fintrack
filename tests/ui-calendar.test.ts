import { describe, expect, it } from "vitest";
import { buildMonthGrid, calendarCellId, escapeClosesPopover, focusTargetOnClose, gridKeyAction, startFocusIso, isDayDisabled, moveFocus, shiftDays, shiftMonths, weekdayOf } from "../src/components/calendar-grid";

const cells = (month: string, bounds = {}) => buildMonthGrid(month, bounds).flat().filter((c) => c !== null);

describe("buildMonthGrid", () => {
  it("should start November 2026 on Sunday with no leading blanks and 5 weeks", () => {
    const weeks = buildMonthGrid("2026-11");
    expect(weeks).toHaveLength(5);
    expect(weeks[0][0]).toMatchObject({ iso: "2026-11-01", day: 1 });
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });

  it("should pad two leading blanks when the month starts on Tuesday", () => {
    const first = buildMonthGrid("2026-12")[0];
    expect(first.slice(0, 2)).toEqual([null, null]);
    expect(first[2]).toMatchObject({ iso: "2026-12-01" });
  });

  it("should pad trailing blanks so the last week has 7 slots", () => {
    const last = buildMonthGrid("2026-12").at(-1)!;
    expect(last).toHaveLength(7);
    expect(last.filter((c) => c === null)).toHaveLength(7 - 1 - weekdayOf("2026-12-31"));
  });

  it("should list every day once for months of 28, 29, 30 and 31 days", () => {
    expect(cells("2026-02")).toHaveLength(28);
    expect(cells("2024-02")).toHaveLength(29);
    expect(cells("2026-11")).toHaveLength(30);
    expect(cells("2026-12")).toHaveLength(31);
  });

  it("should fit February 2026 into exactly four full weeks", () => {
    const weeks = buildMonthGrid("2026-02");
    expect(weeks).toHaveLength(4);
    expect(weeks.flat().every((c) => c !== null)).toBe(true);
  });

  it("should include the 29th of February only in a leap year", () => {
    expect(cells("2024-02").map((c) => c!.iso)).toContain("2024-02-29");
    expect(cells("2026-02").map((c) => c!.iso)).not.toContain("2026-02-29");
    expect(cells("2100-02")).toHaveLength(28);
    expect(cells("2000-02")).toHaveLength(29);
  });

  it("should disable days before min and after max, keeping the bounds enabled", () => {
    const disabled = cells("2026-11", { min: "2026-11-10", max: "2026-11-20" }).filter((c) => c!.disabled).map((c) => c!.day);
    expect(disabled).toEqual([...Array.from({ length: 9 }, (_, i) => i + 1), ...Array.from({ length: 10 }, (_, i) => i + 21)]);
  });

  it("should disable the whole month when it lies outside the bounds", () => {
    expect(cells("2026-10", { min: "2026-11-01" }).every((c) => c!.disabled)).toBe(true);
    expect(cells("2026-12", { max: "2026-11-30" }).every((c) => c!.disabled)).toBe(true);
  });

  it("should leave every day enabled when there are no bounds", () => {
    expect(cells("2026-11").some((c) => c!.disabled)).toBe(false);
  });
});

describe("isDayDisabled", () => {
  it("should treat an empty bound as no bound", () => {
    expect(isDayDisabled("2026-11-10", "", "")).toBe(false);
    expect(isDayDisabled("2026-11-10", "2026-11-11")).toBe(true);
    expect(isDayDisabled("2026-11-10", undefined, "2026-11-09")).toBe(true);
  });
});

describe("keyboard navigation", () => {
  it("should move by day and by week with the arrow keys across month ends", () => {
    expect(moveFocus("2026-11-30", "ArrowRight")).toBe("2026-12-01");
    expect(moveFocus("2026-12-01", "ArrowLeft")).toBe("2026-11-30");
    expect(moveFocus("2026-11-24", "ArrowDown")).toBe("2026-12-01");
    expect(moveFocus("2026-11-03", "ArrowUp")).toBe("2026-10-27");
  });

  it("should cross the leap day and year boundary correctly", () => {
    expect(shiftDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(shiftDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(shiftDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("should clamp the day when paging to a shorter month", () => {
    expect(shiftMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(shiftMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(moveFocus("2026-03-31", "PageUp")).toBe("2026-02-28");
    expect(shiftMonths("2026-11-15", 12)).toBe("2027-11-15");
  });

  it("should jump to the first and last day of the month and ignore other keys", () => {
    expect(moveFocus("2026-11-15", "Home")).toBe("2026-11-01");
    expect(moveFocus("2026-11-15", "End")).toBe("2026-11-30");
    expect(moveFocus("2026-11-15", "a")).toBeNull();
  });
});

describe("aria-activedescendant", () => {
  it("should name an existing day button for every key that moves the focus", () => {
    const ids = new Set(buildMonthGrid("2026-11").flat().filter((c) => c !== null).map((c) => calendarCellId("pop", c.iso)));
    const expected: Record<string, string> = {
      ArrowLeft: "2026-11-14", ArrowRight: "2026-11-16", ArrowUp: "2026-11-08", ArrowDown: "2026-11-22", Home: "2026-11-01", End: "2026-11-30",
    };
    for (const [key, day] of Object.entries(expected)) {
      expect(moveFocus("2026-11-15", key)).toBe(day);
      expect(ids.has(calendarCellId("pop", day))).toBe(true);
    }
  });

  it("should build one distinct id per day under the popover id", () => {
    expect(calendarCellId("pop", "2026-11-15")).toBe("pop-2026-11-15");
    expect(calendarCellId("a", "2026-11-15")).not.toBe(calendarCellId("b", "2026-11-15"));
  });

  it("should keep PageUp and PageDown on the same relative day when the month allows", () => {
    expect(moveFocus("2026-11-15", "PageDown")).toBe("2026-12-15");
    expect(moveFocus("2026-11-15", "PageUp")).toBe("2026-10-15");
  });
});

describe("popover focus and key decisions", () => {
  it("should return focus to the text field when it had focus, otherwise to the calendar button", () => {
    expect(focusTargetOnClose(true)).toBe("text");
    expect(focusTargetOnClose(false)).toBe("opener");
  });

  it("should open on the typed date, else today, clamped into min and max", () => {
    expect(startFocusIso("2026-11-10", "2026-11-24")).toBe("2026-11-10");
    expect(startFocusIso(null, "2026-11-24")).toBe("2026-11-24");
    expect(startFocusIso(null, "2026-11-24", "2026-12-01")).toBe("2026-12-01");
    expect(startFocusIso("2027-01-01", "2026-11-24", undefined, "2026-12-31")).toBe("2026-12-31");
  });

  it("should swallow Escape only while the popover is open", () => {
    expect(escapeClosesPopover("Escape", true)).toBe(true);
    expect(escapeClosesPopover("Escape", false)).toBe(false);
    expect(escapeClosesPopover("Enter", true)).toBe(false);
  });

  it("should close on Escape from anywhere in the popover, but select and move only from the grid", () => {
    expect(gridKeyAction("Escape", false, "2026-11-10")).toEqual({ kind: "close" });
    expect(gridKeyAction("Enter", true, "2026-11-10")).toEqual({ kind: "select" });
    expect(gridKeyAction(" ", true, "2026-11-10")).toEqual({ kind: "select" });
    expect(gridKeyAction("ArrowRight", true, "2026-11-10")).toEqual({ kind: "move", iso: "2026-11-11" });
    expect(gridKeyAction("Enter", false, "2026-11-10")).toBeNull();
    expect(gridKeyAction("ArrowRight", false, "2026-11-10")).toBeNull();
    expect(gridKeyAction("a", true, "2026-11-10")).toBeNull();
  });
});
