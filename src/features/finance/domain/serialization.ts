import { z } from "zod";
import { tryToBangkokWallClock } from "./bangkok-time";
import { categoryName } from "./categories";
import { INT4_MAX, MAX_REMAINING_INSTALLMENTS, MAX_SATANG } from "./limits";
import { formatTHB, satangToBahtString } from "./money";
import type { AppState } from "./types";

const MONEY_LIMIT_MESSAGE = `จำนวนเงินต้องไม่เกิน ${formatTHB(MAX_SATANG)}`;
const satang = z.number().max(MAX_SATANG, MONEY_LIMIT_MESSAGE).int().nonnegative();
/** The database requires these amounts to be > 0. */
const positiveSatang = z.number().max(MAX_SATANG, MONEY_LIMIT_MESSAGE).int().positive();
const installments = (max: number, message: string) => z.number().max(max, message).int().nonnegative();

const isRealDate = (value: string): boolean => {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};
const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "รูปแบบวันที่ต้องเป็น YYYY-MM-DD")
  .refine(isRealDate, "วันที่ไม่มีอยู่จริง");
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?/;
/** Bangkok wall-clock, the shape the app writes. */
const localDateTime = z
  .string()
  .regex(new RegExp(`${LOCAL_DATE_TIME.source}$`), "รูปแบบวันเวลาต้องเป็น YYYY-MM-DDTHH:mm")
  .refine(isRealDate, "วันที่ไม่มีอยู่จริง");
/** Wall-clock, or any instant with an explicit offset written with a colon (the paid_at column is timestamptz). */
const dateTime = z
  .string()
  .regex(
    new RegExp(`${LOCAL_DATE_TIME.source}(Z|[+-]([01]\\d|2[0-3]):[0-5]\\d)?$`),
    "รูปแบบวันเวลาต้องเป็น YYYY-MM-DDTHH:mm (ถ้ามีเขตเวลาต้องเป็น +07:00 หรือ Z)",
  )
  .refine(isRealDate, "วันที่ไม่มีอยู่จริง");
/** The app keeps these as Bangkok wall-clock minutes, the same shape the database mapper reads back. */
const wallClockInstant = dateTime.transform((value, ctx) => {
  const result = tryToBangkokWallClock(value);
  if (result === null) {
    ctx.issues.push({ code: "custom", message: "รูปแบบเวลาไม่ถูกต้อง", input: value });
    return z.NEVER;
  }
  return result;
});
/** Created-at stamps are UTC instants with an explicit offset, the shape the database mapper reads back. */
const utcInstant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/, "รูปแบบเวลาต้องเป็น ISO พร้อมเขตเวลา เช่น 2026-11-24T10:00:00Z")
  .transform((value, ctx) => {
    const ms = Date.parse(value);
    if (Number.isNaN(ms) || !isRealDate(value)) {
      ctx.issues.push({ code: "custom", message: "เวลาไม่ถูกต้อง", input: value });
      return z.NEVER;
    }
    return new Date(ms).toISOString();
  });
/** Same shape as a Postgres uuid column (any 8-4-4-4-12 hex), not only RFC 4122 versions. */
const id = z.guid({ error: "รหัสต้องเป็น UUID" });
const aprPercent = z
  .number()
  .nonnegative()
  .max(999.999, "อัตราดอกเบี้ยต้องไม่เกิน 999.999")
  .refine((v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6, "อัตราดอกเบี้ยมีทศนิยมได้ไม่เกิน 3 ตำแหน่ง")
  .nullable();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "รูปแบบเดือนไม่ถูกต้อง");
const dayOfMonth = z.number().int().min(1).max(31).nullable();
const source = z.enum(["web", "line"]);
const txType = z.enum(["income", "expense"]);

const categorySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  type: z.enum(["income", "expense", "both"]),
  custom: z.boolean().optional(),
});

const settingsSchema = z.object({
  grossSalarySatang: satang,
  netSalarySatang: satang,
  pvdMonthlySatang: satang,
  openingSavingsSatang: satang,
  minReserveSatang: satang,
  extraIncomeMonthlySatang: satang,
  carFullPaymentSatang: satang,
  planStartMonth: month,
  salaryDay: dayOfMonth,
  savingsPlanDay: dayOfMonth,
  baselineDebtSatang: satang,
  customCategories: z.array(categorySchema).default([]),
});

