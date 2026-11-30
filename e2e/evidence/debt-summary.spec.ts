import { type Page } from "@playwright/test";
import { computeKpis } from "@/features/finance/domain/cashflow";
import { formatTHB, toSatang } from "@/features/finance/domain/money";
import type { AppState, Debt } from "@/features/finance/domain/types";
import { applyLineCommand, parseLineMessage } from "@/features/line/commands";
import { createNov2026State } from "../../tests/fixtures/nov-2026";
import { E2E_NOW } from "../helpers";
import { expect, go, shot, storedState, test } from "./support";

const FLOW = "debt-summary";
const MONTH = "2026-11";
const NET_SALARY = toSatang("45000");

let seq = 0;
function debt(over: Partial<Debt> & Pick<Debt, "code" | "name" | "monthlyPaymentSatang" | "remainingInstallments">): Debt {
  const proto = createNov2026State(new Date("2026-11-24T00:00:00Z")).debts[0];
  return {
    ...proto, id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, provider: "-", group: "other", totalInstallments: null, firstDueMonth: MONTH,
    dueDay: null, aprPercent: null, allowPartial: false, shortTerm: true, paidOnBehalf: false, ...over,
  };
}

/** The owner's scenario: two long-term cars (one paid for someone else), a student loan, three blank-provider PayNext debts, an explicit PayNext debt and SPayLater. */
function scenario(): AppState {
  const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
  const debts = [
    debt({ code: "CAR-1", name: "รถยนต์ของฉัน", provider: "สินเชื่อรถยนต์", monthlyPaymentSatang: toSatang("5908"), remainingInstallments: 43, shortTerm: false }),
    debt({ code: "CAR-2", name: "รถยนต์ให้พ่อ", provider: "สินเชื่อรถยนต์", monthlyPaymentSatang: toSatang("5908"), remainingInstallments: 43, shortTerm: false, paidOnBehalf: true }),
    debt({ code: "STU-1", name: "กยศ.", provider: "กยศ.", monthlyPaymentSatang: toSatang("698"), remainingInstallments: 333, shortTerm: false }),
    debt({ code: "PN-009", name: "PayNext PN-009", monthlyPaymentSatang: toSatang("526.31"), remainingInstallments: 4 }),
    debt({ code: "PN-010", name: "PayNext PN-010", provider: "", monthlyPaymentSatang: toSatang("526.00"), remainingInstallments: 4 }),
    debt({ code: "PN-011", name: "PayNext PN-011", monthlyPaymentSatang: toSatang("1063.00"), remainingInstallments: 5 }),
    debt({ code: "PN-001", name: "PayNext PN-001", provider: "PayNext", group: "paynext", monthlyPaymentSatang: toSatang("1063"), remainingInstallments: 5 }),
    debt({ code: "SPL-CPU", name: "CPU", provider: "SPayLater", group: "spaylater", monthlyPaymentSatang: toSatang("2251.57"), remainingInstallments: 1 }),
  ];
  return { ...base, settings: { ...base.settings, netSalarySatang: NET_SALARY, extraIncomeMonthlySatang: 0 }, debts };
}

const PN_BALANCE = toSatang("526.31") * 4 + toSatang("526.00") * 4 + toSatang("1063.00") * 5 + toSatang("1063") * 5;
const CAR_BALANCE = toSatang("5908") * 43;
const STU_BALANCE = toSatang("698") * 333;
const SPL_BALANCE = toSatang("2251.57");
const TOTAL_BALANCE = PN_BALANCE + 2 * CAR_BALANCE + STU_BALANCE + SPL_BALANCE;
const SHORT_MONTHLY = toSatang("526.31") + toSatang("526.00") + toSatang("1063.00") + toSatang("1063") + SPL_BALANCE;
const LONG_MONTHLY = 2 * toSatang("5908") + toSatang("698");
const TOTAL_MONTHLY = SHORT_MONTHLY + LONG_MONTHLY;
const OWN_MONTHLY = TOTAL_MONTHLY - toSatang("5908");
const OWN_DTI = ((OWN_MONTHLY / NET_SALARY) * 100).toFixed(1);

