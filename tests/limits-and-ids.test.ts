import { describe, expect, it, vi } from "vitest";
import { toBangkokWallClock, tryToBangkokWallClock } from "@/features/finance/domain/bangkok-time";
import { createEmptyState, isBlankState } from "@/features/finance/domain/empty-state";
import { INT4_MAX, MAX_REMAINING_INSTALLMENTS, MAX_SATANG } from "@/features/finance/domain/limits";
import { parseBahtInput, parseNonNegativeBahtInput } from "@/features/finance/domain/money";
import { receiveRepayment } from "@/features/finance/domain/receivables";
import { exportJson, parseImport, validateState } from "@/features/finance/domain/serialization";
import { linkCodeRequestError } from "@/features/line/link-code-errors";
import { newId, uuidV4FromBytes } from "@/lib/uuid";
import { createNov2026State } from "./fixtures/nov-2026";

const NOW = new Date("2026-11-24T00:00:00Z");
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function mutated(change: (state: ReturnType<typeof createNov2026State>) => void) {
  const state = createNov2026State(NOW);
  change(state);
  return parseImport(exportJson(state));
}
const errorOf = (r: ReturnType<typeof parseImport>) => (r.ok ? null : r.error);

describe("money ceiling", () => {
  it("should accept the largest exact amount and reject one satang more", () => {
    expect(parseBahtInput("90071992547409.91")).toBe(MAX_SATANG);
    expect(parseBahtInput("90071992547409.92")).toBeNull();
    expect(parseBahtInput("-90071992547409.92")).toBeNull();
  });

  it("should reject absurdly long digit strings instead of returning a rounded number", () => {
    expect(parseBahtInput("9".repeat(40))).toBeNull();
    expect(parseNonNegativeBahtInput("1e20")).toBeNull();
  });

  it("should reject a satang amount above the ceiling in an import and name the limit", () => {
    const r = mutated((s) => { s.settings.netSalarySatang = MAX_SATANG + 2; });
    expect(errorOf(r)).toContain("จำนวนเงินต้องไม่เกิน");
  });

  it("should accept the ceiling itself in an import", () => {
    expect(mutated((s) => { s.settings.openingSavingsSatang = MAX_SATANG; }).ok).toBe(true);
  });
});

describe("installment ceilings", () => {
  it("should reject remaining installments above the schedule limit and total installments above int4", () => {
    const remaining = mutated((s) => { s.debts[0] = { ...s.debts[0], remainingInstallments: MAX_REMAINING_INSTALLMENTS + 1 }; });
    expect(errorOf(remaining)).toContain("จำนวนงวดที่เหลือต้องไม่เกิน");
    const total = mutated((s) => { s.debts[0] = { ...s.debts[0], totalInstallments: INT4_MAX + 1 }; });
    expect(errorOf(total)).toContain("จำนวนงวดทั้งหมดต้องไม่เกิน");
    expect(mutated((s) => { s.debts[0] = { ...s.debts[0], remainingInstallments: 1, totalInstallments: INT4_MAX }; }).ok).toBe(true);
  });

  it("should reject a goal sort order outside the int4 range", () => {
    expect(mutated((s) => { s.goals[0] = { ...s.goals[0], sortOrder: INT4_MAX + 1 }; }).ok).toBe(false);
  });
});

