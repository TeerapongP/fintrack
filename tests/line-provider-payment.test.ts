import { describe, expect, it } from "vitest";
import { formatTHB, sumSatang } from "@/features/finance/domain/money";
import { createNov2026State } from "./fixtures/nov-2026";
import { activePayments, debtBalance } from "@/features/finance/domain/schedule";
import type { AppState } from "@/features/finance/domain/types";
import { applyLineCommand, parseLineMessage } from "@/features/line/commands";

const NOW = "2026-11-24T10:00";
const seed = () => createNov2026State(new Date("2026-11-24T00:00:00Z"));
const run = (state: AppState, text: string) => applyLineCommand(state, parseLineMessage(text), NOW);
const paidCodes = (state: AppState) =>
  activePayments(state.payments).map((p) => state.debts.find((d) => d.id === p.debtId)!.code).sort();
const paynextBalance = (state: AppState) =>
  sumSatang(state.debts.filter((d) => d.group === "paynext").map((d) => debtBalance(d, state.payments)));

describe("line provider payment", () => {
  it("should parse a provider total when amount has commas and a baht suffix", () => {
    expect(parseLineMessage("จ่ายหนี้ PayNext 4,543.62 บาท")).toEqual({
      kind: "pay_provider_total",
      provider: "PayNext",
      amountSatang: 454362,
      repaymentFallback: { person: "PayNext", amountSatang: 454362 },
    });
  });

  it("should keep parsing a single code as pay_installment", () => {
    expect(parseLineMessage("จ่าย PN-001")).toEqual({ kind: "pay_installment", code: "PN-001" });
  });

  it("should parse several codes", () => {
    expect(parseLineMessage("จ่าย pn-001 PN-002 PN-003")).toEqual({ kind: "pay_installments", codes: ["PN-001", "PN-002", "PN-003"] });
  });

  it("should pay exactly PN-001 to PN-006 when the total matches one subset", () => {
    const before = seed();
    const balanceBefore = paynextBalance(before);
    const r = run(before, "จ่าย paynext 4543.62");
    expect(r.ok).toBe(true);
    expect(paidCodes(r.state)).toEqual(["PN-001", "PN-002", "PN-003", "PN-004", "PN-005", "PN-006"]);
    expect(r.createdIds).toHaveLength(6);
    expect(r.createdId).toBe(r.createdIds![0]);
    expect(r.createdTable).toBe("debt_payments");
    expect(balanceBefore - paynextBalance(r.state)).toBe(454362);
    expect(formatTHB(paynextBalance(r.state))).toBe("฿18,913.06");
    expect(r.reply).toContain("PN-001");
    expect(r.reply).toContain("฿4,543.62");
    expect(r.reply).toContain("฿18,913.06");
  });

  it("should change nothing when the total is ambiguous between identical amounts", () => {
    const before = seed();
    const r = run(before, "จ่าย paynext 1063");
    expect(r.ok).toBe(false);
    expect(r.state).toBe(before);
    expect(r.reply).toContain("จับคู่ได้หลายชุด จึงไม่รู้ว่าหมายถึงรายการไหน");
    expect(r.reply).toContain("ไม่ได้บันทึกอะไร");
    const listed = r.reply.split("งวดที่ค้างเดือน")[1];
    for (const code of ["PN-001", "PN-002", "PN-007"]) expect(listed).toContain(code);
  });

  it("should give a clear error when a debt code is combined with an amount", () => {
    const before = seed();
    const r = run(before, "จ่าย PN-001 1063");
    expect(r.ok).toBe(false);
    expect(r.state).toBe(before);
    expect(r.reply).toContain("ระบุยอดเงินร่วมด้วยไม่ได้");
    expect(r.reply).not.toContain("ไม่พบลูกหนี้");
  });

  it("should treat 'จ่าย <ชื่อ> <ยอด>' as a receivable repayment when the name is not a provider", () => {
    const before = { ...seed(), receivables: [{ id: "r1", person: "เปา", description: "ยืม", principalSatang: 50000, lentOn: "2026-11-01", dueDate: null, createdAt: "x" }] };
    const r = run(before, "จ่าย เปา 150");
    expect(r.ok).toBe(true);
    expect(r.createdTable).toBe("receivable_repayments");
    expect(r.state.receivableRepayments[0].amountSatang).toBe(15000);
    expect(r.reply).toContain("24/11/2026");
  });

  it("should still pay the provider when the name is a provider even if a receivable has that name", () => {
    const before = { ...seed(), receivables: [{ id: "r1", person: "paynext", description: "x", principalSatang: 50000, lentOn: "2026-11-01", dueDate: null, createdAt: "x" }] };
    const r = run(before, "จ่าย paynext 4543.62");
    expect(r.createdTable).toBe("debt_payments");
  });

  it("should change nothing when no subset matches the total", () => {
    const before = seed();
    const r = run(before, "จ่าย paynext 1");
    expect(r.ok).toBe(false);
    expect(r.state).toBe(before);
    expect(r.reply).toContain("PN-001");
  });

  it("should pay both debts when several codes are given", () => {
    const r = run(seed(), "จ่าย PN-001 PN-002");
    expect(r.ok).toBe(true);
    expect(paidCodes(r.state)).toEqual(["PN-001", "PN-002"]);
    expect(r.createdIds).toHaveLength(2);
  });

  it("should change nothing when one of several codes is unknown", () => {
    const before = seed();
    const r = run(before, "จ่าย PN-001 XX-999");
    expect(r.ok).toBe(false);
    expect(r.state).toBe(before);
  });

  it("should change nothing when one of several codes is already paid", () => {
    const paid = run(seed(), "จ่าย PN-002").state;
    const r = run(paid, "จ่าย PN-001 PN-002");
    expect(r.ok).toBe(false);
    expect(r.state).toBe(paid);
    expect(paidCodes(r.state)).toEqual(["PN-002"]);
  });

  it("should not double pay when the same total is sent twice", () => {
    const first = run(seed(), "จ่าย paynext 4543.62");
    const second = run(first.state, "จ่าย paynext 4543.62");
    expect(second.ok).toBe(false);
    expect(second.state).toBe(first.state);
    expect(activePayments(second.state.payments)).toHaveLength(6);
  });

  it("should reply that nothing is due when the provider has no unpaid slots this month", () => {
    const paid = run(seed(), "จ่าย SPL-PS1 SPL-PS2").state;
    const after = run(run(paid, "จ่าย SPL-CPU SPL-MB").state, "จ่าย spaylater 250");
    expect(after.ok).toBe(false);
    expect(after.reply).toContain("ไม่มีงวดที่ค้างชำระ");
  });

  it("should reply that the provider is unknown when no debt matches", () => {
    const r = run(seed(), "จ่าย nobody 100");
    expect(r.ok).toBe(false);
    expect(r.reply).toContain("ไม่พบผู้ให้บริการ");
  });
});

