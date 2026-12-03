import { newId } from "@/lib/uuid";
import type { AppState } from "./types";

export function remapIdsForImport(imported: AppState, current: AppState, makeId: () => string = newId): AppState {
  const remapper = <T extends { id: string }>(rows: T[], owned: T[]) => {
    const ownedIds = new Map(owned.map((r) => [r.id.toLowerCase(), r.id]));
    const map = new Map<string, string>();
    for (const row of rows) {
      const key = row.id.toLowerCase();
      if (!map.has(key)) map.set(key, ownedIds.get(key) ?? makeId());
    }
    return { map, rows: rows.map((row) => ({ ...row, id: map.get(row.id.toLowerCase())! })) };
  };
  const debts = remapper(imported.debts, current.debts);
  const receivables = remapper(imported.receivables, current.receivables);
  const payments = remapper(imported.payments, current.payments);
  const repayments = remapper(imported.receivableRepayments, current.receivableRepayments);
  return {
    ...imported,
    budgetItems: remapper(imported.budgetItems, current.budgetItems).rows,
    goals: remapper(imported.goals, current.goals).rows,
    assets: remapper(imported.assets, current.assets).rows,
    transactions: remapper(imported.transactions, current.transactions).rows,
    debts: debts.rows,
    receivables: receivables.rows,
    payments: payments.rows.map((p) => ({ ...p, debtId: debts.map.get(p.debtId.toLowerCase()) ?? p.debtId })),
    receivableRepayments: repayments.rows.map((r) => ({
      ...r,
      receivableId: receivables.map.get(r.receivableId.toLowerCase()) ?? r.receivableId,
    })),
  };
}