describe("partial unique indexes on debt_payments", () => {
  const payment = (s: ReturnType<typeof createNov2026State>, over: Record<string, unknown>) => ({
    id: ID(1), debtId: s.debts[0].id, month: "2026-11", kind: "installment" as const, amountSatang: 100, discountSatang: 0,
    paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web" as const, ...over,
  });

  it("should reject two active installments for one debt and month, naming the debt and month", () => {
    const r = mutated((s) => { s.payments.push(payment(s, { id: ID(1) }), payment(s, { id: ID(2) })); });
    expect(errorOf(r)).toContain("ซ้ำกัน");
    expect(errorOf(r)).toContain("2026-11");
    expect(errorOf(r)).toContain(createNov2026State(NOW).debts[0].code);
  });

  it("should accept a voided duplicate and the same month on another debt", () => {
    expect(mutated((s) => { s.payments.push(payment(s, { id: ID(1) }), payment(s, { id: ID(2), voidedAt: "2026-11-25T10:00" })); }).ok).toBe(true);
    expect(mutated((s) => { s.payments.push(payment(s, { id: ID(1) }), payment(s, { id: ID(2), debtId: s.debts[1].id })); }).ok).toBe(true);
  });

  it("should reject two active payoffs on one debt but allow partial payments to repeat", () => {
    const twoPayoffs = mutated((s) => {
      s.payments.push(payment(s, { id: ID(1), kind: "payoff" }), payment(s, { id: ID(2), kind: "payoff", month: "2026-12" }));
    });
    expect(errorOf(twoPayoffs)).toContain("ปิดหนี้มากกว่าหนึ่งรายการ");
    expect(mutated((s) => {
      s.payments.push(payment(s, { id: ID(1), kind: "partial" }), payment(s, { id: ID(2), kind: "partial" }));
    }).ok).toBe(true);
  });

  it("should apply the same check to validateState so an upload never reaches the database", () => {
    const s = createNov2026State(NOW);
    s.payments.push(payment(s, { id: ID(1) }), payment(s, { id: ID(2) }));
    expect(validateState(s).ok).toBe(false);
  });
});

describe("imported debt codes", () => {
  it("should trim and upper-case codes so LINE's exact match finds them", () => {
    const r = mutated((s) => { s.debts[0] = { ...s.debts[0], code: "  pn-009 " }; });
    expect(r.ok && r.state.debts[0].code).toBe("PN-009");
  });

  it("should still reject two codes that only differ in case or spaces", () => {
    const r = mutated((s) => { s.debts[1] = { ...s.debts[1], code: ` ${s.debts[0].code.toLowerCase()} ` }; });
    expect(errorOf(r)).toContain("ซ้ำกับหนี้");
  });
});