/** Starts the app on a stored state; the real clock is frozen to the same "now" as every other spec. */
async function seed(page: Page, state: AppState, path: string) {
  await page.context().clock.setFixedTime(E2E_NOW);
  const payload = JSON.stringify({ state: { state }, version: 1 });
  await page.addInitScript(
    ([key, value]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    },
    ["fintrack:v1", payload] as const,
  );
  await page.goto(path);
  await expect(page.getByTestId("month-label")).toBeVisible();
}

async function noHorizontalOverflow(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, `scrollWidth ${scroll} must not exceed viewport ${client}`).toBeLessThanOrEqual(client);
}

const summaryOf = (page: Page) => page.getByRole("region", { name: "สรุปหนี้ที่เหลือ" });
const groupButton = (page: Page, label: string) => summaryOf(page).getByRole("button", { name: new RegExp(`^${label}`) });

test("[M] debts summary card, chips, on-behalf row and merged PayNext group", async ({ page }) => {
  await seed(page, scenario(), "/debts");
  await go(page, "Debts");
  const summary = summaryOf(page);
  await expect(summary).toBeVisible();

  // Headline numbers.
  await expect(summary).toContainText("หนี้คงเหลือทั้งหมด");
  await expect(summary).toContainText(formatTHB(TOTAL_BALANCE));
  await expect(summary).toContainText("ค่างวดรวมต่อเดือน");
  await expect(summary).toContainText(formatTHB(TOTAL_MONTHLY));
  await expect(summary).toContainText("8 รายการ");
  // DTI counts the user's own monthly only (income 45,000), and the hint says the on-behalf debt is left out.
  await expect(summary).toContainText("หนี้ต่อรายได้ (DTI)");
  await expect(summary).toContainText(`${OWN_DTI}%`);
  await expect(summary).not.toContainText(`${((TOTAL_MONTHLY / NET_SALARY) * 100).toFixed(1)}%`);
  await expect(summary).toContainText("ค่างวดรวม ÷ รายได้เดือนนี้ (ไม่รวมที่จ่ายแทน)");

  // Short/long-term chips.
  await expect(summary).toContainText("หนี้ระยะสั้น");
  await expect(summary).toContainText(`5 รายการ · ${formatTHB(SHORT_MONTHLY)}/เดือน`);
  await expect(summary).toContainText(formatTHB(PN_BALANCE + SPL_BALANCE));
  await expect(summary).toContainText("หนี้ระยะยาว (รถ, กยศ. ฯลฯ)");
  await expect(summary).toContainText(`3 รายการ · ${formatTHB(LONG_MONTHLY)}/เดือน`);
  await expect(summary).toContainText(formatTHB(2 * CAR_BALANCE + STU_BALANCE));

  // On-behalf row with its note.
  const onBehalf = summary.locator("div.rounded-lg").filter({ hasText: "จ่ายแทนคนอื่น" });
  await expect(onBehalf).toHaveCount(1);
  await expect(onBehalf).toContainText("ไม่นับใน DTI");
  await expect(onBehalf).toContainText(`1 รายการ · ${formatTHB(toSatang("5908"))}/เดือน`);
  await expect(onBehalf).toContainText(formatTHB(CAR_BALANCE));
  await shot(page, FLOW, "01-summary-card");
  await noHorizontalOverflow(page);

  // Merged PayNext: one card with 4 debts incl. the three blank-provider ones; no uncategorized group.
  await expect(summary).not.toContainText("ยังไม่ระบุหมวดหมู่");
  await expect(summary.getByRole("button", { name: /^PayNext/ })).toHaveCount(1);
  const paynext = groupButton(page, "PayNext");
  await expect(paynext).toContainText("4 รายการที่ผ่อนอยู่");
  await expect(paynext).toContainText(formatTHB(PN_BALANCE));
  await expect(paynext).toHaveAttribute("aria-expanded", "false");
  await paynext.click();
  await expect(paynext).toHaveAttribute("aria-expanded", "true");
  const panel = summary.locator(`#${await paynext.getAttribute("aria-controls")}`);
  for (const code of ["PN-001", "PN-009", "PN-010", "PN-011"]) await expect(panel).toContainText(code);
  await expect(panel.locator("li")).toHaveCount(4);
  await expect(panel).not.toContainText("จ่ายแทน");

  // The flagged car carries the badge; the other car does not.
  const cars = groupButton(page, "สินเชื่อรถยนต์");
  await expect(cars).toContainText("2 รายการที่ผ่อนอยู่");
  await cars.click();
  const carPanel = summary.locator(`#${await cars.getAttribute("aria-controls")}`);
  await expect(carPanel.locator("li").filter({ hasText: "CAR-2" }).getByText("จ่ายแทน", { exact: true })).toBeVisible();
  await expect(carPanel.locator("li").filter({ hasText: "CAR-1" }).getByText("จ่ายแทน", { exact: true })).toHaveCount(0);
  await expect(carPanel.locator("li").filter({ hasText: "CAR-1" })).toContainText("เหลือ 43 งวด");
  await shot(page, FLOW, "02-paynext-and-cars-expanded");
  await noHorizontalOverflow(page);

  // Section headings split the groups by term.
  await expect(summary.getByRole("heading", { name: "หนี้ระยะสั้น" })).toBeVisible();
  await expect(summary.getByRole("heading", { name: "หนี้ระยะยาว (รถ, กยศ. ฯลฯ)" })).toBeVisible();
  await expect(groupButton(page, "กยศ.")).toContainText("1 รายการที่ผ่อนอยู่");
});

