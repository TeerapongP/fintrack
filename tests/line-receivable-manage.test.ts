import { describe, expect, it } from "vitest";
import { toSatang } from "@/features/finance/domain/money";
import { lumpNumber } from "@/features/finance/domain/receivables";
import type { Receivable, ReceivableRepayment } from "@/features/finance/domain/types";
import { applyLineCommand, parseLineMessage } from "@/features/line/commands";
import { createNov2026State } from "./fixtures/nov-2026";

const NOW = "2026-11-24T10:00";

const lent = (id: string, person: string, baht: string): Receivable => ({
  id, person, description: "", principalSatang: toSatang(baht), lentOn: "2026-01-01", dueDate: null, createdAt: "2026-01-01T00:00:00Z",
});
const repaid = (id: string, receivableId: string, baht: string): ReceivableRepayment => ({
  id, receivableId, amountSatang: toSatang(baht), receivedOn: "2026-02-01", note: "", voidedAt: null, source: "line",
});

const stateWith = (receivables: Receivable[], receivableRepayments: ReceivableRepayment[] = []) => ({
  ...createNov2026State(new Date("2026-11-24T00:00:00Z")),
  receivables,
  receivableRepayments,
});
const run = (state: ReturnType<typeof stateWith>, text: string) => applyLineCommand(state, parseLineMessage(text), NOW);

describe("parse add receivable", () => {
  it.each([
    ["ให้ยืม เปา 500", "เปา", 50000],
    ["ลูกหนี้ใหม่ เปา 500", "เปา", 50000],
    ["ให้ยืม เปา 1,500.50", "เปา", 150050],
    ["ให้ยืม เปา 1,500.5 บาท", "เปา", 150050],
    ["ให้ยืม เปา ฿500", "เปา", 50000],
    ["  ให้ยืม    เปา   500  ", "เปา", 50000],
    ["ให้ยืม พี่ เปา 500", "พี่ เปา", 50000],
    ["ให้ยืม paynext 20", "paynext", 2000],
  ])("should parse %s to name and amount", (text, person, amountSatang) => {
    expect(parseLineMessage(text)).toEqual({ kind: "add_receivable", person, amountSatang });
  });

  it.each([
    ["ให้ยืม", "ต้องระบุชื่อและยอด"],
    ["ให้ยืม 500", "ต้องระบุชื่อลูกหนี้"],
    ["ให้ยืม เปา", "ต้องระบุยอดเงิน"],
    ["ให้ยืม เปา 0", "ยอดเงินไม่ถูกต้อง"],
    ["ให้ยืม เปา -500", "ยอดเงินไม่ถูกต้อง"],
    ["ให้ยืม เปา 500.123", "ยอดเงินไม่ถูกต้อง"],
    ["ให้ยืม เปา 99999999999999999999", "ยอดเงินไม่ถูกต้อง"],
    ["ให้ยืม เปา 2 500", "ไม่แน่ใจ"],
    ["ให้ยืม เปา 1,000 500", "ไม่แน่ใจ"],
    [`ให้ยืม ${"ก".repeat(101)} 500`, "ชื่อยาวเกิน 100"],
  ])("should reply with a Thai error for %s", (text, expected) => {
    const cmd = parseLineMessage(text);
    expect(cmd.kind).toBe("invalid");
    expect(cmd.kind === "invalid" && cmd.reply).toContain(expected);
  });

  it("should not treat a longer word starting with the keyword as the command", () => {
    expect(parseLineMessage("ให้ยืมเงิน เปา 500").kind).not.toBe("add_receivable");
  });
});