describe("instants in imports", () => {
  it("should reject values that are not real instants with a Thai message instead of throwing", () => {
    const attempts = ["2026-02-30T10:00", "2026-11-24T25:00", "2026-11-24T10:00+0700", "2026-11-24T10:00+99:00", "not a date", "2026-11-24"];
    for (const paidAt of attempts) {
      const r = mutated((s) => {
        s.payments.push({ id: ID(1), debtId: s.debts[0].id, month: "2026-11", kind: "installment", amountSatang: 100, discountSatang: 0, paidAt, note: "", voidedAt: null, source: "web" });
      });
      expect(r.ok, paidAt).toBe(false);
      expect(errorOf(r), paidAt).toContain("ข้อมูลไม่ถูกต้อง");
    }
  });

  it("should accept an offset written with a colon and convert it to Bangkok wall-clock", () => {
    const r = mutated((s) => {
      s.payments.push({ id: ID(1), debtId: s.debts[0].id, month: "2026-11", kind: "installment", amountSatang: 100, discountSatang: 0, paidAt: "2026-11-24T03:30:00+00:00", note: "", voidedAt: null, source: "web" });
    });
    expect(r.ok && r.state.payments.at(-1)?.paidAt).toBe("2026-11-24T10:30");
  });

  it("should require createdAt to carry an offset instead of guessing the device time zone", () => {
    expect(errorOf(mutated((s) => { s.receivables.push({ id: ID(5), person: "a", description: "", principalSatang: 1, lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00" }); }))).toContain("เขตเวลา");
    expect(mutated((s) => { s.receivables.push({ id: ID(5), person: "a", description: "", principalSatang: 1, lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00+07:00" }); }).ok).toBe(true);
  });

  it("should return null from the safe converter and throw only from the strict one", () => {
    expect(tryToBangkokWallClock("2026-11-24T10:00+0700")).toBeNull();
    expect(tryToBangkokWallClock("2026-13-45T10:00:00Z")).toBeNull();
    expect(tryToBangkokWallClock("2026-11-24T03:30:00Z")).toBe("2026-11-24T10:30");
    expect(() => toBangkokWallClock("2026-13-45T10:00:00Z")).toThrow();
  });
});

const MONTH = "2026-11";

describe("blank state", () => {
  it("should treat a settings row with no goals, only the default goals, or any subset of them as blank", () => {
    const row = createEmptyState(NOW);
    expect(isBlankState({ ...row, goals: [] }, MONTH)).toBe(true);
    expect(isBlankState(row, MONTH)).toBe(true);
    expect(isBlankState({ ...row, goals: row.goals.slice(0, 2) }, MONTH)).toBe(true);
  });

  it("should not treat the account as blank once a custom goal or a changed target exists", () => {
    const row = createEmptyState(NOW);
    expect(isBlankState({ ...row, goals: [...row.goals, { id: ID(9), name: "รถ", kind: "custom", targetSatang: 1, sortOrder: 9 }] }, MONTH)).toBe(false);
    expect(isBlankState({ ...row, goals: row.goals.map((g, i) => (i === 0 ? { ...g, targetSatang: 5 } : g)) }, MONTH)).toBe(false);
    expect(isBlankState({ ...row, goals: [], settings: { ...row.settings, netSalarySatang: 1 } }, MONTH)).toBe(false);
  });
});

describe("receiveRepayment date checks", () => {
  const base = createEmptyState(NOW);
  const state = {
    ...base,
    receivables: [{ id: ID(1), person: "เปา", description: "", principalSatang: 10000, lentOn: "2026-11-01", dueDate: null, createdAt: "2026-11-01T00:00:00.000Z" }],
  };

  it("should reject a date in the future, a malformed date and a date that does not exist", () => {
    const run = (on: string) => receiveRepayment(state, ID(1), 100, on, "web", "2026-11-24");
    expect(run("2026-11-25")).toEqual({ ok: false, error: "วันที่ได้รับต้องไม่เป็นวันในอนาคต" });
    expect(run("24/11/2026")).toEqual({ ok: false, error: "วันที่ได้รับไม่ถูกต้อง" });
    expect(run("2026-02-31")).toEqual({ ok: false, error: "วันที่ได้รับไม่ถูกต้อง" });
  });

  it("should accept today and earlier dates", () => {
    expect(receiveRepayment(state, ID(1), 100, "2026-11-24", "line", "2026-11-24").ok).toBe(true);
    expect(receiveRepayment(state, ID(1), 100, "2026-10-31", "web", "2026-11-24").ok).toBe(true);
  });
});

describe("id generation", () => {
  it("should format 16 bytes as a version 4 uuid with the variant bits set", () => {
    const id = uuidV4FromBytes(new Uint8Array(16).fill(255));
    expect(id).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    expect(uuidV4FromBytes(new Uint8Array(16))).toBe("00000000-0000-4000-8000-000000000000");
  });

  it("should fall back to getRandomValues when randomUUID is missing (insecure context)", () => {
    const getRandomValues = vi.fn(<T extends ArrayBufferView>(array: T) => {
      new Uint8Array(array.buffer).forEach((_, i, view) => { view[i] = i * 7; });
      return array;
    });
    const id = newId({ getRandomValues } as unknown as Crypto);
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("should prefer randomUUID when it exists and produce distinct ids", () => {
    expect(newId({ randomUUID: () => "fixed", getRandomValues: vi.fn() } as unknown as Crypto)).toBe("fixed");
    expect(newId()).not.toBe(newId());
  });
});

describe("link code request errors", () => {
  it("should say the session expired on 401 and fall back to a generic message otherwise", () => {
    expect(linkCodeRequestError(401)).toContain("หมดเวลาเข้าสู่ระบบ");
    expect(linkCodeRequestError(500)).toBe("สร้างรหัสไม่สำเร็จ");
  });
});