test("[M] debt modal: the on-behalf checkbox saves and stays checked when reopened", async ({ page }) => {
  const state = scenario();
  state.debts = state.debts.map((d) => ({ ...d, paidOnBehalf: false }));
  await seed(page, state, "/debts");
  await go(page, "Debts");
  await expect(summaryOf(page)).not.toContainText("จ่ายแทนคนอื่น");
  await expect(summaryOf(page)).toContainText("ค่างวดรวม ÷ รายได้เดือนนี้");
  await expect(summaryOf(page)).not.toContainText("(ไม่รวมที่จ่ายแทน)");

  const carCard = page.getByText("CAR-1 · สินเชื่อรถยนต์").locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await carCard.getByRole("button", { name: "แก้ไขหนี้" }).click();
  const modal = page.getByRole("dialog", { name: "แก้ไขหนี้" });
  const checkbox = modal.getByRole("checkbox", { name: "จ่ายแทนคนอื่น (มีคนโอนคืนให้เต็มจำนวน)" });
  await expect(checkbox).toBeVisible();
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  await shot(page, FLOW, "03-modal-checkbox-checked");
  await modal.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(modal).toBeHidden();

  expect((await storedState(page)).debts.find((d: Debt) => d.code === "CAR-1").paidOnBehalf).toBe(true);
  await expect(summaryOf(page)).toContainText("จ่ายแทนคนอื่น");
  await expect(summaryOf(page)).toContainText("ไม่นับใน DTI");
  await expect(summaryOf(page)).toContainText("(ไม่รวมที่จ่ายแทน)");
  const flaggedDti = (((TOTAL_MONTHLY - toSatang("5908")) / NET_SALARY) * 100).toFixed(1);
  await expect(summaryOf(page)).toContainText(`${flaggedDti}%`);

  // Reopen after a full reload: still checked; untick and save: back to unflagged.
  await page.reload();
  await expect(page.getByTestId("month-label")).toBeVisible();
  await carCard.getByRole("button", { name: "แก้ไขหนี้" }).click();
  await expect(modal.getByRole("checkbox", { name: "จ่ายแทนคนอื่น (มีคนโอนคืนให้เต็มจำนวน)" })).toBeChecked();
  await shot(page, FLOW, "04-modal-reopened-still-checked");
  await modal.getByRole("checkbox", { name: "จ่ายแทนคนอื่น (มีคนโอนคืนให้เต็มจำนวน)" }).uncheck();
  await modal.getByRole("button", { name: "บันทึก", exact: true }).click();
  await expect(modal).toBeHidden();
  expect((await storedState(page)).debts.find((d: Debt) => d.code === "CAR-1").paidOnBehalf).toBe(false);
  await expect(summaryOf(page)).not.toContainText("จ่ายแทนคนอื่น");

  // A debt added through the form defaults to unchecked.
  await page.getByRole("button", { name: "เพิ่มหนี้", exact: true }).click();
  const add = page.getByRole("dialog", { name: "เพิ่มหนี้" });
  await expect(add.getByRole("checkbox", { name: "จ่ายแทนคนอื่น (มีคนโอนคืนให้เต็มจำนวน)" })).not.toBeChecked();
  await add.getByRole("button", { name: "ยกเลิก", exact: true }).click();
  await noHorizontalOverflow(page);
});