describe("line provider payment with blank-provider debts", () => {
  const withBlank = () => {
    const state = seed();
    const base = state.debts.find((d) => d.code === "PN-001")!;
    const mk = (n: number, code: string, provider: string, group: typeof base.group): (typeof base) => ({
      ...base, id: `00000000-0000-4000-8000-0000000009${n}0`, code, name: code, provider, group, monthlyPaymentSatang: 12345 * n,
    });
    const hidden = [mk(1, "PN-901", "-", "other"), mk(2, "PN-902", "", "other")];
    const other = mk(3, "XYZ-1", "-", "other");
    return { state: { ...state, debts: [...state.debts.filter((d) => d.group !== "paynext"), ...hidden, other] }, hidden, other };
  };

  it("should pay blank-provider PN- debts together with explicit PayNext ones when the total matches", () => {
    const { state, hidden } = withBlank();
    const explicit = { ...hidden[0], id: "00000000-0000-4000-8000-000000000990", code: "PN-903", provider: "PayNext", group: "paynext" as const, monthlyPaymentSatang: 777700 };
    const s = { ...state, debts: [...state.debts, explicit] };
    const total = hidden.reduce((a, d) => a + d.monthlyPaymentSatang, 0) + explicit.monthlyPaymentSatang;
    const r = run(s, `จ่าย PayNext ${(total / 100).toFixed(2)}`);
    expect(r.ok).toBe(true);
    expect(paidCodes(r.state)).toEqual(["PN-901", "PN-902", "PN-903"]);
    expect(r.reply).toContain("จ่าย PayNext 3 รายการ");
    expect(r.reply).not.toContain("จ่าย - ");
  });

  it("should leave an unrelated blank-provider debt untouched when paying PayNext", () => {
    const { state, hidden } = withBlank();
    const r = run(state, `จ่าย PayNext ${(hidden[0].monthlyPaymentSatang / 100).toFixed(2)}`);
    expect(r.ok).toBe(true);
    expect(paidCodes(r.state)).toEqual(["PN-901"]);
    expect(activePayments(r.state.payments).some((p) => p.debtId === state.debts.find((d) => d.code === "XYZ-1")!.id)).toBe(false);
  });
});
