import { describe, expect, it } from "vitest";
import { buildCalendarEvents } from "@/features/finance/domain/calendar-events";
import { MAX_SATANG } from "@/features/finance/domain/limits";
import { toSatang } from "@/features/finance/domain/money";
import {
  lumpNumber,
  lumpsNamed,
  outstanding,
  receiveRepayment,
  updateReceivable,
  type ReceivablePatch,
} from "@/features/finance/domain/receivables";
import { exportJson, parseImport } from "@/features/finance/domain/serialization";
import type { AppState, Receivable } from "@/features/finance/domain/types";
import { applyLineCommand, parseLineMessage } from "@/features/line/commands";
import { createNov2026State } from "./fixtures/nov-2026";

/**
 * Black-box scenario: เปา has three lumps (#1 no due date, #2 fully repaid, #3 due 31/12/2026) and ต้น has one.
 * Written from the feature spec, not from the implementation.
 */
const TODAY = "2026-11-30";
const NOW = "2026-11-30T10:00";
const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const P3 = "10000000-0000-4000-8000-000000000003";
const OTHER = "10000000-0000-4000-8000-000000000009";

const lump = (id: string, person: string, principal: string, over: Partial<Receivable>): Receivable => ({
  id, person, description: "", principalSatang: toSatang(principal), lentOn: "2026-09-01", dueDate: null, createdAt: "2026-09-01T00:00:00.000Z", ...over,
});

function scenario(): AppState {
  const base = createNov2026State(new Date("2026-11-24T00:00:00.000Z"));
  let state: AppState = {
    ...base,
    receivables: [
      lump(P1, "เปา", "6500", { description: "ค่าข้าว", lentOn: "2026-09-01", createdAt: "2026-09-01T00:00:00.000Z" }),
      lump(P2, "เปา", "34600", { description: "ค่าเทอม", lentOn: "2026-09-10", createdAt: "2026-09-10T00:00:00.000Z", dueDate: "2026-11-30" }),
      lump(P3, "เปา", "3416.50", { description: "ค่าเดินทาง", lentOn: "2026-10-05", createdAt: "2026-10-05T00:00:00.000Z", dueDate: "2026-12-31" }),
      lump(OTHER, "ต้น", "1000", { description: "ยืมเงิน", lentOn: "2026-10-20", createdAt: "2026-10-20T00:00:00.000Z" }),
    ],
    receivableRepayments: [],
  };
  const paid = receiveRepayment(state, P2, toSatang("34600"), "2026-11-20", "web", TODAY);
  if (!paid.ok) throw new Error(paid.error);
  state = paid.state;
  const partial = receiveRepayment(state, P3, toSatang("416.50"), "2026-11-25", "web", TODAY);
  if (!partial.ok) throw new Error(partial.error);
  return partial.state;
}

const edit = (id: string, patch: ReceivablePatch, state: AppState = scenario()) => updateReceivable(state, id, patch, TODAY);
function mustEdit(id: string, patch: ReceivablePatch, state: AppState = scenario()) {
  const res = edit(id, patch, state);
  if (!res.ok) throw new Error(`${res.field}: ${res.error}`);
  return res;
}
const find = (state: AppState, id: string) => state.receivables.find((r) => r.id === id)!;
const numbering = (state: AppState) => lumpsNamed(state, "เปา").map((l) => [l.n, l.receivable.id]);

