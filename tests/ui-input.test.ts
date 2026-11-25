import { describe, expect, it } from "vitest";
import { maskDate, maskMonth, maskTime, parseTime } from "../src/components/input-format";

describe("input masks", () => {
  it("should insert slashes when typing digits only for a date", () => {
    expect(maskDate("12", "1")).toBe("12/");
    expect(maskDate("1203", "120")).toBe("12/03/");
    expect(maskDate("12032026", "1203202")).toBe("12/03/2026");
  });

  it("should respect typed separators and cap segment length", () => {
    expect(maskDate("5/", "5")).toBe("5/");
    expect(maskDate("5/3/20269", "5/3/2026")).toBe("5/3/2026");
  });

  it("should not re-add a separator when the user deletes", () => {
    expect(maskDate("12", "12/")).toBe("12");
  });

  it("should strip non numeric characters", () => {
    expect(maskDate("1a", "1")).toBe("1");
  });

  it("should mask month and time fields", () => {
    expect(maskMonth("032026", "03202")).toBe("03/2026");
    expect(maskTime("0930", "093")).toBe("09:30");
    expect(maskTime("09", "0")).toBe("09:");
  });

  it("should parse only valid 24h times", () => {
    expect(parseTime("9:05")).toBe("09:05");
    expect(parseTime("23:59")).toBe("23:59");
    expect(parseTime("24:00")).toBeNull();
    expect(parseTime("12:60")).toBeNull();
    expect(parseTime("12")).toBeNull();
  });
});
