import type { Database, Json, TableRow } from "@/lib/supabase/database.types";
import { normalizeHistory } from "../domain/assets";
import { toBangkokWallClock } from "../domain/bangkok-time";
import type { AppState, AssetValuePoint, Category } from "../domain/types";

export type SettingsRow = TableRow<"user_settings">;
export type BudgetItemRow = TableRow<"budget_items">;
export type DebtRow = TableRow<"debts">;
export type DebtPaymentRow = TableRow<"debt_payments">;
export type TransactionRow = TableRow<"transactions">;
export type GoalRow = TableRow<"goals">;
export type ReceivableRow = TableRow<"receivables">;
export type ReceivableRepaymentRow = TableRow<"receivable_repayments">;
export type AssetRow = TableRow<"assets">;

export type Rows = {
  settings: SettingsRow | null;
  budget_items: BudgetItemRow[];
  debts: DebtRow[];
  debt_payments: DebtPaymentRow[];
  transactions: TransactionRow[];
  goals: GoalRow[];
  receivables: ReceivableRow[];
  receivable_repayments: ReceivableRepaymentRow[];
  assets: AssetRow[];
};

export type { Database };

const isoInstant = (value: string): string => new Date(value).toISOString();
const HAS_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

const paidAtToTimestamptz = (value: string): string =>
  HAS_OFFSET.test(value) ? value : `${value.length === 16 ? `${value}:00` : value}+07:00`;

const paidAtFromTimestamptz = (value: string): string => toBangkokWallClock(value);
const paidAtFromTimestamptzOrNull = (value: string | null): string | null =>
  value === null ? null : paidAtFromTimestamptz(value);

const dateOnly = (value: string): string => value.slice(0, 10);
const localMinute = (value: string): string => value.slice(0, 16);

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

function historyFromJson(value: Json): AssetValuePoint[] {
  if (!Array.isArray(value)) return [];
  return normalizeHistory(value.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const { month, valueSatang } = entry;
    if (typeof month !== "string" || !MONTH_KEY.test(month)) return [];
    if (typeof valueSatang !== "number" || !Number.isSafeInteger(valueSatang) || valueSatang < 0) return [];
    return [{ month, valueSatang }];
  }));
}

export function rowsToState(rows: Rows): AppState | null {
  const s = rows.settings;
  if (!s) return null;
  return {
    settings: {
      grossSalarySatang: s.gross_salary_satang,
      netSalarySatang: s.net_salary_satang,
      pvdMonthlySatang: s.pvd_monthly_satang,
      openingSavingsSatang: s.opening_savings_satang,
      minReserveSatang: s.min_reserve_satang,
      extraIncomeMonthlySatang: s.extra_income_monthly_satang,
      carFullPaymentSatang: s.car_full_payment_satang,
      planStartMonth: s.plan_start_month,
      salaryDay: s.salary_day,
      savingsPlanDay: s.savings_plan_day,
      baselineDebtSatang: s.baseline_debt_satang,
      customCategories: (s.custom_categories as unknown as Category[] | null) ?? [],
    },
    budgetItems: rows.budget_items.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      amountSatang: r.amount_satang,
      categoryIds: r.category_ids,
      dueDay: r.due_day,
    })),
    debts: rows.debts.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      provider: r.provider,
      group: r.debt_group,
      monthlyPaymentSatang: r.monthly_payment_satang,
      remainingInstallments: r.remaining_installments,
      totalInstallments: r.total_installments,
      firstDueMonth: r.first_due_month,
      dueDay: r.due_day,
      aprPercent: r.apr_percent === null ? null : Number(r.apr_percent),
      allowPartial: r.allow_partial,
      shortTerm: r.short_term,
      paidOnBehalf: r.paid_on_behalf ?? false,
      createdAt: isoInstant(r.created_at),
    })),
    payments: rows.debt_payments.map((r) => ({
      id: r.id,
      debtId: r.debt_id,
      month: r.month,
      kind: r.kind,
      amountSatang: r.amount_satang,
      discountSatang: r.discount_satang,
      paidAt: paidAtFromTimestamptz(r.paid_at),
      note: r.note,
      voidedAt: paidAtFromTimestamptzOrNull(r.voided_at),
      source: r.source,
    })),
    transactions: rows.transactions.map((r) => ({
      id: r.id,
      type: r.type,
      amountSatang: r.amount_satang,
      occurredAt: localMinute(r.occurred_at),
      categoryId: r.category_id,
      paymentMethod: r.payment_method,
      note: r.note,
      tags: r.tags,
      recurrence: r.recurrence,
      recurrenceUntil: r.recurrence_until === null ? null : dateOnly(r.recurrence_until),
      source: r.source,
    })),
    goals: [...rows.goals]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        targetSatang: r.target_satang,
        sortOrder: r.sort_order,
      })),
    receivables: rows.receivables.map((r) => ({
      id: r.id,
      person: r.person,
      description: r.description,
      principalSatang: r.principal_satang,
      lentOn: dateOnly(r.lent_on),
      dueDate: r.due_date === null ? null : dateOnly(r.due_date),
      createdAt: isoInstant(r.created_at),
    })),
    receivableRepayments: rows.receivable_repayments.map((r) => ({
      id: r.id,
      receivableId: r.receivable_id,
      amountSatang: r.amount_satang,
      receivedOn: dateOnly(r.received_on),
      note: r.note,
      voidedAt: paidAtFromTimestamptzOrNull(r.voided_at),
      source: r.source,
    })),
    assets: rows.assets.map((r) => ({
      id: r.id,
      name: r.name,
      category: r.category,
      valueSatang: r.value_satang,
      note: r.note,
      history: historyFromJson(r.value_history),
      createdAt: isoInstant(r.created_at),
      updatedAt: isoInstant(r.updated_at),
    })),
  };
}