describe("due date on a receivable without one", () => {
  it("should show the card data and a December calendar event when a due date is set on #1", () => {
    const { state, receivable } = mustEdit(P1, { dueDate: "2026-12-31" });
    expect(receivable.dueDate).toBe("2026-12-31");
    expect(find(state, P1).dueDate).toBe("2026-12-31");
    const december = buildCalendarEvents(state, "2026-12");
    const event = december.events.find((e) => e.id === `rcv-${P1}`);
    expect(event).toMatchObject({ day: 31, direction: "in", amountSatang: toSatang("6500") });
    expect(december.unknown.find((u) => u.id === `rcv-${P1}`)).toBeUndefined();
  });

  it("should keep the event out of November when the due date is in December", () => {
    const { state } = mustEdit(P1, { dueDate: "2026-12-31" });
    const november = buildCalendarEvents(state, "2026-11");
    expect(november.events.find((e) => e.id === `rcv-${P1}`)).toBeUndefined();
    expect(november.unknown.find((u) => u.id === `rcv-${P1}`)).toBeUndefined();
  });

  it("should list #1 as having an unknown due day before the edit", () => {
    const before = buildCalendarEvents(scenario(), "2026-12");
    expect(before.unknown.map((u) => u.id)).toContain(`rcv-${P1}`);
    expect(before.events.map((e) => e.id)).not.toContain(`rcv-${P1}`);
  });

  it("should move #1 back to the unknown list when the due date is cleared", () => {
    const withDue = mustEdit(P1, { dueDate: "2026-12-31" }).state;
    const cleared = mustEdit(P1, { dueDate: null }, withDue);
    expect(cleared.receivable.dueDate).toBeNull();
    const december = buildCalendarEvents(cleared.state, "2026-12");
    expect(december.events.map((e) => e.id)).not.toContain(`rcv-${P1}`);
    expect(december.unknown.map((u) => u.id)).toContain(`rcv-${P1}`);
  });

  it("should leave the due date alone when the patch does not mention it", () => {
    expect(mustEdit(P3, { description: "ค่ารถ" }).receivable.dueDate).toBe("2026-12-31");
  });

  it("should not put the fully repaid #2 on the calendar even when its due date is edited", () => {
    const { state } = mustEdit(P2, { dueDate: "2026-12-15" });
    const december = buildCalendarEvents(state, "2026-12");
    expect(december.events.map((e) => e.id)).not.toContain(`rcv-${P2}`);
    expect(december.unknown.map((u) => u.id)).not.toContain(`rcv-${P2}`);
  });

  it("should show the outstanding amount, not the principal, on the event of a partly repaid lump", () => {
    const event = buildCalendarEvents(scenario(), "2026-12").events.find((e) => e.id === `rcv-${P3}`);
    expect(event?.amountSatang).toBe(toSatang("3000"));
  });
});

describe("description and lent date", () => {
  it("should change the description and trim it when it is edited", () => {
    expect(mustEdit(P1, { description: "  ค่าข้าวเที่ยง  " }).receivable.description).toBe("ค่าข้าวเที่ยง");
  });

  it("should change the lent date to an earlier day when it is valid", () => {
    expect(mustEdit(P1, { lentOn: "2026-08-15" }).receivable.lentOn).toBe("2026-08-15");
  });

  it("should accept today as the lent date when it is changed", () => {
    expect(mustEdit(P1, { lentOn: TODAY }).receivable.lentOn).toBe(TODAY);
  });

  it("should reject a lent date after today when it is changed", () => {
    const res = edit(P1, { lentOn: "2026-12-01" });
    expect(res).toMatchObject({ ok: false, field: "lentOn" });
  });

  it("should reject moving the lent date past an existing due date", () => {
    const res = edit(P3, { lentOn: "2027-01-01" });
    expect(res.ok).toBe(false);
  });

  it("should reject a lent date that is not a real day when it is edited", () => {
    expect(edit(P1, { lentOn: "2026-02-30" })).toMatchObject({ ok: false, field: "lentOn" });
  });
});

describe("principal", () => {
  it("should raise the principal when the new amount is larger", () => {
    const { receivable, state } = mustEdit(P3, { principalSatang: toSatang("5000") });
    expect(receivable.principalSatang).toBe(toSatang("5000"));
    expect(outstanding(find(state, P3), state.receivableRepayments)).toBe(toSatang("4583.50"));
  });

  it("should lower the principal when it stays above what was repaid", () => {
    const { state } = mustEdit(P3, { principalSatang: toSatang("1000") });
    expect(outstanding(find(state, P3), state.receivableRepayments)).toBe(toSatang("583.50"));
  });

  it("should accept a principal exactly equal to the repaid amount and leave nothing outstanding", () => {
    const { state } = mustEdit(P3, { principalSatang: toSatang("416.50") });
    expect(outstanding(find(state, P3), state.receivableRepayments)).toBe(0);
  });

  it("should reject a principal one satang below the repaid amount with the repaid amount in the message", () => {
    const res = edit(P3, { principalSatang: toSatang("416.50") - 1 });
    expect(res).toMatchObject({ ok: false, field: "principal" });
    if (!res.ok) expect(res.error).toBe("ยอดที่ให้ยืมต้องไม่ต่ำกว่ายอดที่ได้รับคืนแล้ว ฿416.50");
  });

  it("should reject lowering #2 below its full repayment", () => {
    const res = edit(P2, { principalSatang: toSatang("34599.99") });
    expect(res).toMatchObject({ ok: false, field: "principal" });
    if (!res.ok) expect(res.error).toContain("฿34,600.00");
  });

  it("should ignore a voided repayment when comparing against the new principal", () => {
    const base = scenario();
    const voided = { ...base, receivableRepayments: base.receivableRepayments.map((r) => (r.receivableId === P3 ? { ...r, voidedAt: "2026-11-26T00:00:00.000Z" } : r)) };
    expect(edit(P3, { principalSatang: toSatang("1") }, voided).ok).toBe(true);
  });

  it.each([
    ["zero", 0],
    ["negative", -100],
    ["fractional satang", 1050.5],
    ["NaN", Number.NaN],
  ])("should reject the principal when it is %s", (_label, value) => {
    expect(edit(P1, { principalSatang: value })).toMatchObject({ ok: false, field: "principal" });
  });

  it("should accept the principal at MAX_SATANG when nothing blocks it", () => {
    expect(mustEdit(P1, { principalSatang: MAX_SATANG }).receivable.principalSatang).toBe(MAX_SATANG);
  });

  it("should reject the principal one above MAX_SATANG", () => {
    expect(edit(P1, { principalSatang: MAX_SATANG + 1 })).toMatchObject({ ok: false, field: "principal" });
  });

  it("should accept one satang as the smallest principal for an unpaid lump", () => {
    expect(mustEdit(P1, { principalSatang: 1 }).receivable.principalSatang).toBe(1);
  });
});