const debtSchema = z.object({
  id,
  /** Same normalisation as the debt form, so LINE commands (which compare codes exactly) always match. */
  code: z.string().transform((v) => v.trim().toUpperCase()),
  name: z.string(),
  provider: z.string(),
  group: z.enum(["paynext", "spaylater", "phone", "headphones", "trip", "other"]),
  monthlyPaymentSatang: satang,
  remainingInstallments: installments(
    MAX_REMAINING_INSTALLMENTS,
    `จำนวนงวดที่เหลือต้องไม่เกิน ${MAX_REMAINING_INSTALLMENTS.toLocaleString("en-US")} งวด`,
  ),
  totalInstallments: installments(INT4_MAX, `จำนวนงวดทั้งหมดต้องไม่เกิน ${INT4_MAX.toLocaleString("en-US")} งวด`).nullable(),
  firstDueMonth: month,
  dueDay: dayOfMonth,
  aprPercent,
  allowPartial: z.boolean(),
  shortTerm: z.boolean(),
  // Files and local copies written before this flag existed have no such field: they load as false.
  paidOnBehalf: z.boolean().default(false),
  createdAt: utcInstant,
});

const paymentSchema = z.object({
  id,
  debtId: id,
  month,
  kind: z.enum(["installment", "partial", "payoff"]),
  amountSatang: positiveSatang,
  discountSatang: satang,
  paidAt: wallClockInstant,
  note: z.string(),
  voidedAt: wallClockInstant.nullable(),
  source,
});

const budgetItemSchema = z.object({
  id,
  name: z.string(),
  kind: z.enum(["fixed", "living"]),
  amountSatang: satang,
  categoryIds: z.array(z.string()),
  dueDay: dayOfMonth,
});

const transactionSchema = z.object({
  id,
  type: txType,
  amountSatang: positiveSatang,
  occurredAt: localDateTime,
  categoryId: z.string(),
  paymentMethod: z.string(),
  note: z.string(),
  tags: z.array(z.string()),
  recurrence: z.enum(["none", "weekly", "monthly"]),
  recurrenceUntil: dateOnly.nullable(),
  source,
});

const goalSchema = z.object({
  id,
  name: z.string(),
  kind: z.enum(["emergency_level", "debt_free", "custom"]),
  targetSatang: satang,
  sortOrder: z.number().int().min(-INT4_MAX - 1).max(INT4_MAX),
});

const receivableSchema = z.object({
  id,
  person: z.string(),
  description: z.string(),
  principalSatang: positiveSatang,
  lentOn: dateOnly,
  dueDate: dateOnly.nullable(),
  createdAt: utcInstant,
});

const receivableRepaymentSchema = z.object({
  id,
  receivableId: id,
  amountSatang: positiveSatang,
  receivedOn: dateOnly,
  note: z.string(),
  voidedAt: wallClockInstant.nullable(),
  source,
});

const baseStateSchema = z.object({
  settings: settingsSchema,
  budgetItems: z.array(budgetItemSchema).default([]),
  debts: z.array(debtSchema).default([]),
  payments: z.array(paymentSchema).default([]),
  transactions: z.array(transactionSchema).default([]),
  goals: z.array(goalSchema).default([]),
  receivables: z.array(receivableSchema).default([]),
  receivableRepayments: z.array(receivableRepaymentSchema).default([]),
});

