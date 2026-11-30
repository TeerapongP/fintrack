import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildDebtOverview, DebtSummary, UNCATEGORIZED_LABEL } from "@/features/finance/components/debt-summary";
import { computeKpis, monthSummary } from "@/features/finance/domain/cashflow";
import { providerOf } from "@/features/finance/domain/debt-provider";
import { toSatang, formatTHB } from "@/features/finance/domain/money";
import { totalDebtOutflow, activePayments } from "@/features/finance/domain/schedule";
import { exportJson, parseImport, validateState } from "@/features/finance/domain/serialization";
import type { AppState, Debt } from "@/features/finance/domain/types";
import { applyLineCommand, parseLineMessage } from "@/features/line/commands";
import { createNov2026State } from "./fixtures/nov-2026";

const MONTH = "2026-11";
const NOW = "2026-11-24T10:00";
const NET_SALARY = toSatang("45000");
const protoDebt = createNov2026State(new Date("2026-11-24T00:00:00Z")).debts[0];
let seq = 0;
const debt = (over: Partial<Debt> & Pick<Debt, "code" | "monthlyPaymentSatang" | "remainingInstallments">): Debt => ({
  ...protoDebt,
  id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
  name: over.code,
  provider: "",
  group: "other",
  totalInstallments: null,
  firstDueMonth: MONTH,
  allowPartial: false,
  shortTerm: true,
  paidOnBehalf: false,
  ...over,
});

/** The owner's real scenario: two long-term car loans (one is paid for someone else), a student loan and several PayNext debts. */
function scenario(): AppState {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  const debts: Debt[] = [
    debt({ code: "CAR-1", name: "รถยนต์ของฉัน", provider: "สินเชื่อรถยนต์", monthlyPaymentSatang: toSatang("5908"), remainingInstallments: 43, shortTerm: false }),
    debt({ code: "CAR-2", name: "รถยนต์ให้พ่อ", provider: "สินเชื่อรถยนต์", monthlyPaymentSatang: toSatang("5908"), remainingInstallments: 43, shortTerm: false, paidOnBehalf: true }),
    debt({ code: "STU-1", name: "กยศ.", provider: "กยศ.", monthlyPaymentSatang: toSatang("698"), remainingInstallments: 333, shortTerm: false }),
    debt({ code: "PN-009", name: "PayNext PN-009", provider: "", monthlyPaymentSatang: toSatang("526.31"), remainingInstallments: 4 }),
    debt({ code: "PN-010", name: "PayNext PN-010", provider: "-", monthlyPaymentSatang: toSatang("526.00"), remainingInstallments: 4 }),
    debt({ code: "PN-011", name: "PayNext PN-011", provider: "", monthlyPaymentSatang: toSatang("1063.00"), remainingInstallments: 5 }),
    debt({ code: "PN-001", name: "PayNext PN-001", provider: "PayNext", group: "paynext", monthlyPaymentSatang: toSatang("1063"), remainingInstallments: 5 }),
    debt({ code: "SPL-CPU", name: "CPU", provider: "SPayLater", group: "spaylater", monthlyPaymentSatang: toSatang("2251.57"), remainingInstallments: 1 }),
  ];
  return {
    ...base,
    settings: { ...base.settings, netSalarySatang: NET_SALARY, extraIncomeMonthlySatang: 0 },
    debts,
    payments: [],
    transactions: [],
  };
}
const byCode = (state: AppState, code: string): Debt => state.debts.find((d) => d.code === code)!;
const run = (state: AppState, text: string) => applyLineCommand(state, parseLineMessage(text), NOW);

const PN_MONTHLY = toSatang("526.31") + toSatang("526.00") + toSatang("1063.00") + toSatang("1063");
const PN_BALANCE = toSatang("526.31") * 4 + toSatang("526.00") * 4 + toSatang("1063.00") * 5 + toSatang("1063") * 5;
const CAR_BALANCE = toSatang("5908") * 43;
const STU_BALANCE = toSatang("698") * 333;
const SPL_BALANCE = toSatang("2251.57");
const TOTAL_BALANCE = PN_BALANCE + 2 * CAR_BALANCE + STU_BALANCE + SPL_BALANCE;
const TOTAL_MONTHLY = PN_MONTHLY + 2 * toSatang("5908") + toSatang("698") + SPL_BALANCE;

