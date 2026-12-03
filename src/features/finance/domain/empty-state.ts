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

export const emptyStateFor = (today: string): AppState => createEmptyState(new Date(`${today}T12:00:00+07:00`));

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
    assets: [],
  };
}

const isDefaultGoal = (g: Pick<Goal, "name" | "kind" | "targetSatang">): boolean =>
  DEFAULT_GOALS.some((d) => g.name === d.name && g.kind === d.kind && g.targetSatang === d.targetSatang);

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
    state.receivableRepayments.length === 0 &&
    state.assets.length === 0
  );
}
