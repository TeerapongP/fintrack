import { type Page } from "@playwright/test";
import { computeKpis } from "@/features/finance/domain/cashflow";
import { buildForecast } from "@/features/finance/domain/forecast";
import { formatTHB, toSatang } from "@/features/finance/domain/money";
import { runSimulation } from "@/features/finance/domain/simulator";
import type { AppState, Debt } from "@/features/finance/domain/types";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { E2E_NOW } from "../helpers";
import { expect, go, shot, storedState, test } from "./support";

const FLOW = "reimbursement";
const MONTH = "2026-11";
const NET_SALARY = toSatang("45000");
const CAR = toSatang("5908");
const LABEL = "จ่ายแทนคนอื่น (มีคนโอนคืนให้เต็มจำนวน)";
const HINT = "นับเป็นเงินที่ได้รับคืน (ไม่ใช่รายรับ) ไม่นับใน DTI ห้ามบันทึกเงินที่โอนคืนเป็นรายรับซ้ำ";
const COLUMN = "เงินที่ได้รับโอนคืน";
const CAPTION = "เงินเหลือรวมเงินที่ได้รับโอนคืน";
const SIM_NOTE = "รวมยอดปิดของรายการจ่ายแทน ซึ่งจะได้รับโอนคืนในเดือนเดียวกัน";

let seq = 0;
function debt(over: Partial<Debt> & Pick<Debt, "code" | "name" | "monthlyPaymentSatang" | "remainingInstallments">): Debt {
  const proto = createNov2026State(new Date("2026-11-24T00:00:00Z")).debts[0];
  return {
    ...proto, id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, provider: "-", group: "other", totalInstallments: null, firstDueMonth: MONTH,
    dueDay: null, aprPercent: null, allowPartial: false, shortTerm: true, paidOnBehalf: false, ...over,
  };
}

/** Net salary 45,000, a rent budget, two long-term cars 5,908 x 44 (CAR-2 paid for someone else), a student loan and PayNext debts. */
function scenario(opts: { flagged: boolean; carsShortTerm?: boolean }): AppState {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  const longTerm = !opts.carsShortTerm;
  const debts = [
    debt({ code: "CAR-1", name: "รถยนต์ของฉัน", provider: "สินเชื่อรถยนต์", monthlyPaymentSatang: CAR, remainingInstallments: 44, shortTerm: !longTerm }),
    debt({ code: "CAR-2", name: "รถยนต์ให้พ่อ", provider: "สินเชื่อรถยนต์", monthlyPaymentSatang: CAR, remainingInstallments: 44, shortTerm: !longTerm, paidOnBehalf: opts.flagged }),
    debt({ code: "STU-1", name: "กยศ.", provider: "กยศ.", monthlyPaymentSatang: toSatang("698"), remainingInstallments: 333, shortTerm: false }),
    debt({ code: "PN-001", name: "PayNext PN-001", provider: "PayNext", group: "paynext", monthlyPaymentSatang: toSatang("1063"), remainingInstallments: 5 }),
    debt({ code: "PN-002", name: "PayNext PN-002", provider: "PayNext", group: "paynext", monthlyPaymentSatang: toSatang("526.31"), remainingInstallments: 4 }),
  ];
  return {
    ...base,
    settings: { ...base.settings, netSalarySatang: NET_SALARY, extraIncomeMonthlySatang: 0, openingSavingsSatang: 0 },
    budgetItems: [{ id: "rent-item", name: "ค่าเช่าที่พัก", kind: "fixed", amountSatang: toSatang("6000"), categoryIds: ["rent"], dueDay: null }],
    debts,
    payments: [],
    transactions: [],
    goals: [],
  };
}

const payloadOf = (state: AppState) => JSON.stringify({ state: { state }, version: 1 });

/** Starts the app on a stored state; the real clock is frozen to the same "now" as every other spec. */
async function seed(page: Page, state: AppState, path: string) {
  await page.context().clock.setFixedTime(E2E_NOW);
  await page.addInitScript(
    ([key, value]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    },
    ["fintrack:v1", payloadOf(state)] as const,
  );
  await page.goto(path);
  await expect(page.getByTestId("month-label")).toBeVisible();
}

/** Swaps the stored state for another one and reloads (the init script only seeds an empty store). */
async function replaceState(page: Page, state: AppState) {
  await page.evaluate(([key, value]) => window.localStorage.setItem(key, value), ["fintrack:v1", payloadOf(state)] as const);
  await page.reload();
  await expect(page.getByTestId("month-label")).toBeVisible();
}

async function noHorizontalOverflow(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `scrollWidth ${scroll} must not exceed viewport ${client}`).toBeLessThanOrEqual(client);
}

