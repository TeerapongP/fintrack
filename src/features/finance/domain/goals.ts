import type { Satang } from "./money";

export type DebtFreeStatus = "empty" | "in_progress" | "done";

export interface DebtFreeProgress {
  status: DebtFreeStatus;
  paidOffSatang: Satang;
  /** 0 to 100. Always 0 for the empty state, so an unstarted goal never looks finished. */
  pct: number;
}

/**
 * The debt-free goal is only "done" when the user once had short-term debt (baseline above 0) and none is left.
 * With no baseline and no short-term debt there is nothing to pay off yet, so the goal is "empty", not complete.
 */
export function debtFreeProgress(baselineDebtSatang: Satang, shortTermDebtSatang: Satang): DebtFreeProgress {
  if (baselineDebtSatang <= 0) {
    return { status: shortTermDebtSatang > 0 ? "in_progress" : "empty", paidOffSatang: 0, pct: 0 };
  }
  const paidOffSatang = Math.max(0, baselineDebtSatang - shortTermDebtSatang);
  const pct = Math.min(100, (paidOffSatang / baselineDebtSatang) * 100);
  return { status: shortTermDebtSatang <= 0 ? "done" : "in_progress", paidOffSatang, pct };
}