const appStateSchema = baseStateSchema.superRefine((state, ctx) => {
  const fail = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const collections = {
    budgetItems: state.budgetItems, debts: state.debts, payments: state.payments, transactions: state.transactions,
    goals: state.goals, receivables: state.receivables, receivableRepayments: state.receivableRepayments,
  };
  for (const [key, list] of Object.entries(collections)) {
    const seen = new Set<string>();
    list.forEach((row, i) => {
      const key_ = row.id.toLowerCase();
      if (seen.has(key_)) fail([key, i, "id"], `รหัสซ้ำในรายการเดียวกัน (${row.id})`);
      seen.add(key_);
    });
  }
  const codes = new Map<string, string>();
  state.debts.forEach((d, i) => {
    const code = d.code.trim().toUpperCase();
    const first = codes.get(code);
    if (first !== undefined) fail(["debts", i, "code"], `รหัสหนี้ "${d.code}" ของ "${d.name}" ซ้ำกับหนี้ "${first}"`);
    else codes.set(code, d.name);
  });
  const debtIds = new Set(state.debts.map((d) => d.id.toLowerCase()));
  state.payments.forEach((p, i) => {
    if (!debtIds.has(p.debtId.toLowerCase())) {
      fail(["payments", i, "debtId"], `การชำระเงินเดือน ${p.month} อ้างถึงหนี้ที่ไม่มีในไฟล์ (${p.debtId})`);
    }
  });
  // Mirrors the partial unique indexes on debt_payments: one active installment per (debt, month), one active payoff per debt.
  const debtLabel = (debtId: string) => {
    const debt = state.debts.find((d) => d.id.toLowerCase() === debtId.toLowerCase());
    return debt ? `${debt.code} (${debt.name})` : debtId;
  };
  const activeInstallments = new Set<string>();
  const activePayoffs = new Set<string>();
  state.payments.forEach((p, i) => {
    if (p.voidedAt !== null) return;
    const debtKey = p.debtId.toLowerCase();
    if (p.kind === "installment") {
      const key = `${debtKey}|${p.month}`;
      if (activeInstallments.has(key)) {
        fail(["payments", i, "month"], `หนี้ ${debtLabel(p.debtId)} มีการชำระงวดเดือน ${p.month} ซ้ำกันมากกว่าหนึ่งรายการที่ยังไม่ยกเลิก`);
      }
      activeInstallments.add(key);
    } else if (p.kind === "payoff") {
      if (activePayoffs.has(debtKey)) {
        fail(["payments", i, "kind"], `หนี้ ${debtLabel(p.debtId)} มีการปิดหนี้มากกว่าหนึ่งรายการที่ยังไม่ยกเลิก`);
      }
      activePayoffs.add(debtKey);
    }
  });
  const receivableById = new Map(state.receivables.map((r) => [r.id.toLowerCase(), r]));
  const activeRepaid = new Map<string, number>();
  state.receivableRepayments.forEach((r, i) => {
    const key = r.receivableId.toLowerCase();
    const receivable = receivableById.get(key);
    if (!receivable) {
      fail(["receivableRepayments", i, "receivableId"], `การรับคืนวันที่ ${r.receivedOn} อ้างถึงลูกหนี้ที่ไม่มีในไฟล์ (${r.receivableId})`);
      return;
    }
    if (r.voidedAt !== null) return;
    // Mirrors the database trigger: active repayments of one receivable never add up to more than the amount lent.
    const total = (activeRepaid.get(key) ?? 0) + r.amountSatang;
    activeRepaid.set(key, total);
    if (total > receivable.principalSatang) {
      fail(["receivableRepayments", i, "amountSatang"], `ยอดรับคืนรวมของ "${receivable.person}" เกินยอดที่ให้ยืม`);
    }
  });
});

const envelopeSchema = z.object({
  app: z.literal("fintrack"),
  version: z.literal(1),
  exportedAt: z.string().optional(),
  state: appStateSchema,
});

export type ParseImportResult = { ok: true; state: AppState } | { ok: false; error: string };

export function exportJson(state: AppState): string {
  return JSON.stringify({ app: "fintrack", version: 1, exportedAt: new Date().toISOString(), state }, null, 2);
}

export function parseImport(text: string): ParseImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "ไฟล์ไม่ใช่ JSON ที่ถูกต้อง" };
  }
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: describeIssue(parsed.error.issues[0]) };
  return { ok: true, state: parsed.data.state };
}

/** Checks an in-memory state against the same rules as an import (ids, ranges, references). */
export function validateState(state: unknown): ParseImportResult {
  const parsed = appStateSchema.safeParse(state);
  if (!parsed.success) return { ok: false, error: describeIssue(parsed.error.issues[0]) };
  return { ok: true, state: parsed.data };
}

function describeIssue(issue: { path: PropertyKey[]; message: string }): string {
  const path = issue.path.join(".");
  return `ข้อมูลไม่ถูกต้อง${path ? ` (${path})` : ""}: ${issue.message}`;
}

/** Spreadsheet apps run cells that start with these as formulas, so they get a leading apostrophe. */
const FORMULA_START = /^[=+\-@\t\r]/;

function csvField(raw: string): string {
  const value = FORMULA_START.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function transactionsToCsv(state: AppState): string {
  const header = ["date", "time", "type", "category", "amount", "payment_method", "note", "tags", "recurrence"];
  const rows = [...state.transactions]
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))
    .map((t) => {
      const [date, time = ""] = t.occurredAt.split("T");
      return [
        date, time, t.type, categoryName(state, t.categoryId), satangToBahtString(t.amountSatang),
        t.paymentMethod, t.note, t.tags.join("|"), t.recurrence,
      ];
    });
  const body = [header, ...rows].map((r) => r.map(csvField).join(",")).join("\r\n");
  return `﻿${body}\r\n`;
}