test("[M] overview DTI excludes the flagged debt and equals the Debts card", async ({ page }) => {
  const state = scenario();
  await seed(page, state, "/");
  const kpis = computeKpis(state, MONTH);
  expect(Number(OWN_DTI)).toBeCloseTo(kpis.dtiPct, 1);

  const kpi = page.getByText("Debt-to-Income", { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await expect(kpi).toContainText(`${OWN_DTI}%`);
  // The debt burden KPI (cash out) still includes the flagged car.
  const burden = page.getByText("ภาระผ่อนหนี้เดือนนี้", { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await expect(burden).toContainText(formatTHB(TOTAL_MONTHLY));
  const debtTotal = page.getByText("หนี้คงเหลือทั้งหมด", { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
  await expect(debtTotal).toContainText(formatTHB(TOTAL_BALANCE));
  await shot(page, FLOW, "05-overview-dti-kpi");
  await noHorizontalOverflow(page);

  // The same figure on the Debts card.
  await go(page, "Debts");
  await expect(summaryOf(page)).toContainText(`${OWN_DTI}%`);
});

test("[M] a LINE-created transaction shows in the list and TrueWallet is in the payment-method dropdown", async ({ page }) => {
  // Created by the real domain function the webhook uses, not hand-written.
  const state = scenario();
  const reply = applyLineCommand(state, parseLineMessage("ใช้ เมื่อวาน เซเว่น 109 ซื้อน้ำ"), "2026-11-24T10:00");
  expect(reply.ok).toBe(true);
  expect(reply.reply).toContain("บันทึกรายจ่ายแล้ว: ค่าอาหาร ฿109.00 วันที่ 23/11/2026 (เมื่อวาน)");
  await seed(page, reply.state, "/transactions");
  await go(page, "Transactions");

  const row = page.locator("li").filter({ hasText: "ค่าอาหาร" }).filter({ hasText: "TrueWallet" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("ซื้อน้ำ");
  await expect(row).toContainText("23/11/2026");
  await expect(row).toContainText("-฿109.00");
  await shot(page, FLOW, "06-transactions-line-row");

  await row.getByRole("button", { name: "แก้ไข" }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByLabel("ช่องทางชำระเงิน") });
  const method = dialog.getByLabel("ช่องทางชำระเงิน");
  await expect(method).toHaveValue("TrueWallet");
  const options = await method.locator("option").allTextContents();
  expect(options).toEqual(["เงินสด", "โอนเงิน", "บัตรเครดิต", "PromptPay", "SPayLater", "อื่น ๆ", "TrueWallet"]);
  await shot(page, FLOW, "07-payment-method-dropdown-truewallet");
  await noHorizontalOverflow(page);
  expect((await storedState(page)).transactions[0]).toMatchObject({ source: "line", paymentMethod: "TrueWallet", amountSatang: 10900 });
});