export function stateToRows(state: AppState, userId: string): Rows {
  const s = state.settings;
  return {
    settings: {
      user_id: userId,
      gross_salary_satang: s.grossSalarySatang,
      net_salary_satang: s.netSalarySatang,
      pvd_monthly_satang: s.pvdMonthlySatang,
      opening_savings_satang: s.openingSavingsSatang,
      min_reserve_satang: s.minReserveSatang,
      extra_income_monthly_satang: s.extraIncomeMonthlySatang,
      car_full_payment_satang: s.carFullPaymentSatang,
      plan_start_month: s.planStartMonth,
      salary_day: s.salaryDay,
      savings_plan_day: s.savingsPlanDay,
      baseline_debt_satang: s.baselineDebtSatang,
      custom_categories: s.customCategories as unknown as Json,
      line_user_id: null,
      line_link_code: null,
      line_link_expires_at: null,
      updated_at: new Date().toISOString(),
    },
    budget_items: state.budgetItems.map((b) => ({
      id: b.id,
      user_id: userId,
      name: b.name,
      kind: b.kind,
      amount_satang: b.amountSatang,
      category_ids: b.categoryIds,
      due_day: b.dueDay,
    })),
    debts: state.debts.map((d) => ({
      id: d.id,
      user_id: userId,
      code: d.code,
      name: d.name,
      provider: d.provider,
      debt_group: d.group,
      monthly_payment_satang: d.monthlyPaymentSatang,
      remaining_installments: d.remainingInstallments,
      total_installments: d.totalInstallments,
      first_due_month: d.firstDueMonth,
      due_day: d.dueDay,
      apr_percent: d.aprPercent,
      allow_partial: d.allowPartial,
      short_term: d.shortTerm,
      paid_on_behalf: d.paidOnBehalf,
      created_at: d.createdAt,
    })),
    debt_payments: state.payments.map((p) => ({
      id: p.id,
      user_id: userId,
      debt_id: p.debtId,
      month: p.month,
      kind: p.kind,
      amount_satang: p.amountSatang,
      discount_satang: p.discountSatang,
      paid_at: paidAtToTimestamptz(p.paidAt),
      note: p.note,
      voided_at: p.voidedAt === null ? null : paidAtToTimestamptz(p.voidedAt),
      source: p.source,
      line_message_id: null,
    })),
    transactions: state.transactions.map((t) => ({
      id: t.id,
      user_id: userId,
      type: t.type,
      amount_satang: t.amountSatang,
      occurred_at: t.occurredAt,
      category_id: t.categoryId,
      payment_method: t.paymentMethod,
      note: t.note,
      tags: t.tags,
      recurrence: t.recurrence,
      recurrence_until: t.recurrenceUntil,
      source: t.source,
      line_message_id: null,
    })),
    goals: state.goals.map((g) => ({
      id: g.id,
      user_id: userId,
      name: g.name,
      kind: g.kind,
      target_satang: g.targetSatang,
      sort_order: g.sortOrder,
    })),
    receivables: state.receivables.map((r) => ({
      id: r.id,
      user_id: userId,
      person: r.person,
      description: r.description,
      principal_satang: r.principalSatang,
      lent_on: r.lentOn,
      due_date: r.dueDate,
      created_at: r.createdAt,
    })),
    receivable_repayments: state.receivableRepayments.map((r) => ({
      id: r.id,
      user_id: userId,
      receivable_id: r.receivableId,
      amount_satang: r.amountSatang,
      received_on: r.receivedOn,
      note: r.note,
      voided_at: r.voidedAt === null ? null : paidAtToTimestamptz(r.voidedAt),
      source: r.source,
      line_message_id: null,
    })),
    assets: state.assets.map((a) => ({
      id: a.id,
      user_id: userId,
      name: a.name,
      category: a.category,
      value_satang: a.valueSatang,
      note: a.note,
      value_history: a.history.map((p) => ({ month: p.month, valueSatang: p.valueSatang })),
      created_at: a.createdAt,
      updated_at: a.updatedAt,
    })),
  };
}
