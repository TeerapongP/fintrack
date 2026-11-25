import { bangkokMonth } from "./bangkok-time";
import type { AppState, Goal } from "./types";
import { newId } from "@/lib/uuid";

const DEFAULT_GOALS: Pick<Goal, "name" | "kind" | "targetSatang">[] = [
  { name: "Emergency Fund Level 1", kind: "emergency_level", targetSatang: 1_000_000 },
  { name: "Emergency Fund Level 2", kind: "emergency_level", targetSatang: 3_000_000 },
  { name: "Emergency Fund Level 3", kind: "emergency_level", targetSatang: 10_000_000 },
  { name: "Emergency Fund Level 4", kind: "emergency_level", targetSatang: 15_000_000 },
  { name: "Debt-Free Goal (หนี้ระยะสั้นเหลือ 0 บาท)", kind: "debt_free", targetSatang: 0 },
];

/** A fresh account whose plan starts in the month of a Bangkok date (noon, so no timezone edge). */
export const emptyStateFor = (today: string): AppState => createEmptyState(new Date(`${today}T12:00:00+07:00`));

/** What every new user starts with: no personal figures, only the product's default goals. */
export function createEmptyState(now: Date = new Date()): AppState {
  return {
    settings: {
      grossSalarySatang: 0,
      netSalarySatang: 0,
      pvdMonthlySatang: 0,
      openingSavingsSatang: 0,
      minReserveSatang: 0,
      extraIncomeMonthlySatang: 0,
      carFullPaymentSatang: 0,
      planStartMonth: bangkokMonth(now),
      salaryDay: null,
      savingsPlanDay: null,
      baselineDebtSatang: 0,
      customCategories: [],
    },
    budgetItems: [],
    debts: [],
    payments: [],
    transactions: [],
    goals: DEFAULT_GOALS.map((g, sortOrder) => ({ id: newId(), sortOrder, ...g })),
    receivables: [],
    receivableRepayments: [],
  };
}

const isDefaultGoal = (g: Pick<Goal, "name" | "kind" | "targetSatang">): boolean =>
  DEFAULT_GOALS.some((d) => g.name === d.name && g.kind === d.kind && g.targetSatang === d.targetSatang);

/**
 * True when nothing the user typed or imported is in the state. Goals count only when one is not a product default:
 * a settings row created by the server (no goals yet) and a fresh account (the five default goals) are both blank.
 * The plan start month counts as typed when it is not the current Bangkok month (`createEmptyState`'s default), so
 * an account untouched since an earlier month is not blank either, which only ever errs towards not overwriting it.
 */
export function isBlankState(state: AppState, currentMonth: string): boolean {
  const s = state.settings;
  const figures = [
    s.grossSalarySatang, s.netSalarySatang, s.pvdMonthlySatang, s.openingSavingsSatang, s.minReserveSatang,
    s.extraIncomeMonthlySatang, s.carFullPaymentSatang, s.baselineDebtSatang,
  ];
  const goalsUntouched = state.goals.every(isDefaultGoal);
  return (
    s.planStartMonth === currentMonth &&
    figures.every((v) => v === 0) &&
    s.salaryDay === null &&
    s.savingsPlanDay === null &&
    s.customCategories.length === 0 &&
    goalsUntouched &&
    state.budgetItems.length === 0 &&
    state.debts.length === 0 &&
    state.payments.length === 0 &&
    state.transactions.length === 0 &&
    state.receivables.length === 0 &&
    state.receivableRepayments.length === 0
  );
}
