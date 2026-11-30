import type { MonthKey } from "./dates";
import type { Satang } from "./money";

export type DebtGroup = "paynext" | "spaylater" | "phone" | "headphones" | "trip" | "other";

/** Debt types in form order, with their display labels. */
export const DEBT_GROUPS: { id: DebtGroup; label: string }[] = [
  { id: "paynext", label: "PayNext" }, { id: "spaylater", label: "SPayLater" }, { id: "phone", label: "โทรศัพท์" },
  { id: "headphones", label: "หูฟัง" }, { id: "trip", label: "ค่าไปเที่ยว" }, { id: "other", label: "อื่น ๆ" },
];

export interface Debt {
  id: string;
  /** Short code such as PN-001 (used by LINE commands). */
  code: string;
  name: string;
  provider: string;
  group: DebtGroup;
  /** Amount of one regular installment (already includes interest). */
  monthlyPaymentSatang: Satang;
  /** Installments left, counted from firstDueMonth (inclusive). */
  remainingInstallments: number;
  /** Total installments over the life of the debt (null = unknown). */
  totalInstallments: number | null;
  firstDueMonth: MonthKey;
  dueDay: number | null;
  /** Optional APR in percent, entered by the user. Never assumed. */
  aprPercent: number | null;
  allowPartial: boolean;
  /** Counted in "short-term debt" (cars / student loans are excluded). */
  shortTerm: boolean;
  /** The user pays this for someone else who transfers the money back: cash out counts it, the debt burden (DTI) does not. */
  paidOnBehalf: boolean;
  createdAt: string;
}

export type PaymentKind = "installment" | "partial" | "payoff";

export interface DebtPayment {
  id: string;
  debtId: string;
  /** Installment month this payment belongs to (month of payment for partial/payoff). */
  month: MonthKey;
  kind: PaymentKind;
  amountSatang: Satang;
  /** Confirmed early-payoff discount (satang) — only set when the user entered it. */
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
  /** Category ids whose transactions count as actual spend against this item. */
  categoryIds: string[];
  dueDay: number | null;
}

export type TxType = "income" | "expense";
export type Recurrence = "none" | "weekly" | "monthly";

export interface Transaction {
  id: string;
  type: TxType;
  amountSatang: Satang;
  /** Local "YYYY-MM-DDTHH:mm". */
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
  /** Informational only — already deducted from the net salary. */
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

/** Money other people owe the user. Kept apart from the user's own debts and cash flow. */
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

export interface AppState {
  settings: Settings;
  budgetItems: BudgetItem[];
  debts: Debt[];
  payments: DebtPayment[];
  transactions: Transaction[];
  goals: Goal[];
  receivables: Receivable[];
  receivableRepayments: ReceivableRepayment[];
}

export type Collections = Exclude<keyof AppState, "settings">;