describe("parse add receivable with ใหม่ and #n", () => {
  it.each([
    ["ให้ยืม เปา 500 ใหม่", { kind: "add_receivable", person: "เปา", amountSatang: 50000, forceNew: true }],
    ["ให้ยืม เปา 500 บาท ใหม่", { kind: "add_receivable", person: "เปา", amountSatang: 50000, forceNew: true }],
    ["ลูกหนี้ใหม่ พี่ เปา 1,000.50 ใหม่", { kind: "add_receivable", person: "พี่ เปา", amountSatang: 100050, forceNew: true }],
    ["ให้ยืม ใหม่ 500", { kind: "add_receivable", person: "ใหม่", amountSatang: 50000 }],
    ["ให้ยืม ใหม่ 500 ใหม่", { kind: "add_receivable", person: "ใหม่", amountSatang: 50000, forceNew: true }],
    ["ให้ยืม เปา ใหม่ 500", { kind: "add_receivable", person: "เปา ใหม่", amountSatang: 50000 }],
    ["ให้ยืม เปา #12 500", { kind: "add_receivable", person: "เปา", amountSatang: 50000, lump: 12 }],
    ["ให้ยืม เปา #2 500 บาท", { kind: "add_receivable", person: "เปา", amountSatang: 50000, lump: 2 }],
  ])("should parse %s", (text, expected) => {
    expect(parseLineMessage(text)).toEqual(expected);
  });

  it.each([
    ["ให้ยืม เปา ใหม่", "ต้องระบุยอดเงิน"],
    ["ให้ยืม 500 ใหม่", "ต้องระบุชื่อ"],
    ["ให้ยืม เปา #2 500 ใหม่", "ร่วมกับ"],
    ["ให้ยืม เปา #0 500", "ลำดับก้อน"],
    ["ให้ยืม เปา #x 500", "ลำดับก้อน"],
    ["ให้ยืม เปา 2 500", "ไม่แน่ใจ"],
    ["ให้ยืม เปา 2 #1 500", "ไม่แน่ใจ"],
    ["ให้ยืม #1 500", "ต้องระบุชื่อ"],
    ["ให้ยืม เปา #1 #2 500", "ห้ามมีคำที่ขึ้นต้นด้วย #"],
  ])("should reply with a Thai error for %s", (text, expected) => {
    const cmd = parseLineMessage(text);
    expect(cmd.kind).toBe("invalid");
    expect(cmd.kind === "invalid" && cmd.reply).toContain(expected);
  });
});

describe("parse remove receivable", () => {
  it.each([
    ["ลบลูกหนี้ เปา", "เปา", false],
    ["ปิดลูกหนี้ เปา", "เปา", false],
    ["ยืนยันลบลูกหนี้ เปา", "เปา", true],
    ["ยืนยันปิดลูกหนี้  พี่   เปา ", "พี่ เปา", true],
  ])("should parse %s", (text, person, confirmed) => {
    expect(parseLineMessage(text)).toEqual({ kind: "remove_receivable", person, confirmed });
  });

  it("should ask for a name when none is given", () => {
    expect(parseLineMessage("ลบลูกหนี้").kind).toBe("invalid");
    expect(parseLineMessage("ยืนยันลบลูกหนี้").kind).toBe("invalid");
  });
});

describe("existing commands stay the same", () => {
  it.each([
    ["เปา 1000 เดือนก่อน", { kind: "receivable_repayment", person: "เปา", amountSatang: 100000, month: { kind: "offset", back: 1 }, implicit: true }],
    ["จ่าย PN-001", { kind: "pay_installment", code: "PN-001" }],
    ["ปิด PN-003", { kind: "pay_off", code: "PN-003" }],
  ])("should parse %s as before", (text, expected) => {
    expect(parseLineMessage(text)).toEqual(expected);
  });

  it("should still parse provider totals and repayments", () => {
    expect(parseLineMessage("จ่าย paynext 4543.62").kind).toBe("pay_provider_total");
    expect(parseLineMessage("เปา จ่ายหนี้ 150")).toMatchObject({ kind: "receivable_repayment", person: "เปา", amountSatang: 15000 });
    expect(parseLineMessage("เปา 1000 เดือน 10")).toMatchObject({ kind: "receivable_repayment", person: "เปา", month: { kind: "bare", monthNumber: 10 } });
  });
});

