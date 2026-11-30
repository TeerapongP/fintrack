import { describe, expect, it } from "vitest";
import { buildCalendarEvents } from "@/features/finance/domain/calendar-events";
import { knownIdsOf, saveState, SaveFailedError } from "@/features/finance/data/repository";
import { toSatang } from "@/features/finance/domain/money";
import { isSettled, lumpNumber, outstanding, receiveRepayment, updateReceivable } from "@/features/finance/domain/receivables";
import type { AppState, Receivable } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeSupabase } from "./helpers/fake-supabase";

const TODAY = "2026-11-30";
const USER = "00000000-0000-4000-8000-000000000001";
const R1 = "00000000-0000-4000-8000-0000000000a1";
const R2 = "00000000-0000-4000-8000-0000000000a2";

const rec = (id: string, over: Partial<Receivable> = {}): Receivable => ({
  id, person: "เปา", description: "ยืมเงิน", principalSatang: toSatang("1000"), lentOn: "2026-11-01", dueDate: null, createdAt: id === R1 ? "2026-11-01T00:00:00Z" : "2026-11-02T00:00:00Z", ...over,
});

const build = (): AppState => {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  const s: AppState = { ...base, receivables: [rec(R1), rec(R2, { person: "ต้น" })], receivableRepayments: [] };
  const paid = receiveRepayment(s, R1, toSatang("400"), "2026-11-10", "web", TODAY);
  if (!paid.ok) throw new Error("fixture");
  return paid.state;
};

const edit = (patch: Parameters<typeof updateReceivable>[2], id = R1, state = build()) => updateReceivable(state, id, patch, TODAY);
const ok = (r: ReturnType<typeof edit>) => { if (!r.ok) throw new Error(r.error); return r; };

describe("updateReceivable success", () => {
  it("should set the due date when the receivable had none", () => {
    const res = ok(edit({ dueDate: "2026-12-15" }));
    expect(res.state.receivables[0].dueDate).toBe("2026-12-15");
  });
  it("should clear the due date when null is given", () => {
    const withDue = ok(edit({ dueDate: "2026-12-15" })).state;
    const res = ok(edit({ dueDate: null }, R1, withDue));
    expect(res.state.receivables[0].dueDate).toBeNull();
  });
  it("should trim the description when it is changed", () => {
    expect(ok(edit({ description: "  ค่าข้าว  " })).receivable.description).toBe("ค่าข้าว");
  });
  it("should store an empty description when only whitespace is given", () => {
    expect(ok(edit({ description: "   " })).receivable.description).toBe("");
  });
  it("should change the lent date when it is not in the future", () => {
    expect(ok(edit({ lentOn: "2026-10-20" })).receivable.lentOn).toBe("2026-10-20");
  });
  it("should raise the principal", () => {
    expect(ok(edit({ principalSatang: toSatang("1500") })).receivable.principalSatang).toBe(toSatang("1500"));
  });
  it("should lower the principal to exactly the amount already repaid", () => {
    expect(ok(edit({ principalSatang: toSatang("400") })).receivable.principalSatang).toBe(toSatang("400"));
  });
});

describe("updateReceivable failure", () => {
  it("should reject a principal below the repaid amount with the repaid amount in the message", () => {
    const res = edit({ principalSatang: toSatang("399.99") });
    expect(res).toEqual({ ok: false, error: "ยอดที่ให้ยืมต้องไม่ต่ำกว่ายอดที่ได้รับคืนแล้ว ฿400.00", field: "principal" });
  });
  it("should ignore voided repayments when checking the floor", () => {
    const s = build();
    const voided = { ...s, receivableRepayments: s.receivableRepayments.map((r) => ({ ...r, voidedAt: "2026-11-11T00:00:00Z" })) };
    expect(edit({ principalSatang: toSatang("1") }, R1, voided).ok).toBe(true);
  });
  it.each([0, -100, 10.5, Number.NaN])("should reject principal %s", (principalSatang) => {
    expect(edit({ principalSatang }).ok).toBe(false);
  });
  it("should reject a principal above the system maximum", () => {
    expect(edit({ principalSatang: Number.MAX_SAFE_INTEGER + 2 }).ok).toBe(false);
  });
  it("should reject a due date before the lent date", () => {
    expect(edit({ dueDate: "2026-10-31" })).toEqual({ ok: false, error: "กำหนดคืนต้องไม่ก่อนวันที่ให้ยืม", field: "dueDate" });
  });
  it("should accept a due date equal to the lent date", () => {
    expect(edit({ dueDate: "2026-11-01" }).ok).toBe(true);
  });
  it("should reject moving the lent date after the existing due date", () => {
    const withDue = ok(edit({ dueDate: "2026-11-15" })).state;
    expect(edit({ lentOn: "2026-11-20" }, R1, withDue).ok).toBe(false);
  });
  it("should reject an invalid or future lent date", () => {
    expect(edit({ lentOn: "2026-02-30" }).ok).toBe(false);
    expect(edit({ lentOn: "2026-12-01" }).ok).toBe(false);
  });
  it("should reject an invalid due date", () => {
    expect(edit({ dueDate: "2026-13-01" }).ok).toBe(false);
  });
  it("should return a Thai error for an unknown id", () => {
    expect(edit({ dueDate: "2026-12-15" }, "missing")).toEqual({ ok: false, error: "ไม่พบรายการ", field: "general" });
  });
});

