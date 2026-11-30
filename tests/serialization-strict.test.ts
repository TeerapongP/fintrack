import { describe, expect, it } from "vitest";
import { exportJson, parseImport, transactionsToCsv } from "@/features/finance/domain/serialization";
import type { AppState, Transaction } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";

const NOW = new Date("2026-11-24T00:00:00Z");

type Mutation = (s: AppState) => void;

function importWith(mutate: Mutation) {
  const s = createNov2026State(NOW);
  mutate(s);
  return parseImport(exportJson(s));
}

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RECEIVABLE_ID = ID(900);

const payment = (s: AppState, over: Record<string, unknown> = {}) => ({
  id: ID(901), debtId: s.debts[0].id, month: "2026-11", kind: "installment" as const, amountSatang: 100, discountSatang: 0,
  paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web" as const, ...over,
});
const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: ID(902), type: "expense", amountSatang: 100, occurredAt: "2026-11-02T09:00", categoryId: "food",
  paymentMethod: "", note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web", ...over,
});
const receivable = (over: Record<string, unknown> = {}) => ({
  id: RECEIVABLE_ID, person: "a", description: "", principalSatang: 100, lentOn: "2026-11-01", dueDate: null,
  createdAt: "2026-11-01T00:00:00.000Z", ...over,
});
const repayment = (over: Record<string, unknown> = {}) => ({
  id: ID(903), receivableId: RECEIVABLE_ID, amountSatang: 50, receivedOn: "2026-11-02", note: "", voidedAt: null,
  source: "web" as const, ...over,
});

describe("import accepts what the database accepts", () => {
  it("should accept a state with valid payments, transactions and receivables", () => {
    const r = importWith((s) => {
      s.payments.push(payment(s));
      s.transactions.push(tx({ recurrence: "weekly", recurrenceUntil: "2026-12-31" }));
      s.receivables.push(receivable({ dueDate: "2026-12-01" }) as AppState["receivables"][number]);
      s.receivableRepayments.push(repayment() as AppState["receivableRepayments"][number]);
    });
    expect(r.ok).toBe(true);
  });

  it("should accept a paidAt with an explicit offset because the column is timestamptz", () => {
    expect(importWith((s) => s.payments.push(payment(s, { paidAt: "2026-11-24T10:00:00+07:00" }))).ok).toBe(true);
  });
});