describe("apply add receivable", () => {
  it("should create the receivable with today's Bangkok date, trimmed name and principal", () => {
    const r = run(stateWith([]), "ให้ยืม   เปา   500");
    expect(r.ok).toBe(true);
    expect(r.state.receivables).toHaveLength(1);
    expect(r.state.receivables[0]).toMatchObject({ person: "เปา", principalSatang: 50000, lentOn: "2026-11-24", dueDate: null });
    expect(r.reply).toContain("เปา");
    expect(r.reply).toContain("500.00");
    expect(r.reply).toContain("24/11/2026");
    expect(r.reply).toContain("เปา จ่ายหนี้");
  });

  it("should use the clock it is given instead of a captured date", () => {
    const later = applyLineCommand(stateWith([]), parseLineMessage("ให้ยืม เปา 500"), "2027-03-05T09:00");
    expect(later.state.receivables[0].lentOn).toBe("2027-03-05");
    expect(later.reply).toContain("05/03/2027");
  });

  it("should raise the principal of the single active receivable of the name instead of creating a second one", () => {
    const state = stateWith([lent("r1", "Pao", "6500")], [repaid("p1", "r1", "500")]);
    const r = run(state, "ให้ยืม pao 100");
    expect(r.ok).toBe(true);
    expect(r.state.receivables).toHaveLength(1);
    expect(r.state.receivables[0]).toMatchObject({ id: "r1", person: "Pao", principalSatang: 660000, lentOn: "2026-01-01" });
    expect(r.state.receivableRepayments).toHaveLength(1);
    expect(r.reply).toContain("เพิ่มยอดให้ยืม ฿100.00 ในก้อนเดิม");
    expect(r.reply).toContain("ได้คืนแล้ว ฿500.00");
    expect(r.reply).toContain("ค้าง ฿6,100.00");
    expect(r.reply).toContain("ให้ยืม Pao 100 ใหม่");
  });

  it("should create a separate lump when the message ends with ใหม่, and say which lump it is", () => {
    const state = stateWith([lent("r1", "Pao", "6500")]);
    const r = run(state, "ให้ยืม pao 100 ใหม่");
    expect(r.ok).toBe(true);
    expect(r.state.receivables).toHaveLength(2);
    expect(r.state.receivables[0].principalSatang).toBe(650000);
    expect(r.reply).toContain("เป็นก้อนที่ 2 ของ pao");
    expect(r.reply).toContain("pao #2 จ่ายหนี้");
  });

  it("should refuse to raise a principal beyond the limit and leave the state alone", () => {
    const state = stateWith([{ ...lent("r1", "เปา", "1"), principalSatang: Number.MAX_SAFE_INTEGER - 50 }]);
    const r = run(state, "ให้ยืม เปา 100");
    expect(r.ok).toBe(false);
    expect(r.reply).toContain("เกินที่ระบบรองรับ");
    expect(r.state.receivables[0].principalSatang).toBe(Number.MAX_SAFE_INTEGER - 50);
  });

  it("should list the lumps and ask for #n or ใหม่ when the name has several unpaid receivables", () => {
    const state = stateWith([lent("r1", "เปา", "500"), { ...lent("r2", "เปา", "300"), createdAt: "2026-02-01T00:00:00Z" }]);
    const r = run(state, "ให้ยืม เปา 100");
    expect(r.ok).toBe(false);
    expect(r.state.receivables.map((x) => x.principalSatang)).toEqual([50000, 30000]);
    expect(r.reply).toContain("เปา #1 ให้ยืม ฿500.00");
    expect(r.reply).toContain("เปา #2 ให้ยืม ฿300.00");
    expect(r.reply).toContain("ให้ยืม เปา #1 <ยอด>");
    expect(r.reply).toContain("ให้ยืม เปา <ยอด> ใหม่");
  });

  it("should add to the lump picked with #n, using the same number the web shows, and refuse a repaid or missing lump", () => {
    const state = stateWith(
      [lent("r1", "เปา", "500"), { ...lent("r2", "เปา", "300"), createdAt: "2026-02-01T00:00:00Z" }, { ...lent("r3", "เปา", "100"), createdAt: "2026-03-01T00:00:00Z" }],
      [repaid("p3", "r3", "100")],
    );
    const ok = run(state, "ให้ยืม เปา #2 50");
    expect(ok.ok).toBe(true);
    expect(ok.state.receivables.map((x) => x.principalSatang)).toEqual([50000, 35000, 10000]);
    expect(ok.reply).toContain("เปา #2");
    expect(lumpNumber(ok.state, ok.state.receivables[1])).toBe(2);
    const repaidLump = run(state, "ให้ยืม เปา #3 50");
    expect(repaidLump.ok).toBe(false);
    expect(repaidLump.reply).toContain("จ่ายครบแล้ว");
    expect(repaidLump.reply).toContain("ใหม่");
    expect(run(state, "ให้ยืม เปา #9 50").reply).toContain("ไม่มีก้อนที่ 9");
    expect(run(state, "ให้ยืม ไม่มี #1 50").ok).toBe(false);
  });

  it("should never use a prefix of the name for #n", () => {
    const state = stateWith([lent("r1", "เปา", "500")]);
    expect(run(state, "ให้ยืม เป #1 50").ok).toBe(false);
  });

  it("should allow a new receivable when the same name is fully repaid, and repayment then targets the new one", () => {
    const state = stateWith([lent("r1", "เปา", "500")], [repaid("p1", "r1", "500")]);
    const created = run(state, "ให้ยืม เปา 800");
    expect(created.ok).toBe(true);
    expect(created.state.receivables).toHaveLength(2);
    const paid = applyLineCommand(created.state, parseLineMessage("เปา จ่ายหนี้ 300"), NOW);
    expect(paid.ok).toBe(true);
    expect(paid.state.receivableRepayments.at(-1)?.receivableId).toBe(created.state.receivables[1].id);
    expect(paid.reply).toContain("เปา #2");
  });

  it("should reply with an error and not create anything for an invalid amount", () => {
    const r = run(stateWith([]), "ให้ยืม เปา 0");
    expect(r.ok).toBe(false);
    expect(r.state.receivables).toHaveLength(0);
  });
});

