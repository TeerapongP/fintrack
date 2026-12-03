import type { MonthKey } from "./dates";
import type { Satang } from "./money";

export type DebtGroup = "paynext" | "spaylater" | "phone" | "headphones" | "trip" | "other";

export const DEBT_GROUPS: { id: DebtGroup; label: string }[] = [
  { id: "paynext", label: "PayNext" }, { id: "spaylater", label: "SPayLater" }, { id: "phone", label: "โทรศัพท์" },
  { id: "headphones", label: "หูฟัง" }, { id: "trip", label: "ค่าไปเที่ยว" }, { id: "other", label: "อื่น ๆ" },
];

export interface Debt {
  id: string;
  code: string;
  name: string;
  provider: string;
  group: DebtGroup;
  monthlyPaymentSatang: Satang;
  remainingInstallments: number;
  totalInstallments: number | null;
  firstDueMonth: MonthKey;
  dueDay: number | null;
  aprPercent: number | null;
  allowPartial: boolean;
  shortTerm: boolean;
  paidOnBehalf: boolean;
  createdAt: string;
}

export type PaymentKind = "installment" | "partial" | "payoff";

export interface DebtPayment {
  id: string;
  debtId: string;
  month: MonthKey;
  kind: PaymentKind;
  amountSatang: Satang;
  discountSatang: Satang;
  paidAt: string;
  note: string;
  voidedAt: string | null;
  source: "web" | "line";
}

export type BudgetKind = "fixed" | "living";

export interface BudgetItem {
  id: string;
  name: string;
  kind: BudgetKind;
  amountSatang: Satang;
  categoryIds: string[];
  dueDay: number | null;
}

export type TxType = "income" | "expense";
export type Recurrence = "none" | "weekly" | "monthly";

export interface Transaction {
  id: string;
  type: TxType;
  amountSatang: Satang;
  occurredAt: string;
  categoryId: string;
  paymentMethod: string;
  note: string;
  tags: string[];
  recurrence: Recurrence;
  recurrenceUntil: string | null;
  source: "web" | "line";
}

export interface Category {
  id: string;
  name: string;
  type: TxType | "both";
  custom?: boolean;
}

export type GoalKind = "emergency_level" | "debt_free" | "custom";

export interface Goal {
  id: string;
  name: string;
  kind: GoalKind;
  targetSatang: Satang;
  sortOrder: number;
}

export interface Settings {
  grossSalarySatang: Satang;
  netSalarySatang: Satang;
  pvdMonthlySatang: Satang;
  openingSavingsSatang: Satang;
  minReserveSatang: Satang;
  extraIncomeMonthlySatang: Satang;
  carFullPaymentSatang: Satang;
  planStartMonth: MonthKey;
  salaryDay: number | null;
  savingsPlanDay: number | null;
  baselineDebtSatang: Satang;
  customCategories: Category[];
}

export interface Receivable {
  id: string;
  person: string;
  description: string;
  principalSatang: Satang;
  lentOn: string;
  dueDate: string | null;
  createdAt: string;
}

export interface ReceivableRepayment {
  id: string;
  receivableId: string;
  amountSatang: Satang;
  receivedOn: string;
  note: string;
  voidedAt: string | null;
  source: "web" | "line";
}

export type AssetCategory =
  | "cash" | "deposit" | "money_market"
  | "equity_fund" | "retirement_fund" | "life_insurance" | "gold" | "crypto" | "investment_other"
  | "real_estate" | "vehicle" | "personal_other";

export interface AssetValuePoint {
  month: MonthKey;
  valueSatang: Satang;
}

export interface Asset {
  id: string;
  name: string;
  category: AssetCategory;
  valueSatang: Satang;
  note: string;
  history: AssetValuePoint[];
  createdAt: string;
  updatedAt: string;
}

export interface AppState {
  settings: Settings;
  budgetItems: BudgetItem[];
  debts: Debt[];
  payments: DebtPayment[];
  transactions: Transaction[];
  goals: Goal[];
  receivables: Receivable[];
  receivableRepayments: ReceivableRepayment[];
  assets: Asset[];
}

export type Collections = Exclude<keyof AppState, "settings">;