describe("updateReceivable invariants", () => {
  it("should keep id, createdAt, person and repayments and leave other receivables untouched", () => {
    const before = build();
    const res = ok(updateReceivable(before, R1, { description: "x", principalSatang: toSatang("2000"), lentOn: "2026-10-01", dueDate: "2026-12-31" }, TODAY));
    const [after] = res.state.receivables;
    expect(after).toMatchObject({ id: R1, person: "เปา", createdAt: before.receivables[0].createdAt });
    expect(res.state.receivableRepayments).toBe(before.receivableRepayments);
    expect(res.state.receivables[1]).toBe(before.receivables[1]);
    expect(before.receivables[0].dueDate).toBeNull();
  });
  it("should keep the lump number when the lent date changes", () => {
    const base = build();
    const s: AppState = { ...base, receivables: [...base.receivables, rec("00000000-0000-4000-8000-0000000000a3", { createdAt: "2026-11-03T00:00:00Z" })].map((r) => ({ ...r, person: "เปา" })) };
    const before = s.receivables.map((r) => lumpNumber(s, r));
    const res = ok(updateReceivable(s, s.receivables[0].id, { lentOn: "2026-09-01" }, TODAY));
    expect(res.state.receivables.map((r) => lumpNumber(res.state, r))).toEqual(before);
  });
});

describe("updateReceivable edge cases", () => {
  it("should reopen a fully repaid receivable when the principal is raised", () => {
    const s = build();
    const paid = receiveRepayment(s, R1, toSatang("600"), "2026-11-12", "web", TODAY);
    if (!paid.ok) throw new Error("fixture");
    expect(isSettled(paid.state.receivables[0], paid.state.receivableRepayments)).toBe(true);
    const res = ok(updateReceivable(paid.state, R1, { principalSatang: toSatang("1300") }, TODAY));
    expect(isSettled(res.receivable, res.state.receivableRepayments)).toBe(false);
    expect(outstanding(res.receivable, res.state.receivableRepayments)).toBe(toSatang("300"));
  });
  it("should fail a description-only edit on a legacy row with due before lent, until the due date is cleared in the same patch", () => {
    const legacy: AppState = { ...build(), receivables: build().receivables.map((r) => (r.id === R1 ? { ...r, dueDate: "2026-10-01" } : r)) };
    expect(edit({ description: "ใหม่" }, R1, legacy)).toMatchObject({ ok: false, field: "dueDate" });
    const fixed = ok(edit({ description: "ใหม่", dueDate: null }, R1, legacy));
    expect(fixed.receivable).toMatchObject({ description: "ใหม่", dueDate: null });
  });
  it("should treat a null description as unchanged instead of throwing", () => {
    const res = ok(edit({ description: null as unknown as undefined }));
    expect(res.receivable.description).toBe("ยืมเงิน");
  });
});

describe("calendar", () => {
  it("should move the receivable from unknown to events once a due date is set", () => {
    const before = buildCalendarEvents(build(), "2026-12");
    expect(before.unknown.some((u) => u.id === `rcv-${R1}`)).toBe(true);
    const after = buildCalendarEvents(ok(edit({ dueDate: "2026-12-15" })).state, "2026-12");
    expect(after.unknown.some((u) => u.id === `rcv-${R1}`)).toBe(false);
    expect(after.events).toContainEqual({ id: `rcv-${R1}`, day: 15, label: "รับคืนจาก เปา", direction: "in", amountSatang: toSatang("600") });
  });
});

