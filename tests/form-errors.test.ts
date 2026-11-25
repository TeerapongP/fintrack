import { describe, expect, it } from "vitest";
import { clearErrors, pruneChangedErrors } from "../src/components/form-errors";

describe("clearErrors", () => {
  it("should remove only the named errors when they exist", () => {
    expect(clearErrors({ date: "x", time: "y" }, "date")).toEqual({ time: "y" });
  });

  it("should return the same object when none of the keys has an error", () => {
    const errors = { time: "y" };
    expect(clearErrors(errors, "date")).toBe(errors);
  });
});

describe("pruneChangedErrors", () => {
  const before = { date: "", amount: "10", note: "a" };

  it("should clear the date error as soon as the date value changes", () => {
    const next = pruneChangedErrors({ date: "กรอกวันที่เป็น dd/MM/yyyy", amount: "bad" }, before, { ...before, date: "2026-11-25" });
    expect(next).toEqual({ amount: "bad" });
  });

  it("should keep errors of fields whose value did not change", () => {
    const errors = { date: "bad" };
    expect(pruneChangedErrors(errors, before, { ...before, note: "b" })).toBe(errors);
  });

  it("should also clear the dependent field errors", () => {
    const next = pruneChangedErrors({ total: "too small" }, { remaining: "5", total: "3" }, { remaining: "2", total: "3" }, { remaining: ["total"] });
    expect(next).toEqual({});
  });

  it("should treat a changed array value as a change", () => {
    const next = pruneChangedErrors({ categoryIds: "pick one" }, { categoryIds: [] as string[] }, { categoryIds: ["food"] });
    expect(next).toEqual({});
  });
});