describe("tester: debt summary for the real scenario", () => {
  it("should merge the blank-provider PayNext debts into one PayNext group of 4 when an explicit PayNext debt exists", () => {
    const o = buildDebtOverview(scenario());
    const pn = o.groups.find((g) => g.label === "PayNext")!;
    expect(o.groups.filter((g) => g.label.toLowerCase() === "paynext")).toHaveLength(1);
    expect(pn.term).toBe("short");
    expect(pn.items.map((i) => i.debt.code).sort()).toEqual(["PN-001", "PN-009", "PN-010", "PN-011"]);
    expect(pn.balance).toBe(PN_BALANCE);
    expect(pn.monthly).toBe(PN_MONTHLY);
    expect(o.groups.some((g) => g.label === UNCATEGORIZED_LABEL)).toBe(false);
  });

  it("should compute every balance and total from the debts when the scenario is summarised", () => {
    const o = buildDebtOverview(scenario());
    expect(o.totalBalance).toBe(TOTAL_BALANCE);
    expect(o.totalMonthly).toBe(TOTAL_MONTHLY);
    expect(o.activeCount).toBe(8);
    const labelled = Object.fromEntries(o.groups.map((g) => [g.label, g.balance]));
    expect(labelled).toEqual({ PayNext: PN_BALANCE, SPayLater: SPL_BALANCE, สินเชื่อรถยนต์: 2 * CAR_BALANCE, "กยศ.": STU_BALANCE });
  });

  it("should make group balances add up to the total and shares add up to 100% when debts are grouped", () => {
    const o = buildDebtOverview(scenario());
    expect(o.groups.reduce((a, g) => a + g.balance, 0)).toBe(o.totalBalance);
    expect(o.groups.reduce((a, g) => a + g.monthly, 0)).toBe(o.totalMonthly);
    expect(o.groups.reduce((a, g) => a + g.share, 0)).toBeCloseTo(100, 6);
    for (const g of o.groups) expect(g.share).toBeCloseTo((g.balance / o.totalBalance) * 100, 6);
  });

  it("should list groups by balance, largest first", () => {
    const balances = buildDebtOverview(scenario()).groups.map((g) => g.balance);
    expect(balances).toEqual([...balances].sort((a, b) => b - a));
  });

  it("should split short-term and long-term when cars and the student loan are not short term", () => {
    const o = buildDebtOverview(scenario());
    expect(o.byTerm.long).toEqual({ balance: 2 * CAR_BALANCE + STU_BALANCE, monthly: 2 * toSatang("5908") + toSatang("698"), count: 3 });
    expect(o.byTerm.short).toEqual({ balance: PN_BALANCE + SPL_BALANCE, monthly: PN_MONTHLY + SPL_BALANCE, count: 5 });
    expect(o.byTerm.long.balance + o.byTerm.short.balance).toBe(o.totalBalance);
    expect(o.groups.filter((g) => g.term === "long").map((g) => g.label).sort()).toEqual(["กยศ.", "สินเชื่อรถยนต์"].sort());
  });

  it("should give each car 43 installments of 5,908 and the student loan 333 of 698 when shown as items", () => {
    const o = buildDebtOverview(scenario());
    const items = o.groups.flatMap((g) => g.items);
    const car = items.find((i) => i.debt.code === "CAR-1")!;
    expect(car).toMatchObject({ balance: CAR_BALANCE, remainingInstallments: 43 });
    expect(items.find((i) => i.debt.code === "STU-1")).toMatchObject({ balance: STU_BALANCE, remainingInstallments: 333 });
    expect(formatTHB(CAR_BALANCE)).toBe("฿254,044.00");
  });

  it("should split the on-behalf car from the user's own burden when one car is flagged", () => {
    const o = buildDebtOverview(scenario());
    expect(o.onBehalf).toEqual({ balance: CAR_BALANCE, monthly: toSatang("5908"), count: 1 });
    expect(o.mine.count).toBe(7);
    expect(o.mine.monthly).toBe(TOTAL_MONTHLY - toSatang("5908"));
    expect(o.mine.balance + o.onBehalf.balance).toBe(o.totalBalance);
    expect(o.totalMonthly).toBe(o.mine.monthly + o.onBehalf.monthly);
  });

  it("should equal own monthly divided by income when the Debts card shows DTI", () => {
    const state = scenario();
    const o = buildDebtOverview(state);
    const income = monthSummary(state, MONTH).incomeSatang;
    expect(income).toBe(NET_SALARY);
    const html = renderToStaticMarkup(createElement(DebtSummary, { state, monthlyIncome: income }));
    const expectedDti = ((o.mine.monthly / income) * 100).toFixed(1);
    expect(html).toContain(`${expectedDti}%`);
    // with the flagged car counted too it would be higher: prove it is not
    expect(((o.totalMonthly / income) * 100).toFixed(1)).not.toBe(expectedDti);
    expect(html).toContain("(ไม่รวมที่จ่ายแทน)");
  });

  it("should match the Overview dtiPct when the month is the same", () => {
    const state = scenario();
    const o = buildDebtOverview(state);
    const income = monthSummary(state, MONTH).incomeSatang;
    const overviewDti = computeKpis(state, MONTH).dtiPct;
    expect(overviewDti).toBeCloseTo((o.mine.monthly / income) * 100, 1);
    expect(monthSummary(state, MONTH).ownDebtBurdenSatang).toBe(o.mine.monthly);
  });

  it("should still count the flagged debt in cash out and burden but reimburse it in available cash when DTI excludes it", () => {
    const flagged = scenario();
    const unflagged: AppState = { ...flagged, debts: flagged.debts.map((d) => ({ ...d, paidOnBehalf: false })) };
    const a = monthSummary(flagged, MONTH);
    const b = monthSummary(unflagged, MONTH);
    expect(a.debtBurdenSatang).toBe(TOTAL_MONTHLY);
    expect(a.debtBurdenSatang).toBe(totalDebtOutflow(flagged, MONTH));
    const { ownDebtBurdenSatang: ownA, reimbursementSatang: reimbA, availableSatang: availA, plannedFreeSatang: freeA, ...restA } = a;
    const { ownDebtBurdenSatang: ownB, reimbursementSatang: reimbB, availableSatang: availB, plannedFreeSatang: freeB, ...restB } = b;
    expect(restA).toEqual(restB);
    expect(ownB - ownA).toBe(toSatang("5908"));
    expect(reimbA).toBe(toSatang("5908"));
    expect(reimbB).toBe(0);
    expect(availA - availB).toBe(toSatang("5908"));
    expect(freeA - freeB).toBe(toSatang("5908"));
    expect(computeKpis(flagged, MONTH).available - computeKpis(unflagged, MONTH).available).toBe(toSatang("5908"));
    expect(computeKpis(flagged, MONTH).dtiPct).toBeLessThan(computeKpis(unflagged, MONTH).dtiPct);
    expect(computeKpis(flagged, MONTH).debtBurden).toBe(computeKpis(unflagged, MONTH).debtBurden);
  });

  it("should leave the total balance and short-term debt KPIs unchanged when the flag flips", () => {
    const flagged = scenario();
    const unflagged: AppState = { ...flagged, debts: flagged.debts.map((d) => ({ ...d, paidOnBehalf: false })) };
    const a = computeKpis(flagged, MONTH);
    const b = computeKpis(unflagged, MONTH);
    expect(a.totalDebt).toBe(b.totalDebt);
    expect(a.shortTermDebt).toBe(b.shortTermDebt);
    expect(a.totalDebt).toBe(TOTAL_BALANCE);
  });

  it("should show the on-behalf row with the DTI note, the term chips and the group cards when rendered", () => {
    const state = scenario();
    const html = renderToStaticMarkup(createElement(DebtSummary, { state, monthlyIncome: NET_SALARY }));
    expect(html).toContain("จ่ายแทนคนอื่น");
    expect(html).toContain("ไม่นับใน DTI");
    expect(html).toContain("1 รายการ · ฿5,908.00/เดือน");
    expect(html).toContain("หนี้ระยะสั้น");
    expect(html).toContain("หนี้ระยะยาว");
    expect(html).toContain(formatTHB(TOTAL_BALANCE));
    expect(html).toContain("8 รายการ");
    expect(html).toContain("4 รายการที่ผ่อนอยู่");
  });

  it("should not render the on-behalf row or the hint suffix when no debt is flagged", () => {
    const state = scenario();
    const clean: AppState = { ...state, debts: state.debts.map((d) => ({ ...d, paidOnBehalf: false })) };
    const html = renderToStaticMarkup(createElement(DebtSummary, { state: clean, monthlyIncome: NET_SALARY }));
    expect(html).not.toContain("จ่ายแทนคนอื่น");
    expect(html).not.toContain("ไม่นับใน DTI");
    expect(html).not.toContain("ไม่รวมที่จ่ายแทน");
  });

  it("should show a dash and the no-income hint when the month has no income", () => {
    const html = renderToStaticMarkup(createElement(DebtSummary, { state: scenario(), monthlyIncome: 0 }));
    expect(html).toContain("ยังไม่มีรายได้เดือนนี้");
    expect(buildDebtOverview(scenario()).mine.monthly).toBeGreaterThan(0);
  });

  it("should render nothing when there are no active debts", () => {
    const state = scenario();
    const html = renderToStaticMarkup(createElement(DebtSummary, { state: { ...state, debts: [] }, monthlyIncome: NET_SALARY }));
    expect(html).toBe("");
  });
});