describe("persistence of an edit", () => {
  it("should write only the edited receivable row with the edited fields", async () => {
    const db = fakeSupabase();
    const before = build();
    await saveState(db.client, USER, null, before);
    const after = ok(updateReceivable(before, R1, { dueDate: "2026-12-15", description: "ค่าข้าว", principalSatang: toSatang("1200") }, TODAY)).state;
    await saveState(db.client, USER, before, after);
    const row = db.table("receivables").get(R1);
    expect(row).toMatchObject({ due_date: "2026-12-15", description: "ค่าข้าว", principal_satang: toSatang("1200"), person: "เปา", lent_on: "2026-11-01" });
    expect(db.table("receivables").get(R2)).toMatchObject({ due_date: null, principal_satang: toSatang("1000"), description: "ยืมเงิน" });
    expect(db.ids("receivable_repayments")).toEqual(before.receivableRepayments.map((r) => r.id));
  });
  it("should keep a principal raised elsewhere when a stale tab saves an unrelated change after merging with the cloud", async () => {
    const db = fakeSupabase();
    const tab = build();
    await saveState(db.client, USER, null, tab);
    const raised: AppState = { ...tab, receivables: tab.receivables.map((r) => (r.id === R1 ? { ...r, principalSatang: toSatang("1100") } : r)) };
    await saveState(db.client, USER, tab, raised);
    const edited = ok(updateReceivable(tab, R2, { dueDate: "2026-12-20" }, TODAY)).state;
    await saveState(db.client, USER, null, edited, knownIdsOf(tab), tab);
    expect(Number(db.table("receivables").get(R1)?.principal_satang)).toBe(toSatang("1100"));
    expect(db.table("receivables").get(R2)).toMatchObject({ due_date: "2026-12-20" });
  });
});

describe("persistence against rows the tab never saw", () => {
  const unseen = { id: "00000000-0000-4000-8000-0000000000c1", receivableId: R1, amountSatang: toSatang("300"), receivedOn: "2026-11-20", note: "", voidedAt: null, source: "line" as const };
  const withLineRepayment = (db: ReturnType<typeof fakeSupabase>, tab: AppState) => db.client.from("receivable_repayments").upsert([
    { id: unseen.id, user_id: USER, receivable_id: R1, amount_satang: unseen.amountSatang, received_on: unseen.receivedOn, note: "", voided_at: null, source: "line" },
  ]).then(() => undefined).then(() => tab);

  it("should keep a repayment LINE recorded when a stale tab edits the parent", async () => {
    const db = fakeSupabase();
    const tab = build();
    await saveState(db.client, USER, null, tab);
    await withLineRepayment(db, tab);
    const edited = ok(updateReceivable(tab, R1, { dueDate: "2026-12-15" }, TODAY)).state;
    await saveState(db.client, USER, tab, edited);
    expect(db.table("receivables").get(R1)).toMatchObject({ due_date: "2026-12-15" });
    expect(db.ids("receivable_repayments")).toContain(unseen.id);
    expect(db.ids("receivable_repayments")).toHaveLength(tab.receivableRepayments.length + 1);
  });

  it("should report the database refusal and still write other tables when lowering below an unseen LINE repayment", async () => {
    let lineSeen = 0;
    const db = fakeSupabase({
      refuse: (table, row) => (table === "receivables" && Number(row.principal_satang) < lineSeen ? { message: "principal below repayments", code: "23514" } : null),
    });
    const tab = build();
    await saveState(db.client, USER, null, tab);
    await withLineRepayment(db, tab);
    lineSeen = toSatang("400") + unseen.amountSatang;
    // The tab only knows 400 repaid, so it allows 500; the cloud holds 700 repaid.
    const lowered = ok(updateReceivable(tab, R1, { principalSatang: toSatang("500") }, TODAY)).state;
    const after = { ...lowered, settings: { ...lowered.settings, minReserveSatang: 4242 } };
    const error = (await saveState(db.client, USER, tab, after).catch((e: unknown) => e)) as SaveFailedError;
    expect(error).toBeInstanceOf(SaveFailedError);
    expect(error.failures.map((f) => [f.table, f.code])).toEqual([["receivables", "23514"]]);
    expect(Number(db.table("receivables").get(R1)?.principal_satang)).toBe(toSatang("1000"));
    expect(Number(db.table("user_settings").get(USER)?.min_reserve_satang)).toBe(4242);
  });
});
