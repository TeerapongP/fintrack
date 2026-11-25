import { describe, expect, it } from "vitest";
import { toSatang } from "@/features/finance/domain/money";
import { outstanding } from "@/features/finance/domain/receivables";
import { createNov2026State } from "./fixtures/nov-2026";
import { applyLineCommand, parseLineMessage } from "@/features/line/commands";

const state = () => ({
  ...createNov2026State(new Date("2026-11-24T00:00:00Z")),
  receivables: [{ id: "r1", person: "เปา", description: "ยืมเงิน", principalSatang: toSatang("500"), lentOn: "2026-11-01", dueDate: null, createdAt: "x" }],
});
const NOW = "2026-11-24T10:00";

describe("line commands", () => {
  it("should parse 'เปา จ่ายหนี้ 150'", () => {
    expect(parseLineMessage("เปา จ่ายหนี้ 150")).toEqual({ kind: "receivable_repayment", person: "เปา", amountSatang: 15000 });
  });
  it("should reduce outstanding on the web state", () => {
    const r = applyLineCommand(state(), parseLineMessage("เปา จ่ายหนี้ 150"), NOW);
    expect(r.ok).toBe(true);
    expect(outstanding(r.state.receivables[0], r.state.receivableRepayments)).toBe(toSatang("350"));
    expect(r.state.receivableRepayments[0].source).toBe("line");
  });
  it("should reject overpayment and unknown person", () => {
    expect(applyLineCommand(state(), parseLineMessage("เปา จ่ายหนี้ 999"), NOW).ok).toBe(false);
    expect(applyLineCommand(state(), parseLineMessage("ไม่มีคนนี้ จ่าย 10"), NOW).ok).toBe(false);
  });
  it("should mark installment via code and refuse a second time", () => {
    const a = applyLineCommand(state(), parseLineMessage("จ่าย PN-001"), NOW);
    expect(a.ok).toBe(true);
    expect(applyLineCommand(a.state, parseLineMessage("จ่าย PN-001"), NOW).ok).toBe(false);
  });
});