describe("due date against lent date", () => {
  it("should reject a due date before the lent date on the dueDate field", () => {
    expect(edit(P1, { dueDate: "2026-08-31" })).toMatchObject({ ok: false, field: "dueDate" });
  });

  it("should accept a due date equal to the lent date", () => {
    expect(mustEdit(P1, { dueDate: "2026-09-01" }).receivable.dueDate).toBe("2026-09-01");
  });

  it("should accept a due date one day after the lent date", () => {
    expect(mustEdit(P1, { dueDate: "2026-09-02" }).receivable.dueDate).toBe("2026-09-02");
  });

  it("should validate a new due date against a new lent date in the same patch", () => {
    expect(edit(P1, { lentOn: "2026-11-01", dueDate: "2026-10-15" })).toMatchObject({ ok: false, field: "dueDate" });
    expect(mustEdit(P1, { lentOn: "2026-11-01", dueDate: "2026-11-01" }).receivable.dueDate).toBe("2026-11-01");
  });

  it("should allow a due date far in the future", () => {
    expect(mustEdit(P1, { dueDate: "2030-01-01" }).receivable.dueDate).toBe("2030-01-01");
  });
});

describe("invalid input", () => {
  it.each([
    ["2026-02-30", "dueDate"],
    ["", "dueDate"],
    ["garbage", "dueDate"],
    ["31/12/2026", "dueDate"],
    ["2026-13-01", "dueDate"],
  ] as const)("should reject the due date %j and name the dueDate field", (value, field) => {
    expect(edit(P1, { dueDate: value })).toMatchObject({ ok: false, field });
  });

  it.each(["", "garbage", "2026-02-30", "2026-1-1"])("should reject the lent date %j and name the lentOn field", (value) => {
    expect(edit(P1, { lentOn: value })).toMatchObject({ ok: false, field: "lentOn" });
  });

  it("should return the general field and leave the state alone when the id is unknown", () => {
    const state = scenario();
    const res = updateReceivable(state, "99999999-0000-4000-8000-000000000000", { description: "x" }, TODAY);
    expect(res).toMatchObject({ ok: false, field: "general" });
  });

  it("should not mutate the input state when an edit is rejected or accepted", () => {
    const state = scenario();
    const snapshot = JSON.stringify(state);
    edit(P1, { principalSatang: -1 }, state);
    mustEdit(P1, { dueDate: "2026-12-31", description: "x" }, state);
    expect(JSON.stringify(state)).toBe(snapshot);
  });

  it("should change nothing when the patch is empty", () => {
    const state = scenario();
    expect(mustEdit(P1, {}, state).state).toEqual(state);
  });
});

describe("isolation and numbering", () => {
  it("should keep #1/#2/#3 numbering of เปา when #1 is edited in every editable field", () => {
    const before = numbering(scenario());
    const { state } = mustEdit(P1, { description: "ใหม่", principalSatang: toSatang("9000"), lentOn: "2026-08-01", dueDate: "2026-12-31" });
    expect(numbering(state)).toEqual(before);
    expect(before).toEqual([[1, P1], [2, P2], [3, P3]]);
    expect(lumpNumber(state, find(state, P1))).toBe(1);
    expect(lumpNumber(state, find(state, P3))).toBe(3);
  });

  it("should keep the numbering when the lent date of #1 moves after the lent date of #3", () => {
    const { state } = mustEdit(P1, { lentOn: TODAY });
    expect(numbering(state)).toEqual([[1, P1], [2, P2], [3, P3]]);
  });

  it("should not touch other receivables, repayments, person, id or createdAt when #1 is edited", () => {
    const before = scenario();
    const { state, receivable } = mustEdit(P1, { description: "ใหม่", principalSatang: toSatang("9000"), dueDate: "2026-12-31" }, before);
    for (const id of [P2, P3, OTHER]) expect(find(state, id)).toEqual(find(before, id));
    expect(state.receivableRepayments).toEqual(before.receivableRepayments);
    expect(receivable).toMatchObject({ id: P1, person: "เปา", createdAt: find(before, P1).createdAt });
    expect(state.receivables.map((r) => r.id)).toEqual(before.receivables.map((r) => r.id));
    expect({ ...state, receivables: [], }).toEqual({ ...before, receivables: [] });
  });
});

