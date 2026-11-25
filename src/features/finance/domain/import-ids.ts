import { newId } from "@/lib/uuid";
import type { AppState } from "./types";

/**
 * Gives every row of `imported` a fresh id unless that id already belongs to `current` (same-account restore), and
 * rewrites the foreign keys (`payments.debtId`, `receivableRepayments.receivableId`) to match. Row ids are primary keys
 * in the cloud; a backup taken from another account carries ids that account owns, and the database would refuse them.
 * Ids are compared in lower case, like `validateState` does, so an upper-case foreign key still finds its parent.
 * Codes (debt codes, category ids) are not ids and stay as they are.
 */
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