describe("import enforces the repayment cap the database trigger enforces", () => {
  const importRepayments = (amounts: { amountSatang: number; voidedAt?: string | null }[]) =>
    importWith((s) => {
      s.receivables.push(receivable({ person: "สมชาย" }) as AppState["receivables"][number]);
      amounts.forEach((over, i) => {
        s.receivableRepayments.push(repayment({ id: ID(950 + i), ...over }) as AppState["receivableRepayments"][number]);
      });
    });

  it("should name the person when active repayments add up to more than the amount lent", () => {
    const r = importRepayments([{ amountSatang: 60 }, { amountSatang: 60 }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("สมชาย");
  });

  it("should accept repayments that add up to exactly the amount lent", () => {
    expect(importRepayments([{ amountSatang: 60 }, { amountSatang: 40 }]).ok).toBe(true);
  });

  it("should not count a voided repayment against the cap", () => {
    expect(importRepayments([{ amountSatang: 100 }, { amountSatang: 100, voidedAt: "2026-11-03T10:00" }]).ok).toBe(true);
  });

  it("should refuse a single repayment above the amount lent", () => {
    expect(importRepayments([{ amountSatang: 101 }]).ok).toBe(false);
  });
});

describe("import rejects what the database rejects", () => {
  const rejected: [string, Mutation][] = [
    ["payment paidAt is free text", (s) => s.payments.push(payment(s, { paidAt: "yesterday" }))],
    ["payment paidAt is a date without time", (s) => s.payments.push(payment(s, { paidAt: "2026-11-24" }))],
    ["payment paidAt is not a real date", (s) => s.payments.push(payment(s, { paidAt: "2026-02-31T10:00" }))],
    ["payment amount is zero", (s) => s.payments.push(payment(s, { amountSatang: 0 }))],
    ["transaction amount is zero", (s) => s.transactions.push(tx({ amountSatang: 0 }))],
    ["transaction occurredAt has an offset the timestamp column would drop", (s) => s.transactions.push(tx({ occurredAt: "2026-11-02T09:00:00Z" }))],
    ["transaction occurredAt is malformed", (s) => s.transactions.push(tx({ occurredAt: "2026-13-02T09:00" }))],
    ["transaction recurrenceUntil is malformed", (s) => s.transactions.push(tx({ recurrenceUntil: "31/12/2026" }))],
    ["receivable principal is zero", (s) => s.receivables.push(receivable({ principalSatang: 0 }) as AppState["receivables"][number])],
    ["receivable lentOn is malformed", (s) => s.receivables.push(receivable({ lentOn: "01/11/2026" }) as AppState["receivables"][number])],
    ["receivable dueDate is not a real date", (s) => s.receivables.push(receivable({ dueDate: "2026-02-30" }) as AppState["receivables"][number])],
    ["repayment amount is zero", (s) => s.receivableRepayments.push(repayment({ amountSatang: 0 }) as AppState["receivableRepayments"][number])],
    ["repayment receivedOn is malformed", (s) => s.receivableRepayments.push(repayment({ receivedOn: "tomorrow" }) as AppState["receivableRepayments"][number])],
    ["repayment voidedAt is not a time", (s) => s.receivableRepayments.push(repayment({ voidedAt: "never" }) as AppState["receivableRepayments"][number])],
  ];

  it.each(rejected)("should reject the import when %s", (_name, mutate) => {
    expect(importWith(mutate).ok).toBe(false);
  });
});

describe("csv formula injection", () => {
  it.each<[string, string]>([
    ["=SUM(A1)", "'=SUM(A1)"],
    ["+1+1", "'+1+1"],
    ["-2+3", "'-2+3"],
    ["@cmd", "'@cmd"],
    ["\tTAB", "'\tTAB"],
    ["\rCR", "\"'\rCR\""],
  ])("should prefix an apostrophe when a note starts with %j", (note, expectedField) => {
    const s = createNov2026State(NOW);
    s.transactions.push(tx({ note }));
    expect(transactionsToCsv(s)).toContain(`,${expectedField},`);
  });

  it("should leave ordinary notes untouched", () => {
    const s = createNov2026State(NOW);
    s.transactions.push(tx({ note: "lunch = 100" }));
    expect(transactionsToCsv(s)).toContain(",lunch = 100,");
  });

  it("should still quote a defused cell that contains a comma", () => {
    const s = createNov2026State(NOW);
    s.transactions.push(tx({ note: "=A1,B1" }));
    expect(transactionsToCsv(s)).toContain(`"'=A1,B1"`);
  });
});

describe("import enforces database identity and reference rules", () => {
  const ID_ = ID;
  const error = (mutate: Mutation) => {
    const r = importWith(mutate);
    return r.ok ? null : r.error;
  };

  it.each<[string, Mutation]>([
    ["a debt id is not a uuid", (s) => { s.debts[0].id = "debt-1"; s.payments = []; }],
    ["a transaction id is not a uuid", (s) => s.transactions.push(tx({ id: "t1" }))],
    ["a goal id is not a uuid", (s) => { s.goals[0].id = "g1"; }],
    ["a budget item id is not a uuid", (s) => { s.budgetItems[0].id = "b1"; }],
    ["a receivable id is not a uuid", (s) => s.receivables.push(receivable({ id: "r1" }) as AppState["receivables"][number])],
    ["a payment debtId is not a uuid", (s) => s.payments.push(payment(s, { debtId: "d" }))],
  ])("should reject the import when %s", (_name, mutate) => {
    expect(importWith(mutate).ok).toBe(false);
  });

  it("should accept any 8-4-4-4-12 hex id because the Postgres uuid type does", () => {
    expect(importWith((s) => s.transactions.push(tx({ id: "00000000-0000-0000-0000-000000000001" }))).ok).toBe(true);
  });

  it("should reject an apr above 999.999 and an apr with more than three decimals", () => {
    expect(importWith((s) => { s.debts[0].aprPercent = 1000; }).ok).toBe(false);
    expect(importWith((s) => { s.debts[0].aprPercent = 12.3456; }).ok).toBe(false);
    expect(importWith((s) => { s.debts[0].aprPercent = 999.999; }).ok).toBe(true);
    expect(importWith((s) => { s.debts[0].aprPercent = 12.125; }).ok).toBe(true);
  });

  it("should reject duplicate debt codes ignoring case and name both debts", () => {
    const message = error((s) => {
      s.debts[1].code = s.debts[0].code.toLowerCase();
    });
    expect(message).toContain("ซ้ำ");
    expect(message).toContain("debts.1.code");
  });

  it("should reject a payment whose debt is not in the file and say which payment", () => {
    const message = error((s) => s.payments.push(payment(s, { debtId: ID_(777), month: "2026-10" })));
    expect(message).toContain("payments.0.debtId");
    expect(message).toContain("2026-10");
  });

  it("should reject a repayment whose receivable is not in the file", () => {
    const message = error((s) => s.receivableRepayments.push(repayment({ receivableId: ID_(778) }) as AppState["receivableRepayments"][number]));
    expect(message).toContain("receivableRepayments.0.receivableId");
  });

  it("should reject duplicate ids inside one collection", () => {
    const message = error((s) => s.transactions.push(tx({ id: ID_(5) }), tx({ id: ID_(5) })));
    expect(message).toContain("transactions.1.id");
  });

  it("should normalise voided and paid times to Bangkok wall-clock when they carry an offset", () => {
    const r = importWith((s) => {
      s.receivables.push(receivable() as AppState["receivables"][number]);
      s.receivableRepayments.push(repayment({ voidedAt: "2026-11-11T00:00:00.000Z" }) as AppState["receivableRepayments"][number]);
      s.payments.push(payment(s, { paidAt: "2026-11-24T10:00:00+07:00" }));
    });
    expect(r.ok && r.state.receivableRepayments[0].voidedAt).toBe("2026-11-11T07:00");
    expect(r.ok && r.state.payments[0].paidAt).toBe("2026-11-24T10:00");
  });
});
