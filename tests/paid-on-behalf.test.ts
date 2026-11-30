import { describe, expect, it } from "vitest";
import { computeKpis, monthSummary } from "@/features/finance/domain/cashflow";
import { totalDebtOutflow } from "@/features/finance/domain/schedule";
import { rowsToState, stateToRows } from "@/features/finance/data/mappers";
import { parseLocalState, serializeLocalState } from "@/features/finance/data/persist-storage";
import { exportJson, parseImport, validateState } from "@/features/finance/domain/serialization";
import { createNov2026State } from "./fixtures/nov-2026";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const seed = () => createNov2026State(new Date("2026-11-24T00:00:00Z"));

/** A payload written before the flag existed: every debt lacks `paidOnBehalf`. */
function withoutFlag(state: ReturnType<typeof seed>) {
  return { ...state, debts: state.debts.map((d) => Object.fromEntries(Object.entries(d).filter(([key]) => key !== "paidOnBehalf"))) };
}

describe("paidOnBehalf compatibility", () => {
  it("should load as false when an exported file has no paidOnBehalf field", () => {
    const text = JSON.stringify({ app: "fintrack", version: 1, state: withoutFlag(seed()) });
    const result = parseImport(text);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.state.debts.every((d) => d.paidOnBehalf === false)).toBe(true);
  });

  it("should keep true when exporting then importing", () => {
    const state = seed();
    state.debts[0] = { ...state.debts[0], paidOnBehalf: true };
    const result = parseImport(exportJson(state));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state.debts[0].paidOnBehalf).toBe(true);
      expect(result.state.debts.slice(1).every((d) => d.paidOnBehalf === false)).toBe(true);
    }
  });

  it("should load as false when an old local copy has debts without the field", () => {
    const raw = JSON.stringify({ state: { state: withoutFlag(seed()) }, version: 1 });
    const checked = validateState(parseLocalState(raw));
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.state.debts.every((d) => d.paidOnBehalf === false)).toBe(true);
  });

  it("should keep true when serializing the local copy and validating it again", () => {
    const state = seed();
    state.debts[1] = { ...state.debts[1], paidOnBehalf: true };
    const checked = validateState(parseLocalState(serializeLocalState(state)));
    expect(checked).toEqual({ ok: true, state });
  });

  it("should validate the existing seed fixture when the flag is false everywhere", () => {
    const state = seed();
    expect(state.debts.every((d) => d.paidOnBehalf === false)).toBe(true);
    expect(validateState(state)).toEqual({ ok: true, state });
  });
});

describe("paid_on_behalf mapping", () => {
  it("should write and read paid_on_behalf when converting a debt to a row and back", () => {
    const state = seed();
    state.debts[0] = { ...state.debts[0], paidOnBehalf: true };
    const rows = stateToRows(state, USER_ID);
    expect(rows.debts[0].paid_on_behalf).toBe(true);
    expect(rows.debts[1].paid_on_behalf).toBe(false);
    expect(rowsToState(rows)).toEqual(state);
  });

  it("should read false when a cloud row has no paid_on_behalf column yet", () => {
    const rows = stateToRows(seed(), USER_ID);
    rows.debts = rows.debts.map((d) => Object.fromEntries(Object.entries(d).filter(([key]) => key !== "paid_on_behalf")) as typeof d);
    const state = rowsToState(rows);
    expect(state?.debts.every((d) => d.paidOnBehalf === false)).toBe(true);
  });
});

