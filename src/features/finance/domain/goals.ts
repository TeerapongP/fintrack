import type { Satang } from "./money";

export type DebtFreeStatus = "empty" | "in_progress" | "done";

export interface DebtFreeProgress {
  status: DebtFreeStatus;
  paidOffSatang: Satang;
  pct: number;
}

export function debtFreeProgress(baselineDebtSatang: Satang, shortTermDebtSatang: Satang): DebtFreeProgress {
  if (baselineDebtSatang <= 0) {
    return { status: shortTermDebtSatang > 0 ? "in_progress" : "empty", paidOffSatang: 0, pct: 0 };
  }
  const paidOffSatang = Math.max(0, baselineDebtSatang - shortTermDebtSatang);
  const pct = Math.min(100, (paidOffSatang / baselineDebtSatang) * 100);
  return { status: shortTermDebtSatang <= 0 ? "done" : "in_progress", paidOffSatang, pct };
}