describe("apply remove receivable", () => {
  const owing = () => stateWith([lent("r1", "เปา", "6500"), lent("r2", "บอย", "100")], [repaid("p1", "r1", "500"), repaid("p2", "r2", "50")]);

  it("should not delete an unpaid receivable on the first command and show the confirm command", () => {
    const r = run(owing(), "ลบลูกหนี้ เปา");
    expect(r.ok).toBe(false);
    expect(r.state.receivables).toHaveLength(2);
    expect(r.reply).toContain("6,500.00");
    expect(r.reply).toContain("500.00");
    expect(r.reply).toContain("6,000.00");
    expect(r.reply).toContain("ถาวร");
    expect(r.reply).toContain("ยืนยันลบลูกหนี้ เปา");
  });

  it("should delete the receivable and only its repayments on confirm", () => {
    const r = run(owing(), "ยืนยันลบลูกหนี้ เปา");
    expect(r.ok).toBe(true);
    expect(r.state.receivables.map((x) => x.id)).toEqual(["r2"]);
    expect(r.state.receivableRepayments.map((x) => x.id)).toEqual(["p2"]);
    expect(r.reply).toContain("เปา");
    expect(r.reply).toContain("1 รายการ");
  });

  it("should delete a fully repaid receivable directly", () => {
    const state = stateWith([lent("r1", "เปา", "500")], [repaid("p1", "r1", "500")]);
    const r = run(state, "ลบลูกหนี้ เปา");
    expect(r.ok).toBe(true);
    expect(r.state.receivables).toHaveLength(0);
    expect(r.state.receivableRepayments).toHaveLength(0);
  });

  it("should match the name case-insensitively but never by prefix", () => {
    const state = stateWith([lent("r1", "Pao", "100")]);
    expect(run(state, "ลบลูกหนี้ PAO").reply).toContain("ยืนยันลบลูกหนี้ Pao");
    const prefix = run(state, "ยืนยันลบลูกหนี้ Pa");
    expect(prefix.ok).toBe(false);
    expect(prefix.state.receivables).toHaveLength(1);
  });

  it("should list the receivables for an unknown name", () => {
    const r = run(owing(), "ยืนยันลบลูกหนี้ ไม่มี");
    expect(r.ok).toBe(false);
    expect(r.reply).toContain('ไม่พบลูกหนี้ชื่อ "ไม่มี"');
    expect(r.reply).toContain("- เปา ค้าง");
    expect(r.reply).toContain("- บอย ค้าง");
  });

  it("should accept a name of exactly 100 characters", () => {
    expect(parseLineMessage(`ให้ยืม ${"ก".repeat(100)} 500`).kind).toBe("add_receivable");
  });

  it("should truncate the not-found list to 10 receivables", () => {
    const many = Array.from({ length: 13 }, (_, i) => lent(`r${i}`, `คน${i}`, "100"));
    const r = run(stateWith(many), "ลบลูกหนี้ ไม่มี");
    expect(r.reply.match(/^- /gm)).toHaveLength(10);
    expect(r.reply).toContain("และอีก 3 รายการ");
  });

  it("should not double the colon and should not count voided repayments in the delete reply", () => {
    const voided = { ...repaid("p3", "r1", "10"), voidedAt: "2026-02-02T00:00:00Z" };
    const r = run(stateWith([lent("r1", "เปา", "6500")], [repaid("p1", "r1", "500"), voided]), "ยืนยันลบลูกหนี้ เปา");
    expect(r.reply).toContain("ลบลูกหนี้แล้ว: เปา ให้ยืม");
    expect(r.reply).not.toMatch(/:.*:/);
    expect(r.reply).toContain("1 รายการ");
  });

  it("should answer the same not-found reply and change nothing when the confirm is delivered twice", () => {
    const first = run(owing(), "ยืนยันลบลูกหนี้ เปา");
    const second = run({ ...owing(), ...first.state }, "ยืนยันลบลูกหนี้ เปา");
    expect(second.ok).toBe(false);
    expect(second.state).toEqual(first.state);
    expect(second.reply).toContain("ไม่พบลูกหนี้ชื่อ");
  });
});

