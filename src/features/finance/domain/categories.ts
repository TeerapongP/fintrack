import type { AppState, Category } from "./types";

export const DEFAULT_CATEGORIES: Category[] = [
  { id: "salary", name: "เงินเดือน", type: "income" },
  { id: "side_income", name: "รายได้เสริม", type: "income" },
  { id: "food", name: "ค่าอาหาร", type: "expense" },
  { id: "transport", name: "ค่าเดินทาง", type: "expense" },
  { id: "rent", name: "ค่าเช่า", type: "expense" },
  { id: "utilities", name: "ค่าน้ำและค่าไฟ", type: "expense" },
  { id: "internet", name: "ค่าอินเทอร์เน็ต", type: "expense" },
  { id: "shopping", name: "Shopping", type: "expense" },
  { id: "gaming", name: "Gaming", type: "expense" },
  { id: "entertainment", name: "Entertainment", type: "expense" },
  { id: "travel", name: "Travel", type: "expense" },
  { id: "debt_payment", name: "Debt Payment", type: "expense" },
  { id: "emergency_fund", name: "Emergency Fund", type: "expense" },
  { id: "savings", name: "Savings", type: "expense" },
  { id: "investment", name: "Investment", type: "expense" },
  { id: "other", name: "อื่น ๆ", type: "both" },
  { id: "car_payment", name: "ค่าผ่อนรถยนต์", type: "expense" },
  { id: "fuel", name: "ค่าน้ำมัน", type: "expense" },
];

export const SAVING_CATEGORY_IDS = ["emergency_fund", "savings"];
export const NON_SPEND_CATEGORY_IDS = [...SAVING_CATEGORY_IDS, "investment"];
export const DEBT_CATEGORY_ID = "debt_payment";

export function allCategories(state: Pick<AppState, "settings">): Category[] {
  return [...DEFAULT_CATEGORIES, ...state.settings.customCategories];
}

export function categoryName(state: Pick<AppState, "settings">, id: string): string {
  return allCategories(state).find((c) => c.id === id)?.name ?? id;
}

export const PAYMENT_METHODS = ["เงินสด", "โอนเงิน", "บัตรเครดิต", "PromptPay", "SPayLater", "อื่น ๆ", "TrueWallet"];
export const LINE_DEFAULT_PAYMENT_METHOD = "TrueWallet";
