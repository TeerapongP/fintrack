import { toSatang } from "@/features/finance/domain/money";
import { totalDebtBalance } from "@/features/finance/domain/schedule";
import type { AppState, Debt, DebtGroup, Goal } from "@/features/finance/domain/types";

const START = "2026-11";

type DebtSeed = {
  code: string;
  name: string;
  provider: string;
  group: DebtGroup;
  monthly: string;
  remaining: number;
  total?: number;
  allowPartial?: boolean;
};

const DEBT_SEEDS: DebtSeed[] = [
  { code: "PN-001", name: "PayNext PN-001", provider: "PayNext", group: "paynext", monthly: "1063", remaining: 5 },
  { code: "PN-002", name: "PayNext PN-002", provider: "PayNext", group: "paynext", monthly: "1063", remaining: 5 },
  { code: "PN-003", name: "PayNext PN-003", provider: "PayNext", group: "paynext", monthly: "837", remaining: 4 },
  { code: "PN-004", name: "PayNext PN-004", provider: "PayNext", group: "paynext", monthly: "528", remaining: 4 },
  { code: "PN-005", name: "PayNext PN-005", provider: "PayNext", group: "paynext", monthly: "526.31", remaining: 4 },
  { code: "PN-006", name: "PayNext PN-006", provider: "PayNext", group: "paynext", monthly: "526.31", remaining: 4 },
  { code: "PN-007", name: "PayNext PN-007", provider: "PayNext", group: "paynext", monthly: "425.24", remaining: 5 },
  { code: "PN-008", name: "PayNext PN-008", provider: "PayNext", group: "paynext", monthly: "515", remaining: 2 },
  { code: "SPL-PS1", name: "PlayStation 1", provider: "SPayLater", group: "spaylater", monthly: "250", remaining: 1, allowPartial: true },
  { code: "SPL-PS2", name: "PlayStation 2", provider: "SPayLater", group: "spaylater", monthly: "252.90", remaining: 1, allowPartial: true },
  { code: "SPL-CPU", name: "CPU", provider: "SPayLater", group: "spaylater", monthly: "2251.57", remaining: 1, allowPartial: true },
  { code: "SPL-MB", name: "Mainboard", provider: "SPayLater", group: "spaylater", monthly: "465.45", remaining: 1, allowPartial: true },
  // "current installment k of n" and November unpaid → remaining = n - k + 1
  { code: "PH-NEW", name: "โทรศัพท์เครื่องใหม่", provider: "ผ่อนชำระ", group: "phone", monthly: "1487", remaining: 8, total: 10 },
  { code: "PH-OLD", name: "โทรศัพท์เครื่องเก่า", provider: "ผ่อนชำระ", group: "phone", monthly: "910", remaining: 2, total: 10 },
  { code: "HP-SONY", name: "หูฟัง Sony", provider: "ผ่อนชำระ", group: "headphones", monthly: "1331", remaining: 3, total: 6 },
  { code: "TRIP-1", name: "ค่าไปเที่ยว 1", provider: "ผ่อนชำระ", group: "trip", monthly: "771", remaining: 2, total: 3 },
  { code: "TRIP-2", name: "ค่าไปเที่ยว 2", provider: "ผ่อนชำระ", group: "trip", monthly: "700", remaining: 3, total: 3 },
];

/** The owner's personal Nov 2026 data. Test fixture only: it must never live under src/. */
export function createNov2026State(now: Date = new Date()): AppState {
  const createdAt = now.toISOString();
  const debts: Debt[] = DEBT_SEEDS.map((s) => ({
    id: crypto.randomUUID(),
    code: s.code,
    name: s.name,
    provider: s.provider,
    group: s.group,
    monthlyPaymentSatang: toSatang(s.monthly),
    remainingInstallments: s.remaining,
    totalInstallments: s.total ?? null,
    firstDueMonth: START,
    dueDay: null, // unknown: the user sets it
    aprPercent: null, // unknown: the user sets it
    allowPartial: s.allowPartial ?? false,
    shortTerm: true,
    paidOnBehalf: false,
    createdAt,
  }));

  const goals: Goal[] = [
    { name: "Emergency Fund Level 1", target: "10000", kind: "emergency_level" },
    { name: "Emergency Fund Level 2", target: "30000", kind: "emergency_level" },
    { name: "Emergency Fund Level 3", target: "100000", kind: "emergency_level" },
    { name: "Emergency Fund Level 4", target: "150000", kind: "emergency_level" },
    { name: "Debt-Free Goal (หนี้ระยะสั้นเหลือ 0 บาท)", target: "0", kind: "debt_free" },
  ].map((g, i) => ({
    id: crypto.randomUUID(),
    name: g.name,
    kind: g.kind as Goal["kind"],
    targetSatang: toSatang(g.target),
    sortOrder: i,
  }));

  return {
    settings: {
      grossSalarySatang: toSatang("43000"),
      netSalarySatang: toSatang("39115.75"),
      pvdMonthlySatang: toSatang("2150"),
      openingSavingsSatang: 0,
      minReserveSatang: toSatang("10000"),
      extraIncomeMonthlySatang: 0,
      carFullPaymentSatang: toSatang("11816"),
      planStartMonth: START,
      salaryDay: null,
      savingsPlanDay: null,
      baselineDebtSatang: totalDebtBalance({ debts, payments: [] }, { shortTermOnly: true }),
      customCategories: [],
    },
    budgetItems: [
      { id: crypto.randomUUID(), name: "ค่าเช่าที่พัก", kind: "fixed", amountSatang: toSatang("6000"), categoryIds: ["rent"], dueDay: null },
      { id: crypto.randomUUID(), name: "ค่าผ่อนรถยนต์ (ส่วนที่รับผิดชอบ)", kind: "fixed", amountSatang: toSatang("5908"), categoryIds: ["car_payment"], dueDay: null },
      { id: crypto.randomUUID(), name: "ค่าน้ำมัน", kind: "fixed", amountSatang: 0, categoryIds: ["fuel"], dueDay: null },
      {
        id: crypto.randomUUID(),
        name: "งบใช้ชีวิต (งบประมาณ)",
        kind: "living",
        amountSatang: toSatang("7000"),
        categoryIds: ["food", "transport", "utilities", "internet", "shopping", "gaming", "entertainment", "travel", "other"],
        dueDay: null,
      },
    ],
    debts,
    payments: [],
    transactions: [],
    goals,
    receivables: [],
    receivableRepayments: [],
  };
}