describe("several receivables of one name", () => {
  const two = () =>
    stateWith(
      [{ ...lent("r1", "เปา", "6500"), createdAt: "2026-01-01T00:00:00Z" }, { ...lent("r2", "เปา", "300"), lentOn: "2026-05-05", createdAt: "2026-05-05T00:00:00Z" }],
      [repaid("p1", "r1", "500"), repaid("p2", "r2", "100")],
    );

  it("should list both lumps with number, amounts and lent date when no number is given, and delete nothing", () => {
    const r = run(two(), "ยืนยันลบลูกหนี้ เปา");
    expect(r.ok).toBe(false);
    expect(r.state.receivables).toHaveLength(2);
    expect(r.reply).toContain("เปา #1 ให้ยืม ฿6,500.00 ได้คืนแล้ว ฿500.00 ค้าง ฿6,000.00 (ยืมเมื่อ 01/01/2026)");
    expect(r.reply).toContain("เปา #2 ให้ยืม ฿300.00 ได้คืนแล้ว ฿100.00 ค้าง ฿200.00 (ยืมเมื่อ 05/05/2026)");
    expect(r.reply).toContain("ลบลูกหนี้ เปา #1");
  });

  it("should show the chosen lump and a confirm command with its number, then delete only that lump", () => {
    const ask = run(two(), "ลบลูกหนี้ เปา #2");
    expect(ask.ok).toBe(false);
    expect(ask.reply).toContain("เปา #2 ให้ยืม ฿300.00");
    expect(ask.reply).toContain("05/05/2026");
    expect(ask.reply).toContain("ยืนยันลบลูกหนี้ เปา #2 300");
    const done = run(two(), "ยืนยันลบลูกหนี้ เปา #2 300");
    expect(done.ok).toBe(true);
    expect(done.state.receivables.map((x) => x.id)).toEqual(["r1"]);
    expect(done.state.receivableRepayments.map((x) => x.id)).toEqual(["p1"]);
    expect(done.reply).toContain("เรียงเลขใหม่");
  });

  it("should reply clearly for a number that does not exist, and for a malformed number", () => {
    const tooBig = run(two(), "ยืนยันลบลูกหนี้ เปา #3");
    expect(tooBig.ok).toBe(false);
    expect(tooBig.reply).toContain("ไม่มีก้อนที่ 3");
    expect(tooBig.state.receivables).toHaveLength(2);
    for (const text of ["ลบลูกหนี้ เปา #0", "ลบลูกหนี้ เปา #x", "ลบลูกหนี้ เปา #", "ลบลูกหนี้ เปา #-1"]) {
      const cmd = parseLineMessage(text);
      expect(cmd.kind).toBe("invalid");
      expect(cmd.kind === "invalid" && cmd.reply).toContain("ลำดับก้อน");
    }
  });

  it("should parse the selector without mixing it up with the name or amount", () => {
    expect(parseLineMessage("ลบลูกหนี้ เปา #2")).toEqual({ kind: "remove_receivable", person: "เปา", confirmed: false, lump: 2 });
    expect(parseLineMessage("ยืนยันลบลูกหนี้ พี่ เปา #12")).toEqual({ kind: "remove_receivable", person: "พี่ เปา", confirmed: true, lump: 12 });
    expect(parseLineMessage("ให้ยืม เปา #2 500")).toEqual({ kind: "add_receivable", person: "เปา", amountSatang: 50000, lump: 2 });
  });

  it("should keep numbers stable after lump 1 is fully repaid", () => {
    const paid = applyLineCommand(two(), parseLineMessage("เปา #1 จ่ายหนี้ 6000"), NOW);
    expect(paid.ok).toBe(true);
    const ask = applyLineCommand(paid.state, parseLineMessage("ลบลูกหนี้ เปา #2"), NOW);
    expect(ask.reply).toContain("เปา #2 ให้ยืม ฿300.00");
    const direct = applyLineCommand(paid.state, parseLineMessage("ยืนยันลบลูกหนี้ เปา #1 6500"), NOW);
    expect(direct.ok).toBe(true);
    expect(direct.state.receivables.map((x) => x.id)).toEqual(["r2"]);
  });

  it("should always ask for confirmation to delete one of several lumps, even a repaid one", () => {
    const paid = applyLineCommand(two(), parseLineMessage("เปา #1 6000"), NOW);
    const ask = applyLineCommand(paid.state, parseLineMessage("ลบลูกหนี้ เปา #1"), NOW);
    expect(ask.ok).toBe(false);
    expect(ask.state.receivables).toHaveLength(2);
    expect(ask.reply).toContain("จ่ายครบแล้ว");
    expect(ask.reply).toContain("ยืนยันลบลูกหนี้ เปา #1 6500");
  });

  it("should refuse a confirmation whose principal is missing or does not match the numbered lump", () => {
    for (const text of ["ยืนยันลบลูกหนี้ เปา #2", "ยืนยันลบลูกหนี้ เปา #2 6500", "ยืนยันลบลูกหนี้ เปา #1 300"]) {
      const r = run(two(), text);
      expect(r.ok).toBe(false);
      expect(r.state.receivables).toHaveLength(2);
      expect(r.reply).toContain("ยืนยันไม่ตรงกับก้อนที่");
      expect(r.reply).toContain("เปา #1 ให้ยืม");
    }
  });

  it("should parse the principal after the selector, with commas and decimals", () => {
    expect(parseLineMessage("ยืนยันลบลูกหนี้ เปา #2 6,500.50")).toEqual({ kind: "remove_receivable", person: "เปา", confirmed: true, lump: 2, principalSatang: 650050 });
  });

  it("should keep the plain confirm for a person with one receivable and still check a given principal", () => {
    const one = stateWith([lent("r1", "เปา", "6500")]);
    expect(run(one, "ยืนยันลบลูกหนี้ เปา").ok).toBe(true);
    expect(run(one, "ยืนยันลบลูกหนี้ เปา #1 6500").ok).toBe(true);
    expect(run(one, "ยืนยันลบลูกหนี้ เปา #1 100").ok).toBe(false);
  });

  it("should not fall back to a prefix match when a selector is given for a name that does not exist", () => {
    const r = run(two(), "เป #1 150");
    expect(r.ok).toBe(false);
    expect(r.state.receivableRepayments).toHaveLength(2);
    expect(r.reply).toContain('ไม่พบลูกหนี้ชื่อ "เป"');
    const r2 = run(stateWith([lent("r1", "เปา", "500")]), "เป #3 150");
    expect(r2.ok).toBe(false);
    expect(r2.state.receivableRepayments).toHaveLength(0);
  });

  it("should number by instant across Z and +00:00 formats, a missing createdAt last, then lower-cased id", () => {
    const at = (id: string, createdAt: string | undefined) => ({ ...lent(id, "เปา", "100"), createdAt: createdAt as string });
    const state = stateWith([
      at("c", undefined),
      at("b", "2026-03-01T10:00:00+00:00"),
      at("A2", "2026-03-01T09:00:00.000Z"),
      at("a1", "2026-03-01T17:00:00+07:00"),
      at("d", "not a date"),
    ]);
    const list = run(state, "ยืนยันลบลูกหนี้ เปา").reply;
    // 17:00+07:00 == 10:00Z == b's instant, so a1 ties with b and the lower-cased id decides; A2 (09:00Z) is first.
    const order = [...list.matchAll(/^- เปา #(\d)/gm)].map((m) => m[1]);
    expect(order).toEqual(["1", "2", "3", "4", "5"]);
    const confirm = (n: number) => run(state, `ยืนยันลบลูกหนี้ เปา #${n} 100`).state.receivables.map((r) => r.id);
    expect(state.receivables.filter((r) => !confirm(1).includes(r.id)).map((r) => r.id)).toEqual(["A2"]);
    expect(state.receivables.filter((r) => !confirm(2).includes(r.id)).map((r) => r.id)).toEqual(["a1"]);
    expect(state.receivables.filter((r) => !confirm(3).includes(r.id)).map((r) => r.id)).toEqual(["b"]);
    expect(state.receivables.filter((r) => !confirm(4).includes(r.id)).map((r) => r.id)).toEqual(["c"]);
    expect(state.receivables.filter((r) => !confirm(5).includes(r.id)).map((r) => r.id)).toEqual(["d"]);
  });

  it("should record a repayment on the lump picked with a number, naming it in the reply", () => {
    for (const text of ["เปา #2 จ่ายหนี้ 150", "เปา #2 150", "เปา 150 #2", "เปา #2 150 เดือนก่อน"]) {
      const r = run(two(), text);
      expect(r.ok).toBe(true);
      expect(r.state.receivableRepayments.at(-1)?.receivableId).toBe("r2");
      expect(r.reply).toContain("เปา #2");
      expect(r.reply).toContain("คงค้าง ฿50.00");
    }
  });

  it("should refuse a repayment above the picked lump's balance even when another lump could take it", () => {
    const r = run(two(), "เปา #2 1000");
    expect(r.ok).toBe(false);
    expect(r.reply).toContain("เปา #2 ค้างอยู่ ฿200.00");
    expect(r.state.receivableRepayments).toHaveLength(2);
  });

  it("should refuse a repayment to a repaid or missing lump", () => {
    const paid = applyLineCommand(two(), parseLineMessage("เปา #2 200"), NOW);
    expect(run({ ...two(), ...paid.state }, "เปา #2 10").reply).toContain("จ่ายครบแล้ว");
    expect(run(two(), "เปา #5 10").reply).toContain("ไม่มีก้อนที่ 5");
    expect(run(two(), "เปา #0 10").ok).toBe(false);
  });

  it("should not guess between two open lumps when a repayment has no number", () => {
    const r = run(two(), "เปา จ่ายหนี้ 100");
    expect(r.ok).toBe(false);
    expect(r.state.receivableRepayments).toHaveLength(2);
    expect(r.reply).toContain("เปา #1");
    expect(r.reply).toContain("เปา #2");
    expect(r.reply).toContain("เปา #1 จ่ายหนี้ 100");
  });

  it("should repay the only open lump by default and still name its number", () => {
    const paid = applyLineCommand(two(), parseLineMessage("เปา #2 200"), NOW);
    const r = applyLineCommand(paid.state, parseLineMessage("เปา จ่ายหนี้ 100"), NOW);
    expect(r.ok).toBe(true);
    expect(r.state.receivableRepayments.at(-1)?.receivableId).toBe("r1");
    expect(r.reply).toContain("เปา #1");
  });
});

describe("a name stored with a double space (created on the web)", () => {
  const spaced = () =>
    stateWith(
      [{ ...lent("r1", "Pao  X", "500"), createdAt: "2026-01-01T00:00:00Z" }, { ...lent("r2", " pao x ", "300"), createdAt: "2026-02-01T00:00:00Z" }],
      [],
    );

  it("should match the LINE selector for repayment and delete, with numbering unchanged", () => {
    const paid = run(spaced(), "Pao X #2 100");
    expect(paid.ok).toBe(true);
    expect(paid.state.receivableRepayments[0].receivableId).toBe("r2");
    expect(paid.reply).toContain("#2");
    const ask = run(spaced(), "ลบลูกหนี้ pao x #1");
    expect(ask.reply).toContain("#1 ให้ยืม ฿500.00");
    expect(run(spaced(), "ยืนยันลบลูกหนี้ PAO X #1 500").state.receivables.map((x) => x.id)).toEqual(["r2"]);
  });

  it("should still ask which lump when a repayment has no number", () => {
    const r = run(spaced(), "Pao X 100");
    expect(r.ok).toBe(false);
    expect(r.reply).toContain("#1");
  });
});

describe("help text", () => {
  it("should list the new commands in the unknown-command help", () => {
    const r = run(stateWith([]), "สวัสดี");
    expect(r.reply).toContain("ให้ยืม");
    expect(r.reply).toContain("ลบลูกหนี้");
    expect(r.reply).toContain("ยืนยันลบลูกหนี้");
  });
});