describe("tester: provider resolution", () => {
  it.each([
    [{ provider: "", group: "other", code: "PN-011" }, "PayNext"],
    [{ provider: "-", group: "other", code: "pn-011" }, "PayNext"],
    [{ provider: " – ", group: "other", code: "PN-1" }, "PayNext"],
    [{ provider: "—", group: "other", code: "SP-1" }, "SPayLater"],
    [{ provider: "−", group: "other", code: "SPL-CPU" }, "SPayLater"],
    [{ provider: "", group: "phone", code: "X-1" }, "โทรศัพท์"],
    [{ provider: "", group: "paynext", code: "ZZ-1" }, "PayNext"],
    [{ provider: "paynext", group: "other", code: "X" }, "PayNext"],
    [{ provider: "  PAYNEXT  ", group: "other", code: "X" }, "PayNext"],
    [{ provider: "SPAYLATER", group: "other", code: "X" }, "SPayLater"],
    [{ provider: "ธนาคารกรุงไทย", group: "paynext", code: "PN-1" }, "ธนาคารกรุงไทย"],
    [{ provider: "", group: "other", code: "XYZ-1" }, null],
    [{ provider: "-", group: "other", code: "" }, null],
    [{ provider: "", group: "other", code: "PNX-1" }, null],
  ] as const)("should resolve %j to %s", (input, expected) => {
    expect(providerOf(input)).toBe(expected);
  });

  it("should use the canonical PayNext label whatever order the debts come in", () => {
    const a = debt({ code: "PN-100", provider: "paynext", monthlyPaymentSatang: 10000, remainingInstallments: 2 });
    const b = debt({ code: "PN-101", provider: "", monthlyPaymentSatang: 20000, remainingInstallments: 2 });
    const c = debt({ code: "PN-102", provider: "PAYNEXT", monthlyPaymentSatang: 30000, remainingInstallments: 2 });
    for (const order of [[a, b, c], [c, b, a], [b, a, c], [b, c, a]]) {
      const o = buildDebtOverview({ debts: order, payments: [] });
      expect(o.groups).toHaveLength(1);
      expect(o.groups[0].label).toBe("PayNext");
      expect(o.groups[0].items).toHaveLength(3);
    }
  });

  it("should group truly unresolved debts under the uncategorized label and keep them out of PayNext", () => {
    const o = buildDebtOverview({
      debts: [
        debt({ code: "XYZ-1", provider: "-", monthlyPaymentSatang: 10000, remainingInstallments: 2 }),
        debt({ code: "ABC-2", provider: "", monthlyPaymentSatang: 20000, remainingInstallments: 2 }),
        debt({ code: "PN-1", provider: "", monthlyPaymentSatang: 30000, remainingInstallments: 2 }),
      ],
      payments: [],
    });
    const un = o.groups.find((g) => g.label === UNCATEGORIZED_LABEL)!;
    expect(UNCATEGORIZED_LABEL).toBe("ยังไม่ระบุหมวดหมู่");
    expect(un.items.map((i) => i.debt.code).sort()).toEqual(["ABC-2", "XYZ-1"]);
    expect(o.groups.find((g) => g.label === "PayNext")!.items).toHaveLength(1);
  });

  it("should keep a long-term and a short-term PayNext group apart when the flag differs", () => {
    const o = buildDebtOverview({
      debts: [
        debt({ code: "PN-1", provider: "", monthlyPaymentSatang: 10000, remainingInstallments: 2 }),
        debt({ code: "PN-2", provider: "PayNext", monthlyPaymentSatang: 10000, remainingInstallments: 2, shortTerm: false }),
      ],
      payments: [],
    });
    expect(o.groups.map((g) => [g.label, g.term]).sort()).toEqual([["PayNext", "long"], ["PayNext", "short"]]);
  });
});

