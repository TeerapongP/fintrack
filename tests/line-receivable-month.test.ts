import { describe, expect, it } from "vitest";
import { toSatang } from "@/features/finance/domain/money";
import { createNov2026State } from "./fixtures/nov-2026";
import { outstanding } from "@/features/finance/domain/receivables";
import { applyLineCommand, parseLineMessage } from "@/features/line/commands";

const NOW = "2026-11-24T10:00";

const lent = (id: string, person: string, description: string, baht: string) => ({
  id,
  person,
  description,
  principalSatang: toSatang(baht),
  lentOn: "2025-01-01",
  dueDate: null,
  createdAt: "x",
});

const state = (receivables = [lent("r1", "เปา", "ยืมเงิน", "5000")]) => ({
  ...createNov2026State(new Date("2026-11-24T00:00:00Z")),
  receivables,
});

const parsed = (text: string) => {
  const cmd = parseLineMessage(text);
  if (cmd.kind !== "receivable_repayment") throw new Error(`not a repayment: ${text}`);
  return cmd;
};

describe("receivable repayment with month", () => {
  it.each([
    ["เปา 1000", undefined],
    ["เปา 1000 เดือนนี้", { kind: "offset", back: 0 }],
    ["เปา เดือนนี้ 1000 บาท", { kind: "offset", back: 0 }],
    ["เปา จ่าย 1,000 พฤศจิกายน", { kind: "bare", monthNumber: 11 }],
    ["เปา คืน 1000 พ.ย.", { kind: "bare", monthNumber: 11 }],
    ["เปา 1000 เดือนก่อน", { kind: "offset", back: 1 }],
    ["เปา 1000 เดือนที่แล้ว", { kind: "offset", back: 1 }],
    ["เปา 1000 2026-10", { kind: "ym", month: "2026-10" }],
    ["เปา 1000 เดือน 10", { kind: "bare", monthNumber: 10 }],
    ["เปา ฿1000 ก.พ.", { kind: "bare", monthNumber: 2 }],
  ])("should parse %s to person, amount and month", (text, month) => {
    const cmd = parsed(text);
    expect(cmd.person).toBe("เปา");
    expect(cmd.amountSatang).toBe(100000);
    expect(cmd.month).toEqual(month);
  });

  it("should not hijack provider and code commands when the first token is not a debtor", () => {
    expect(parseLineMessage("จ่าย PN-001").kind).toBe("pay_installment");
    expect(parseLineMessage("จ่าย paynext 4543.62").kind).toBe("pay_provider_total");
    const noMatch = applyLineCommand(state(), parseLineMessage("สวัสดี 100"), NOW);
    expect(noMatch.ok).toBe(false);
    expect(noMatch.reply).toContain("ไม่เข้าใจคำสั่ง");
  });

  it("should record the repayment today when no month is given", () => {
    const r = applyLineCommand(state(), parseLineMessage("เปา 1000"), NOW);
    expect(r.ok).toBe(true);
    expect(r.state.receivableRepayments[0].receivedOn).toBe("2026-11-24");
  });

  it("should record inside the previous month on the same day when the month is past", () => {
    const r = applyLineCommand(state(), parseLineMessage("เปา 1000 เดือนก่อน"), NOW);
    expect(r.state.receivableRepayments[0].receivedOn).toBe("2026-10-24");
    expect(r.reply).toContain("ตุลาคม 2026");
  });

  it("should clamp the day into a shorter month", () => {
    const r = applyLineCommand(state(), parseLineMessage("เปา 1000 2026-02"), "2026-03-31T10:00");
    expect(r.state.receivableRepayments[0].receivedOn).toBe("2026-02-28");
  });

  it("should treat a bare future month name as last year and say so", () => {
    const r = applyLineCommand(state(), parseLineMessage("เปา 1000 ธันวาคม"), NOW);
    expect(r.state.receivableRepayments[0].receivedOn).toBe("2025-12-24");
    expect(r.reply).toContain("ธันวาคม 2025");
    expect(r.reply).toContain("ตีความ");
  });

  it("should not add the interpretation note when a bare month name is the current month", () => {
    const r = applyLineCommand(state(), parseLineMessage("เปา จ่าย 1000 พ.ย."), NOW);
    expect(r.ok).toBe(true);
    expect(r.reply).toContain("พฤศจิกายน 2026");
    expect(r.reply).not.toContain("ตีความ");
    expect(r.state.receivableRepayments[0].receivedOn).toBe("2026-11-24");
  });

  it("should show the repayment date as dd/MM/yyyy in the reply", () => {
    const r = applyLineCommand(state(), parseLineMessage("เปา 1000 เดือนก่อน"), NOW);
    expect(r.reply).toContain("24/10/2026");
  });

  it("should reject an explicit future year-month", () => {
    const r = applyLineCommand(state(), parseLineMessage("เปา 1000 2026-12"), NOW);
    expect(r.ok).toBe(false);
  });

  it("should list open receivables when the name matches nobody", () => {
    const r = applyLineCommand(state(), parseLineMessage("ซาร่า จ่าย 100"), NOW);
    expect(r.ok).toBe(false);
    expect(r.reply).toContain('ไม่พบลูกหนี้ชื่อ "ซาร่า"');
    expect(r.reply).toContain("เปา");
    expect(r.reply).toContain("5,000.00");
  });

  it("should ask which one when one person has several open receivables", () => {
    const s = state([lent("r1", "เปา", "ยืมเงิน", "500"), lent("r2", "เปา", "ค่าข้าว", "300")]);
    const r = applyLineCommand(s, parseLineMessage("เปา 100"), NOW);
    expect(r.ok).toBe(false);
    expect(r.reply).toContain("ยืมเงิน");
    expect(r.reply).toContain("ค่าข้าว");
    expect(r.state.receivableRepayments).toHaveLength(0);
  });

  it("should accept a unique prefix and refuse an ambiguous one", () => {
    const s = state([lent("r1", "Paopao", "a", "500"), lent("r2", "Paul", "b", "500")]);
    expect(applyLineCommand(s, parseLineMessage("paop 100"), NOW).ok).toBe(true);
    expect(applyLineCommand(s, parseLineMessage("pa 100"), NOW).ok).toBe(false);
  });

  it("should not fuzzy match a misspelled name", () => {
    const r = applyLineCommand(state(), parseLineMessage("เปาา จ่าย 100"), NOW);
    expect(r.ok).toBe(false);
    expect(r.reply).toContain("ไม่พบลูกหนี้");
  });

  it("should reject an amount above outstanding without changing state", () => {
    const s = state([lent("r1", "เปา", "ยืมเงิน", "500")]);
    const r = applyLineCommand(s, parseLineMessage("เปา 1000"), NOW);
    expect(r.ok).toBe(false);
    expect(r.state).toBe(s);
    expect(outstanding(s.receivables[0], s.receivableRepayments)).toBe(toSatang("500"));
  });
});
