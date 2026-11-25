import { describe, expect, it } from "vitest";
import { remapIdsForImport } from "@/features/finance/domain/import-ids";
import { validateState } from "@/features/finance/domain/serialization";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import type { AppState } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";

const NOW = new Date("2026-11-24T00:00:00Z");
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function backup(): AppState {
  const s = createNov2026State(NOW);
  s.payments = [{
    id: uuid(901), debtId: s.debts[0].id, month: "2026-11", kind: "installment", amountSatang: 100, discountSatang: 0,
    paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web",
  }];
  s.receivables = [{
    id: uuid(902), person: "a", description: "", principalSatang: 500, lentOn: "2026-11-01", dueDate: null,
    createdAt: "2026-11-01T00:00:00.000Z",
  }];
  s.receivableRepayments = [{
    id: uuid(903), receivableId: uuid(902), amountSatang: 50, receivedOn: "2026-11-02", note: "", voidedAt: null, source: "web",
  }];
  s.transactions = [{
    id: uuid(904), type: "expense", amountSatang: 100, occurredAt: "2026-11-02T09:00", categoryId: "food", paymentMethod: "",
    note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web",
  }];
  return s;
}

const counter = () => {
  let n = 5000;
  return () => uuid(n++);
};

describe("remapIdsForImport", () => {
  it("should give every row of a file from another account a new id when the current state owns none of them", () => {
    const file = backup();
    const out = remapIdsForImport(file, createEmptyState(NOW));
    const old = new Set([
      ...file.debts, ...file.payments, ...file.budgetItems, ...file.goals, ...file.transactions, ...file.receivables,
      ...file.receivableRepayments,
    ].map((r) => r.id));
    const fresh = [
      ...out.debts, ...out.payments, ...out.budgetItems, ...out.goals, ...out.transactions, ...out.receivables,
      ...out.receivableRepayments,
    ].map((r) => r.id);
    expect(fresh.every((id) => !old.has(id))).toBe(true);
    expect(new Set(fresh).size).toBe(fresh.length);
  });

  it("should keep foreign keys pointing at the renamed parents", () => {
    const file = backup();
    const out = remapIdsForImport(file, createEmptyState(NOW));
    expect(out.payments[0].debtId).toBe(out.debts[0].id);
    expect(out.payments[0].debtId).not.toBe(file.debts[0].id);
    expect(out.receivableRepayments[0].receivableId).toBe(out.receivables[0].id);
    expect(validateState(out).ok).toBe(true);
  });

  it("should leave debt codes, category ids and every other field untouched", () => {
    const file = backup();
    const out = remapIdsForImport(file, createEmptyState(NOW));
    expect(out.debts.map((d) => d.code)).toEqual(file.debts.map((d) => d.code));
    expect(out.transactions[0].categoryId).toBe("food");
    expect(out.budgetItems.map((b) => b.categoryIds)).toEqual(file.budgetItems.map((b) => b.categoryIds));
    expect(out.settings).toEqual(file.settings);
    const withoutId = (d: AppState["debts"][number]) => ({ ...d, id: "" });
    expect(out.debts.map(withoutId)).toEqual(file.debts.map(withoutId));
  });

  it("should keep the ids the current state already owns (same-account restore) and rewrite only the others", () => {
    const file = backup();
    const current = createEmptyState(NOW);
    current.debts = [file.debts[0]];
    current.receivables = [file.receivables[0]];
    const out = remapIdsForImport(file, current);
    expect(out.debts[0].id).toBe(file.debts[0].id);
    expect(out.debts[1].id).not.toBe(file.debts[1].id);
    expect(out.receivables[0].id).toBe(file.receivables[0].id);
    expect(out.payments[0].debtId).toBe(file.debts[0].id);
    expect(out.receivableRepayments[0].receivableId).toBe(file.receivables[0].id);
    expect(out.transactions[0].id).not.toBe(file.transactions[0].id);
  });

  it("should not change its input", () => {
    const file = backup();
    const snapshot = JSON.stringify(file);
    remapIdsForImport(file, createEmptyState(NOW));
    expect(JSON.stringify(file)).toBe(snapshot);
  });

  it("should use the injected id source so the result can be pinned", () => {
    const out = remapIdsForImport(backup(), createEmptyState(NOW), counter());
    expect(out.debts[0].id).toBe(uuid(5000));
  });

  it("should leave a payment whose debt is missing pointing at the same id instead of inventing one", () => {
    const file = backup();
    file.payments[0] = { ...file.payments[0], debtId: uuid(999) };
    expect(remapIdsForImport(file, createEmptyState(NOW)).payments[0].debtId).toBe(uuid(999));
  });

  it("should map duplicate ids of one collection to one new id consistently", () => {
    const file = backup();
    file.goals = [file.goals[0], { ...file.goals[0] }];
    const out = remapIdsForImport(file, createEmptyState(NOW));
    expect(out.goals[0].id).toBe(out.goals[1].id);
  });
});