const carCard = (page: Page, code: string) => page.getByText(`${code} · สินเชื่อรถยนต์`).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
const valueRow = (page: Page, label: string) => page.getByText(label, { exact: true }).locator('xpath=ancestor::div[contains(@class,"justify-between")][1]');

test("[M] debt form: new checkbox label and hint, tick, save, reopen stays ticked", async ({ page }) => {
  await seed(page, scenario({ flagged: false }), "/debts");
  await go(page, "Debts");

  await carCard(page, "CAR-2").getByRole("button", { name: "แก้ไขหนี้" }).click();
  const modal = page.getByRole("dialog", { name: "แก้ไขหนี้" });
  const checkbox = modal.getByRole("checkbox", { name: LABEL });
  await expect(checkbox).toBeVisible();
  await expect(checkbox).not.toBeChecked();
  await expect(modal.getByText(HINT, { exact: true })).toBeVisible();
  await expect(modal.getByText(LABEL, { exact: true })).toBeVisible();
  await shot(page, FLOW, "01-debt-modal-unchecked");

  await checkbox.check();
  await expect(checkbox).toBeChecked();
  await shot(page, FLOW, "02-debt-modal-checked");
  await modal.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(modal).toBeHidden();
  expect((await storedState(page)).debts.find((d: Debt) => d.code === "CAR-2").paidOnBehalf).toBe(true);
  expect((await storedState(page)).debts.find((d: Debt) => d.code === "CAR-1").paidOnBehalf).toBe(false);

  // Reopen straight away and after a full reload: still ticked.
  await carCard(page, "CAR-2").getByRole("button", { name: "แก้ไขหนี้" }).click();
  await expect(modal.getByRole("checkbox", { name: LABEL })).toBeChecked();
  await modal.getByRole("button", { name: "ยกเลิก", exact: true }).click();
  await page.reload();
  await expect(page.getByTestId("month-label")).toBeVisible();
  await carCard(page, "CAR-2").getByRole("button", { name: "แก้ไขหนี้" }).click();
  await expect(modal.getByRole("checkbox", { name: LABEL })).toBeChecked();
  await expect(modal.getByText(HINT, { exact: true })).toBeVisible();
  await shot(page, FLOW, "03-debt-modal-reopened-still-checked");
  await noHorizontalOverflow(page);
  await modal.getByRole("button", { name: "ยกเลิก", exact: true }).click();

  // The other car stays unticked; the add form defaults to unticked and shows the same label and hint.
  await carCard(page, "CAR-1").getByRole("button", { name: "แก้ไขหนี้" }).click();
  await expect(modal.getByRole("checkbox", { name: LABEL })).not.toBeChecked();
  await modal.getByRole("button", { name: "ยกเลิก", exact: true }).click();
  await page.getByRole("button", { name: "เพิ่มหนี้", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มหนี้" });
  await expect(add.getByRole("checkbox", { name: LABEL })).not.toBeChecked();
  await expect(add.getByText(HINT, { exact: true })).toBeVisible();
  await shot(page, FLOW, "04-add-debt-modal");
  await noHorizontalOverflow(page);
  await add.getByRole("button", { name: "ยกเลิก", exact: true }).click();

  // The tick reaches the other pages through the same store: planner now has the column.
  await go(page, "Planner");
  await expect(page.getByRole("columnheader", { name: COLUMN })).toBeVisible();
});

test("[M] planner shows the reimbursement column with 5,908 and hides it without a flagged debt", async ({ page }) => {
  const flagged = scenario({ flagged: true });
  await seed(page, flagged, "/planner");
  await go(page, "Planner");

  const header = page.locator("thead th");
  const names = (await header.allTextContents()).map((t) => t.trim());
  const col = names.indexOf(COLUMN);
  expect(col, `columns: ${names.join(" | ")}`).toBeGreaterThan(0);
  // Placed between total expense and remaining.
  expect(names[col - 1]).toBe("ค่าใช้จ่ายรวม");
  expect(names[col + 1]).toBe("เงินเหลือ");
  expect(names.filter((n) => n === COLUMN)).toHaveLength(1);

  const rows = page.locator("tbody tr");
  const forecast = buildForecast(flagged, { months: 36, currentMonth: MONTH });
  const remainingCol = names.indexOf("เงินเหลือ");
  for (const i of [0, 1, 2, 3, 12, 35]) {
    await expect(rows.nth(i).locator("td").nth(col - 1), `reimbursement cell ${i}`).toHaveText(formatTHB(CAR, { symbol: false }));
    await expect(rows.nth(i).locator("td").nth(remainingCol - 1), `remaining cell ${i}`).toHaveText(formatTHB(forecast[i].remaining, { symbol: false }));
  }
  // Remaining of the first month, worked out by hand: salary + reimbursement - rent - all debt installments.
  const burden = 2 * CAR + toSatang("698") + toSatang("1063") + toSatang("526.31");
  expect(forecast[0].remaining).toBe(NET_SALARY + CAR - toSatang("6000") - burden);
  // The footnote explains the column.
  await expect(page.getByText("คอลัมน์ “เงินที่ได้รับโอนคืน” คือเงินที่สมมติว่าได้รับคืนเท่าค่างวดของหนี้ที่ติ๊ก “จ่ายแทนคนอื่น” และรวมอยู่ใน “เงินเหลือ” แล้ว")).toBeVisible();
  await shot(page, FLOW, "05-planner-with-column");
  await noHorizontalOverflow(page);

  // A second seeded state without any flagged debt: no column, no footnote about it can mislead.
  await replaceState(page, scenario({ flagged: false }));
  await expect(page.locator("thead th").first()).toBeVisible();
  const plain = (await page.locator("thead th").allTextContents()).map((t) => t.trim());
  expect(plain).not.toContain(COLUMN);
  expect(plain).toContain("เงินเหลือ");
  expect(plain.length).toBe(names.length - 1);
  const plainForecast = buildForecast(scenario({ flagged: false }), { months: 36, currentMonth: MONTH });
  await expect(page.locator("tbody tr").nth(0).locator("td").nth(plain.indexOf("เงินเหลือ") - 1)).toHaveText(formatTHB(plainForecast[0].remaining, { symbol: false }));
  await shot(page, FLOW, "06-planner-without-flag");
  await noHorizontalOverflow(page);
});

test("[M] planner column also shows while a scenario is simulated", async ({ page }) => {
  await seed(page, scenario({ flagged: true }), "/planner");
  await go(page, "Planner");
  await page.getByLabel("เงินเดือนเพิ่ม/ลด ต่อเดือน (บาท, ติดลบได้)").fill("1000");
  await expect(page.getByText("กำลังจำลอง", { exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: COLUMN })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "เงินเหลือ (จำลอง)" })).toBeVisible();
  await shot(page, FLOW, "07-planner-scenario-active");
  await noHorizontalOverflow(page);
});