describe("tester: paid-off debts disappear", () => {
  it("should drop a blank-provider debt from its group and the totals when it is closed over LINE", () => {
    const state = scenario();
    const closed = run(state, "ปิด PN-011");
    expect(closed.ok).toBe(true);
    const o = buildDebtOverview(closed.state);
    const pn = o.groups.find((g) => g.label === "PayNext")!;
    expect(pn.items.map((i) => i.debt.code).sort()).toEqual(["PN-001", "PN-009", "PN-010"]);
    expect(o.activeCount).toBe(7);
    expect(o.totalBalance).toBe(TOTAL_BALANCE - toSatang("1063.00") * 5);
  });

  it("should remove the on-behalf row when the flagged debt is closed", () => {
    const closed = run(scenario(), "ปิด CAR-2");
    expect(closed.ok).toBe(true);
    const o = buildDebtOverview(closed.state);
    expect(o.onBehalf).toEqual({ balance: 0, monthly: 0, count: 0 });
    const html = renderToStaticMarkup(createElement(DebtSummary, { state: closed.state, monthlyIncome: NET_SALARY }));
    expect(html).not.toContain("จ่ายแทนคนอื่น");
    expect(html).not.toContain("ไม่รวมที่จ่ายแทน");
  });

  it("should drop the whole group when every debt of it is closed", () => {
    let state = scenario();
    for (const code of ["SPL-CPU"]) state = run(state, `ปิด ${code}`).state;
    expect(buildDebtOverview(state).groups.some((g) => g.label === "SPayLater")).toBe(false);
  });

  it("should not count a debt with no installments left when it is listed", () => {
    const state = scenario();
    const spent = { ...state, debts: [...state.debts, debt({ code: "PN-777", provider: "", monthlyPaymentSatang: 99999, remainingInstallments: 0 })] };
    const o = buildDebtOverview(spent);
    expect(o.activeCount).toBe(8);
    expect(o.totalBalance).toBe(TOTAL_BALANCE);
  });

  it("should leave only zero rows and render nothing when every debt is paid off", () => {
    let state = scenario();
    for (const d of state.debts) state = run(state, `ปิด ${d.code}`).state;
    const o = buildDebtOverview(state);
    expect(o.groups).toHaveLength(0);
    expect(o.totalBalance).toBe(0);
    expect(renderToStaticMarkup(createElement(DebtSummary, { state, monthlyIncome: NET_SALARY }))).toBe("");
  });

  it("should keep own DTI unchanged when the flagged debt is paid off or its installment is paid, and the cash out still reflects it", () => {
    const state = scenario();
    const own = monthSummary(state, MONTH).ownDebtBurdenSatang;
    const paidInstallment = monthSummary(run(state, "จ่าย CAR-2").state, MONTH);
    expect(paidInstallment.ownDebtBurdenSatang).toBe(own);
    expect(paidInstallment.debtPaidSatang).toBe(toSatang("5908"));
    const closedFlagged = monthSummary(run(state, "ปิด CAR-2").state, MONTH);
    expect(closedFlagged.ownDebtBurdenSatang).toBe(own);
    expect(closedFlagged.debtPaidSatang).toBe(CAR_BALANCE);
    expect(closedFlagged.debtBurdenSatang).toBeGreaterThan(monthSummary(state, MONTH).debtBurdenSatang);
  });

  it("should keep own DTI unchanged when an own installment is paid on time", () => {
    const state = scenario();
    expect(computeKpis(run(state, "จ่าย STU-1").state, MONTH).dtiPct).toBe(computeKpis(state, MONTH).dtiPct);
  });
});