describe("DTI and cash out with paidOnBehalf", () => {
  const MONTH = "2026-11";
  const build = (debts: ReturnType<typeof seed>["debts"]) => {
    const base = seed();
    return { ...base, debts, payments: [], transactions: [], budgetItems: [] };
  };
  const debtOf = (id: string, monthlyBaht: number, paidOnBehalf: boolean) => ({
    ...seed().debts[0], id, code: id.toUpperCase(), monthlyPaymentSatang: monthlyBaht * 100, remainingInstallments: 6,
    firstDueMonth: MONTH, paidOnBehalf,
  });

  it("should exclude the on-behalf debt from dtiPct and keep cash available unchanged when debtBurden still includes it and the money is reimbursed", () => {
    const own = build([debtOf("own", 1000, false)]);
    const both = build([debtOf("own", 1000, false), debtOf("dad", 2000, true)]);
    const kOwn = computeKpis(own, MONTH);
    const kBoth = computeKpis(both, MONTH);
    expect(kBoth.dtiPct).toBe(kOwn.dtiPct);
    expect(kBoth.debtBurden).toBe(kOwn.debtBurden + 200000);
    // The 2,000 baht instalment leaves the account but is transferred back in full, so available cash is unchanged.
    expect(kBoth.available).toBe(kOwn.available);
    expect(monthSummary(both, MONTH).ownDebtBurdenSatang).toBe(100000);
  });

  it("should give dtiPct 0 when the on-behalf debt is the only debt", () => {
    const state = build([debtOf("dad", 2000, true)]);
    const k = computeKpis(state, MONTH);
    expect(k.debtBurden).toBe(200000);
    expect(k.dtiPct).toBe(0);
  });
});

describe("totalDebtOutflow excludeOnBehalf and monthSummary", () => {
  const MONTH = "2026-11";
  const mk = (id: string, group: "paynext" | "other", paidOnBehalf: boolean) => ({
    ...seed().debts[0], id, code: id.toUpperCase(), group, monthlyPaymentSatang: 100000, remainingInstallments: 6,
    firstDueMonth: MONTH, paidOnBehalf,
  });
  const pay = (debtId: string, kind: "partial" | "payoff", amountSatang: number, n: number) => ({
    id: `00000000-0000-4000-8000-00000000010${n}`, debtId, month: MONTH, kind, amountSatang, discountSatang: 0,
    paidAt: "2026-11-10T10:00", note: "", voidedAt: null, source: "web" as const,
  });

  it("should combine excludeOnBehalf with group when filtering the outflow", () => {
    const debts = [mk("a", "paynext", false), mk("b", "paynext", true), mk("c", "other", false)];
    const state = { debts, payments: [] };
    expect(totalDebtOutflow(state, MONTH, { group: "paynext" })).toBe(200000);
    expect(totalDebtOutflow(state, MONTH, { group: "paynext", excludeOnBehalf: true })).toBe(100000);
    expect(totalDebtOutflow(state, MONTH, { excludeOnBehalf: true })).toBe(200000);
  });

  it("should keep payoff and partial payments of an on-behalf debt out of the own outflow only", () => {
    const own = mk("a", "other", false);
    const dad = mk("b", "other", true);
    const payments = [pay(dad.id, "partial", 30000, 1), pay(own.id, "partial", 20000, 2), pay(dad.id, "payoff", 150000, 3)];
    const state = { debts: [own, dad], payments };
    const ownOnly = totalDebtOutflow({ debts: [own], payments }, MONTH);
    expect(totalDebtOutflow(state, MONTH, { excludeOnBehalf: true })).toBe(ownOnly);
    expect(totalDebtOutflow(state, MONTH)).toBe(ownOnly + totalDebtOutflow({ debts: [dad], payments }, MONTH));
    expect(totalDebtOutflow(state, MONTH)).toBeGreaterThan(ownOnly);
  });

  it("should change only ownDebtBurdenSatang, reimbursementSatang and the available measures when the flag flips", () => {
    const base = seed();
    const withFlag = (flag: boolean) => ({ ...base, debts: [{ ...mk("a", "other", flag) }], payments: [] });
    const offSummary = monthSummary(withFlag(false), MONTH);
    const onSummary = monthSummary(withFlag(true), MONTH);
    const { ownDebtBurdenSatang: ownOff, reimbursementSatang: reimbOff, availableSatang: availOff, plannedFreeSatang: freeOff, ...off } = offSummary;
    const { ownDebtBurdenSatang: ownOn, reimbursementSatang: reimbOn, availableSatang: availOn, plannedFreeSatang: freeOn, ...on } = onSummary;
    expect(on).toEqual(off);
    expect(reimbOff).toBe(0);
    expect(reimbOn).toBe(100000);
    expect(availOn - availOff).toBe(100000);
    expect(freeOn - freeOff).toBe(100000);
    expect(ownOff).toBe(100000);
    expect(ownOn).toBe(0);
  });
});
