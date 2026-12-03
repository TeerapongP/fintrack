type Table<Row, Required extends keyof Row> = {
  Row: Row;
  Insert: Pick<Row, Required> & Partial<Omit<Row, Required>>;
  Update: Partial<Row>;
  Relationships: [];
};

type UserSettingsRow = {
  user_id: string;
  gross_salary_satang: number;
  net_salary_satang: number;
  pvd_monthly_satang: number;
  opening_savings_satang: number;
  min_reserve_satang: number;
  extra_income_monthly_satang: number;
  car_full_payment_satang: number;
  plan_start_month: string;
  salary_day: number | null;
  savings_plan_day: number | null;
  baseline_debt_satang: number;
  custom_categories: Json;
  line_user_id: string | null;
  line_link_code: string | null;
  line_link_expires_at: string | null;
  updated_at: string;
};

type LineLinkAttemptRow = {
  line_user_id: string;
  failures: number;
  window_started_at: string;
};

type BudgetItemRow = {
  id: string;
  user_id: string;
  name: string;
  kind: "fixed" | "living";
  amount_satang: number;
  category_ids: string[];
  due_day: number | null;
};

type DebtRow = {
  id: string;
  user_id: string;
  code: string;
  name: string;
  provider: string;
  debt_group: "paynext" | "spaylater" | "phone" | "headphones" | "trip" | "other";
  monthly_payment_satang: number;
  remaining_installments: number;
  total_installments: number | null;
  first_due_month: string;
  due_day: number | null;
  apr_percent: number | string | null;
  allow_partial: boolean;
  short_term: boolean;
  paid_on_behalf?: boolean;
  created_at: string;
};

type DebtPaymentRow = {
  id: string;
  user_id: string;
  debt_id: string;
  month: string;
  kind: "installment" | "partial" | "payoff";
  amount_satang: number;
  discount_satang: number;
  paid_at: string;
  note: string;
  voided_at: string | null;
  source: "web" | "line";
  line_message_id: string | null;
};

type TransactionRow = {
  id: string;
  user_id: string;
  type: "income" | "expense";
  amount_satang: number;
  occurred_at: string;
  category_id: string;
  payment_method: string;
  note: string;
  tags: string[];
  recurrence: "none" | "weekly" | "monthly";
  recurrence_until: string | null;
  source: "web" | "line";
  line_message_id: string | null;
};

type GoalRow = {
  id: string;
  user_id: string;
  name: string;
  kind: "emergency_level" | "debt_free" | "custom";
  target_satang: number;
  sort_order: number;
};

type ReceivableRow = {
  id: string;
  user_id: string;
  person: string;
  description: string;
  principal_satang: number;
  lent_on: string;
  due_date: string | null;
  created_at: string;
};

type LineProcessedMessageRow = {
  user_id: string;
  message_id: string;
  processed_at: string;
  save_started_at: string | null;
};

type ReceivableRepaymentRow = {
  id: string;
  user_id: string;
  receivable_id: string;
  amount_satang: number;
  received_on: string;
  note: string;
  voided_at: string | null;
  source: "web" | "line";
  line_message_id: string | null;
};

type AssetRow = {
  id: string;
  user_id: string;
  name: string;
  category:
    | "cash" | "deposit" | "money_market"
    | "equity_fund" | "retirement_fund" | "life_insurance" | "gold" | "crypto" | "investment_other"
    | "real_estate" | "vehicle" | "personal_other";
  value_satang: number;
  note: string;
  value_history: Json;
  created_at: string;
  updated_at: string;
};

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      user_settings: Table<UserSettingsRow, "user_id" | "plan_start_month">;
      budget_items: Table<BudgetItemRow, "user_id" | "name" | "kind" | "amount_satang">;
      debts: Table<
        DebtRow,
        | "user_id" | "code" | "name" | "provider" | "debt_group" | "monthly_payment_satang"
        | "remaining_installments" | "first_due_month"
      >;
      debt_payments: Table<
        DebtPaymentRow,
        "user_id" | "debt_id" | "month" | "kind" | "amount_satang" | "paid_at"
      >;
      transactions: Table<
        TransactionRow,
        "user_id" | "type" | "amount_satang" | "occurred_at" | "category_id"
      >;
      goals: Table<GoalRow, "user_id" | "name" | "kind" | "target_satang">;
      receivables: Table<ReceivableRow, "user_id" | "person" | "principal_satang" | "lent_on">;
      receivable_repayments: Table<
        ReceivableRepaymentRow,
        "user_id" | "receivable_id" | "amount_satang" | "received_on"
      >;
      assets: Table<AssetRow, "user_id" | "name" | "category" | "value_satang">;
      line_processed_messages: Table<LineProcessedMessageRow, "user_id" | "message_id">;
      line_link_attempts: Table<LineLinkAttemptRow, "line_user_id">;
    };
    Views: { [_ in never]: never };
    Functions: {
      register_link_failure: {
        Args: { p_line_user_id: string; p_window_seconds?: number; p_max_per_user?: number; p_max_global?: number };
        Returns: number;
      };
      release_link_attempt: { Args: { p_line_user_id: string }; Returns: undefined };
      replace_all_state: { Args: { payload: Json }; Returns: undefined };
      issue_link_code: { Args: { p_code: string; p_expires_at: string }; Returns: undefined };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};

export type TableName = keyof Database["public"]["Tables"];
export type TableRow<T extends TableName> = Database["public"]["Tables"][T]["Row"];
