import { describe, expect, it } from "vitest";
import { bangkokMonth, bangkokToday } from "@/features/finance/domain/bangkok-time";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import { debtFreeProgress } from "@/features/finance/domain/goals";
import { buildInsights } from "@/features/finance/domain/insights";
import { shouldWarnUnpersisted } from "@/features/finance/data/sync";
import type { AppState, Debt } from "@/features/finance/domain/types";

const MONTH = "2026-11";

const debt = (over: Partial<Debt> = {}): Debt => ({
  id: "d1", code: "PN-001", name: "บัตรทดสอบ", provider: "-", group: "other",
  monthlyPaymentSatang: 100_000, remainingInstallments: 3, totalInstallments: 3,
  firstDueMonth: MONTH, dueDay: 15, aprPercent: null, allowPartial: false, shortTerm: true, paidOnBehalf: false,
  createdAt: "2026-11-01T00:00:00.000Z", ...over,
});

const withDebt = (): AppState => ({ ...createEmptyState(new Date("2026-11-24T00:00:00Z")), debts: [debt()] });
const dueText = (today: string) =>
  buildInsights(withDebt(), MONTH, MONTH, [], today).filter((i) => i.id === "due").map((i) => i.text);

describe("Bangkok current month", () => {
  it("should return the next Bangkok month when UTC is still the last day of the month", () => {
    const instant = new Date("2026-11-30T20:00:00Z");
    expect(bangkokToday(instant)).toBe("2026-12-01");
    expect(bangkokMonth(instant)).toBe("2026-12");
  });
});

describe("buildInsights due-day logic with an injected today", () => {
  it("should warn when the due day is within 3 days of the injected today", () => {
    expect(dueText("2026-11-12")).toHaveLength(1);
    expect(dueText("2026-11-15")).toHaveLength(1);
  });

  it("should not warn when the due day is more than 3 days away or already past", () => {
    expect(dueText("2026-11-11")).toHaveLength(0);
    expect(dueText("2026-11-16")).toHaveLength(0);
  });

  it("should take the date from the injected today, including its month, not from the device clock", () => {
    expect(dueText("2026-12-14")).toEqual(["หนี้ใกล้ครบกำหนดภายใน 3 วัน: บัตรทดสอบ"]);
    expect(dueText("2026-12-11")).toHaveLength(0);
  });
});

describe("buildInsights due-day logic across a month boundary", () => {
  const dueOnSecond = (today: string) =>
    buildInsights({ ...withDebt(), debts: [debt({ dueDay: 2 })] }, MONTH, MONTH, [], today).filter((i) => i.id === "due").length;

  it("should warn on the 29th for a debt due on the 2nd of next month", () => {
    expect(dueOnSecond("2026-11-29")).toBe(1);
    expect(dueOnSecond("2026-11-30")).toBe(1);
  });

  it("should not warn four days before a due date in the next month", () => {
    expect(dueOnSecond("2026-11-28")).toBe(0);
  });

  it("should clamp a day-31 due date to the last day of a short month", () => {
    const dueOn31 = (today: string) =>
      buildInsights({ ...withDebt(), debts: [debt({ dueDay: 31 })] }, MONTH, MONTH, [], today).filter((i) => i.id === "due").length;
    expect(dueOn31("2026-11-27")).toBe(1);
    expect(dueOn31("2026-11-26")).toBe(0);
  });
});

describe("debtFreeProgress", () => {
  it("should be empty and not complete when there never was short-term debt", () => {
    expect(debtFreeProgress(0, 0)).toEqual({ status: "empty", paidOffSatang: 0, pct: 0 });
  });

  it("should be in progress with partial percentage when debt remains", () => {
    expect(debtFreeProgress(1_000_000, 400_000)).toEqual({ status: "in_progress", paidOffSatang: 600_000, pct: 60 });
  });

  it("should be done only when a baseline existed and no debt remains", () => {
    expect(debtFreeProgress(1_000_000, 0)).toEqual({ status: "done", paidOffSatang: 1_000_000, pct: 100 });
  });

  it("should not report negative progress when debt grew above the baseline", () => {
    expect(debtFreeProgress(1_000_000, 1_200_000)).toEqual({ status: "in_progress", paidOffSatang: 0, pct: 0 });
  });

  it("should be in progress at 0 percent when debt exists but no baseline was recorded", () => {
    expect(debtFreeProgress(0, 500_000).status).toBe("in_progress");
  });
});

describe("shouldWarnUnpersisted", () => {
  it("should warn only for the local backend with unusable storage", () => {
    expect(shouldWarnUnpersisted("local", false)).toBe(true);
    expect(shouldWarnUnpersisted("local", true)).toBe(false);
  });

  it("should never warn in cloud mode, whatever localStorage does", () => {
    expect(shouldWarnUnpersisted("cloud", false)).toBe(false);
    expect(shouldWarnUnpersisted("cloud", true)).toBe(false);
  });
});