describe("tester: LINE จ่าย <provider> <total> with blank-provider debts", () => {
  const paid = (state: AppState) => activePayments(state.payments).map((p) => state.debts.find((d) => d.id === p.debtId)!.code).sort();

  it("should pay the blank-provider PN- debts and the explicit PayNext debt together when the total is the PayNext month", () => {
    const state = scenario();
    const result = run(state, `จ่าย PayNext ${(PN_MONTHLY / 100).toFixed(2)}`);
    expect(result.ok).toBe(true);
    expect(paid(result.state)).toEqual(["PN-001", "PN-009", "PN-010", "PN-011"]);
    expect(buildDebtOverview(result.state).groups.find((g) => g.label === "PayNext")!.items.every((i) => i.remainingInstallments === 4 || i.remainingInstallments === 3)).toBe(true);
  });

  it("should pay only the matching blank-provider subset when the total matches PN-009 plus PN-010", () => {
    const result = run(scenario(), "จ่าย PayNext 1,052.31");
    expect(result.ok).toBe(true);
    expect(paid(result.state)).toEqual(["PN-009", "PN-010"]);
  });

  it("should not touch the cars, student loan or SPayLater when paying PayNext", () => {
    const result = run(scenario(), `จ่าย paynext ${(PN_MONTHLY / 100).toFixed(2)} บาท`);
    for (const code of ["CAR-1", "CAR-2", "STU-1", "SPL-CPU"]) {
      expect(activePayments(result.state.payments, byCode(result.state, code).id)).toHaveLength(0);
    }
  });

  it("should change nothing when the total matches no subset of the PayNext debts", () => {
    const state = scenario();
    const result = run(state, "จ่าย PayNext 999.99");
    expect(result.ok).toBe(false);
    expect(result.state.payments).toEqual(state.payments);
  });

  it("should pay a blank-provider debt by its code", () => {
    const result = run(scenario(), "จ่าย PN-009");
    expect(result.ok).toBe(true);
    expect(paid(result.state)).toEqual(["PN-009"]);
  });

  it("should pay only the flagged debt the user names when paying the on-behalf car by code", () => {
    const result = run(scenario(), "จ่าย CAR-2");
    expect(result.ok).toBe(true);
    expect(paid(result.state)).toEqual(["CAR-2"]);
    expect(buildDebtOverview(result.state).onBehalf.count).toBe(1);
  });
});