describe("LINE commands after an edit", () => {
  const edited = () => mustEdit(P1, { description: "ใหม่", principalSatang: toSatang("9000"), dueDate: "2026-12-31" }).state;
  const say = (state: AppState, text: string) => applyLineCommand(state, parseLineMessage(text), NOW);

  it("should record a repayment on #1 when `เปา #1 จ่ายหนี้ 150` is sent", () => {
    const res = say(edited(), "เปา #1 จ่ายหนี้ 150");
    expect(res.ok).toBe(true);
    const added = res.state.receivableRepayments.filter((r) => r.receivableId === P1);
    expect(added).toHaveLength(1);
    expect(added[0].amountSatang).toBe(15000);
    expect(outstanding(find(res.state, P1), res.state.receivableRepayments)).toBe(toSatang("8850"));
  });

  it("should raise the existing unpaid lump when `ให้ยืม ต้น 100` merges after an edit", () => {
    const res = say(edited(), "ให้ยืม ต้น 100");
    expect(res.ok).toBe(true);
    expect(res.state.receivables).toHaveLength(4);
    expect(find(res.state, OTHER).principalSatang).toBe(toSatang("1100"));
  });

  it("should add to the one unpaid lump of เปา when `ให้ยืม เปา #1 100` is sent after raising its principal", () => {
    const res = say(edited(), "ให้ยืม เปา #1 100");
    expect(res.ok).toBe(true);
    expect(find(res.state, P1).principalSatang).toBe(toSatang("9100"));
  });

  it("should ask for the edited principal in the confirmation of `ลบลูกหนี้ เปา #1`", () => {
    const state = edited();
    const ask = say(state, "ลบลูกหนี้ เปา #1");
    expect(ask.ok).toBe(false);
    expect(ask.reply).toContain("ยืนยันลบลูกหนี้ เปา #1 9000");
    expect(ask.state.receivables).toHaveLength(4);
  });

  it("should refuse the old principal token and accept the new one when deleting #1 after an edit", () => {
    const state = edited();
    const stale = say(state, "ยืนยันลบลูกหนี้ เปา #1 6500");
    expect(stale.ok).toBe(false);
    expect(stale.state.receivables).toHaveLength(4);
    const fresh = say(state, "ยืนยันลบลูกหนี้ เปา #1 9000");
    expect(fresh.ok).toBe(true);
    expect(fresh.state.receivables.map((r) => r.id)).toEqual([P2, P3, OTHER]);
  });

  it("should still accept the original token 6500 when #1 was edited without changing its principal", () => {
    const state = mustEdit(P1, { dueDate: "2026-12-31" }).state;
    expect(say(state, "ยืนยันลบลูกหนี้ เปา #1 6500").ok).toBe(true);
  });
});

describe("export and import round trip", () => {
  it("should validate and keep every edited field when the state is exported and imported", () => {
    const { state } = mustEdit(P1, { description: "ค่าข้าว (แก้)", principalSatang: toSatang("7000.25"), lentOn: "2026-08-20", dueDate: "2026-12-31" });
    const imported = parseImport(exportJson(state));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.state.receivables).toEqual(state.receivables);
    expect(imported.state.receivableRepayments).toEqual(state.receivableRepayments);
  });

  it("should validate when the due date was cleared and the principal equals the repaid amount", () => {
    const first = mustEdit(P3, { dueDate: null, principalSatang: toSatang("416.50") }).state;
    const imported = parseImport(exportJson(first));
    expect(imported.ok).toBe(true);
    if (imported.ok) expect(find(imported.state, P3)).toMatchObject({ dueDate: null, principalSatang: toSatang("416.50") });
  });

  it("should keep the same numbering after the round trip", () => {
    const { state } = mustEdit(P1, { lentOn: TODAY });
    const imported = parseImport(exportJson(state));
    expect(imported.ok).toBe(true);
    if (imported.ok) expect(numbering(imported.state)).toEqual([[1, P1], [2, P2], [3, P3]]);
  });
});