test("[M] overview shows the caption only when a debt is flagged and keeps DTI own-only", async ({ page }) => {
  const flagged = scenario({ flagged: true });
  await seed(page, flagged, "/");
  const cashFlowCard = page.getByText("Monthly Cash Flow", { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await expect(cashFlowCard).toBeVisible();
  await expect(cashFlowCard.getByText(CAPTION, { exact: true })).toBeVisible();
  await expect(page.getByText(CAPTION, { exact: true })).toHaveCount(1);

  // DTI is the own burden over the salary, not diluted by the reimbursement.
  const own = 1 * CAR + toSatang("698") + toSatang("1063") + toSatang("526.31");
  const dti = ((own / NET_SALARY) * 100).toFixed(1);
  expect(computeKpis(flagged, MONTH).dtiPct).toBe(Number(dti));
  const kpi = page.getByText("Debt-to-Income", { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await expect(kpi).toContainText(`${dti}%`);
  await shot(page, FLOW, "08-overview-with-caption");
  await noHorizontalOverflow(page);

  await replaceState(page, scenario({ flagged: false }));
  await expect(page.getByText("Monthly Cash Flow", { exact: true })).toBeVisible();
  await expect(page.getByText(CAPTION, { exact: true })).toHaveCount(0);
  await shot(page, FLOW, "09-overview-without-caption");
  await noHorizontalOverflow(page);
});

test("[M] simulator: closing the flagged car shows the note and no relief or gain", async ({ page }) => {
  // The simulator only lists short-term debts, so the cars are short-term in this seed.
  const state = scenario({ flagged: true, carsShortTerm: true });
  await seed(page, state, "/simulator");
  await go(page, "Simulator");

  await page.getByLabel("กลยุทธ์").selectOption({ label: "Custom" });
  await page.getByLabel("เงินก้อนที่มีสำหรับปิดหนี้ (บาท)").fill("400000");
  await page.getByLabel("เงินสำรองขั้นต่ำที่ต้องรักษา (บาท)").fill("0");

  const item = (code: string) => page.locator("li").filter({ hasText: code }).filter({ has: page.getByRole("checkbox", { name: "ปิด" }) });
  await expect(item("CAR-1")).toHaveCount(1);
  await expect(item("CAR-2")).toHaveCount(1);
  // Nothing closed yet: no note.
  await expect(page.getByText(SIM_NOTE, { exact: true })).toHaveCount(0);

  // Close only the flagged car.
  await item("CAR-2").getByRole("checkbox", { name: "ปิด" }).check();
  await expect(page.getByText(SIM_NOTE, { exact: true })).toBeVisible();
  await expect(valueRow(page, "จำนวนรายการที่ปิดได้")).toContainText("1 รายการ");
  await expect(valueRow(page, "เงินที่ต้องใช้ปิดหนี้")).toContainText(formatTHB(CAR * 44));
  await expect(valueRow(page, "ค่างวดที่ลดลงต่อเดือน")).toContainText(formatTHB(0));
  const closed = page.locator("li").filter({ hasText: "รถยนต์ให้พ่อ" }).filter({ hasText: "/เดือน" });
  await expect(closed).toContainText(`${formatTHB(CAR * 44)} · ลด ${formatTHB(0)}/เดือน`);
  await expect(valueRow(page, "ส่วนลดที่ยืนยันแล้ว")).toContainText("ไม่มี");

  // Savings: projection equals the baseline (gain 0), and equals what the domain says.
  const expected = runSimulation(state, {
    strategy: "custom", lumpSumSatang: toSatang("400000"), extraMonthlySatang: 0, reserveSatang: 0,
    candidateIds: state.debts.filter((d) => d.shortTerm).map((d) => d.id), customIds: [state.debts[1].id], discounts: {}, currentMonth: MONTH,
  });
  expect(expected.projectedSavingsSatang - expected.baselineSavingsSatang).toBe(0);
  const savings = valueRow(page, "เงินออมสะสมที่คาดการณ์ (36 เดือน)");
  await expect(savings).toContainText(`${formatTHB(expected.projectedSavingsSatang)} (เดิม ${formatTHB(expected.baselineSavingsSatang)})`);
  expect(formatTHB(expected.projectedSavingsSatang)).toBe(formatTHB(expected.baselineSavingsSatang));
  await shot(page, FLOW, "10-simulator-flagged-closed");
  await noHorizontalOverflow(page);

  // Closing the own car as well: relief counts only the own car, the note stays because a flagged debt is still in the result.
  await item("CAR-1").getByRole("checkbox", { name: "ปิด" }).check();
  await expect(valueRow(page, "จำนวนรายการที่ปิดได้")).toContainText("2 รายการ");
  await expect(valueRow(page, "ค่างวดที่ลดลงต่อเดือน")).toContainText(formatTHB(CAR));
  await expect(page.getByText(SIM_NOTE, { exact: true })).toBeVisible();
  await shot(page, FLOW, "11-simulator-mixed");

  // Own car only: the note disappears and the full relief shows.
  await item("CAR-2").getByRole("checkbox", { name: "ปิด" }).uncheck();
  await expect(valueRow(page, "จำนวนรายการที่ปิดได้")).toContainText("1 รายการ");
  await expect(page.getByText(SIM_NOTE, { exact: true })).toHaveCount(0);
  await expect(valueRow(page, "ค่างวดที่ลดลงต่อเดือน")).toContainText(formatTHB(CAR));
  await shot(page, FLOW, "12-simulator-own-only-no-note");
  await noHorizontalOverflow(page);
});

test("[M] simulator does not offer a long-term flagged car and the cash flow strategy skips a flagged short-term car", async ({ page }) => {
  await seed(page, scenario({ flagged: true }), "/simulator");
  await go(page, "Simulator");
  // Long-term cars (and the student loan) are not simulator candidates by design.
  await expect(page.locator("li").filter({ hasText: "CAR-2" })).toHaveCount(0);
  await expect(page.getByText(SIM_NOTE, { exact: true })).toHaveCount(0);
  await noHorizontalOverflow(page);

  await replaceState(page, scenario({ flagged: true, carsShortTerm: true }));
  await expect(page.getByLabel("กลยุทธ์")).toHaveValue("cashflow");
  await page.getByLabel("เงินก้อนที่มีสำหรับปิดหนี้ (บาท)").fill("400000");
  await page.getByLabel("เงินสำรองขั้นต่ำที่ต้องรักษา (บาท)").fill("0");
  // Cash flow maximises own relief: it closes the own car, never the flagged one.
  await expect(page.locator("li").filter({ hasText: "รถยนต์ให้พ่อ" }).filter({ hasText: "ลด " })).toHaveCount(0);
  await expect(page.locator("li").filter({ hasText: "รถยนต์ของฉัน" }).filter({ hasText: "ลด " })).toHaveCount(1);
  await expect(page.getByText(SIM_NOTE, { exact: true })).toHaveCount(0);
  await shot(page, FLOW, "13-simulator-cashflow-skips-flagged");
  await noHorizontalOverflow(page);
});