describe("tester: flag persistence and migration", () => {
  it("should keep the flag on the right debts when the scenario goes through export and import", () => {
    const state = scenario();
    expect(validateState(state)).toEqual({ ok: true, state });
    const imported = parseImport(exportJson(state));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.state.debts.filter((d) => d.paidOnBehalf).map((d) => d.code)).toEqual(["CAR-2"]);
    expect(buildDebtOverview(imported.state)).toEqual(buildDebtOverview(state));
  });

  it("should reject an import whose paidOnBehalf is not a boolean", () => {
    const state = scenario();
    const broken = { app: "fintrack", version: 1, state: { ...state, debts: state.debts.map((d) => ({ ...d, paidOnBehalf: "yes" })) } };
    expect(parseImport(JSON.stringify(broken)).ok).toBe(false);
  });

  const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261124000900_debts_paid_on_behalf.sql"), "utf8");
  const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").toLowerCase();

  it("should contain exactly one alter table statement that adds paid_on_behalf idempotently", () => {
    expect(code.match(/alter\s+table/g)).toHaveLength(1);
    expect(code.match(/paid_on_behalf/g)).toHaveLength(1);
    expect(code).toMatch(/alter\s+table\s+public\.debts\s+add\s+column\s+if\s+not\s+exists\s+paid_on_behalf\s+boolean\s+not\s+null\s+default\s+false\s*;/);
  });

  it("should not drop, rename, truncate, delete or rewrite data when the migration runs", () => {
    expect(code).not.toMatch(/\b(drop|rename|truncate|delete|update|insert)\b/);
  });
});
