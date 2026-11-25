import { describe, expect, it } from "vitest";
import { toSatang } from "@/features/finance/domain/money";
import { outstanding, receiveRepayment, removeReceivable, totalOutstanding } from "@/features/finance/domain/receivables";
import { createNov2026State } from "./fixtures/nov-2026";
import { monthSummary } from "@/features/finance/domain/cashflow";

const withOne = () => {
  const s = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  return {
    ...s,
    receivables: [{
      id: "r1", person: "สมชาย", description: "ยืมเงิน", principalSatang: toSatang("1000"),
      lentOn: "2026-11-01", dueDate: null, createdAt: "x",
    }],
  };
};

describe("receivables", () => {
  it("should not affect cash flow or debt totals", () => {
    const s = withOne();
    expect(monthSummary(s, "2026-11").availableSatang).toBe(toSatang("6304.97"));
    expect(totalOutstanding(s)).toBe(toSatang("1000"));
  });
  it("should block removal until repaid, then allow it", () => {
    const s = withOne();
    expect(removeReceivable(s, "r1").ok).toBe(false);
    const r = receiveRepayment(s, "r1", toSatang("1000"), "2026-11-20");
    if (!r.ok) throw new Error("fail");
    expect(outstanding(r.state.receivables[0], r.state.receivableRepayments)).toBe(0);
    const removed = removeReceivable(r.state, "r1");
    expect(removed.ok && removed.state.receivables.length).toBe(0);
  });
  it("should reject repayment above outstanding", () => {
    expect(receiveRepayment(withOne(), "r1", toSatang("1001"), "2026-11-20").ok).toBe(false);
  });
});
