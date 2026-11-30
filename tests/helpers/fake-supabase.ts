import type { Client } from "@/features/finance/data/repository";

export type Row = Record<string, unknown>;
export type DbError = { message: string; code?: string };

/**
 * The unique indexes of the real schema that matter to saves:
 * `unique (user_id, code)` on debts, one active installment and one active payoff per debt, and
 * `unique (user_id, line_message_id) where line_message_id is not null` on the three tables LINE writes.
 */
export const schemaUniqueKeys = (table: string, row: Row): string[] => {
  const keys: string[] = [];
  if (table === "debts") keys.push(`code:${String(row.user_id)}:${String(row.code)}`);
  if (table === "debt_payments" && !row.voided_at) {
    if (row.kind === "installment") keys.push(`installment:${String(row.debt_id)}:${String(row.month)}`);
    if (row.kind === "payoff") keys.push(`payoff:${String(row.debt_id)}`);
  }
  if (["debt_payments", "receivable_repayments", "transactions"].includes(table) && row.line_message_id != null) {
    keys.push(`line:${table}:${String(row.user_id)}:${String(row.line_message_id)}`);
  }
  return keys;
};

/** NOT NULL columns without a default, per table (the part of the schema a refused-row test can hit). */
export const schemaNotNull: Record<string, string[]> = {
  user_settings: ["user_id", "plan_start_month"],
  budget_items: ["id", "user_id", "name", "kind", "amount_satang"],
  debts: ["id", "user_id", "code", "name", "provider", "debt_group", "monthly_payment_satang", "remaining_installments", "first_due_month"],
  debt_payments: ["id", "user_id", "debt_id", "month", "kind", "amount_satang", "paid_at"],
  transactions: ["id", "user_id", "type", "amount_satang", "occurred_at", "category_id"],
  goals: ["id", "user_id", "name", "kind", "target_satang"],
  receivables: ["id", "user_id", "person", "principal_satang", "lent_on"],
  receivable_repayments: ["id", "user_id", "receivable_id", "amount_satang", "received_on"],
};

/** CHECK constraints of the real schema that a refused-row test can hit: column, and what its value must satisfy. */
const schemaChecks: Record<string, Record<string, (value: number) => boolean>> = {
  budget_items: { amount_satang: (v) => v >= 0 },
  debts: { monthly_payment_satang: (v) => v >= 0, remaining_installments: (v) => v >= 0 },
  debt_payments: { amount_satang: (v) => v > 0, discount_satang: (v) => v >= 0 },
  transactions: { amount_satang: (v) => v > 0 },
  goals: { target_satang: (v) => v >= 0 },
  receivables: { principal_satang: (v) => v > 0 },
  receivable_repayments: { amount_satang: (v) => v > 0 },
  user_settings: { salary_day: (v) => v >= 1 && v <= 31, savings_plan_day: (v) => v >= 1 && v <= 31 },
};

/** Columns the `authenticated` role may insert or update on user_settings (migration 20261124000400); the line_* columns are server only. */
export const USER_SETTINGS_WRITABLE = [
  "user_id", "gross_salary_satang", "net_salary_satang", "pvd_monthly_satang", "opening_savings_satang",
  "min_reserve_satang", "extra_income_monthly_satang", "car_full_payment_satang", "plan_start_month",
  "salary_day", "savings_plan_day", "baseline_debt_satang", "custom_categories", "updated_at",
];

/** child table -> [parent table, column]. Deleting a parent cascades; a child without its parent is refused. */
const PARENTS: Record<string, [string, string]> = {
  debt_payments: ["debts", "debt_id"],
  receivable_repayments: ["receivables", "receivable_id"],
};

interface Options {
  /** Largest number of rows one select returns, like PostgREST max-rows. */
  maxRows?: number;
  /** Return an error to refuse the whole write that contains this row (a write is atomic, like one SQL statement). */
  refuse?: (table: string, row: Row) => DbError | null;
  /** Unique keys a row holds in a table; two different ids holding the same key violate it (23505, atomic per write). Defaults to the real schema. */
  uniqueKeys?: (table: string, row: Row) => string[];
  /** Refuse a delete of this row (the whole statement fails, like one SQL statement). */
  refuseDelete?: (table: string, row: Row) => DbError | null;
  /**
   * Answer a write with an HTTP status and no Postgres code (a gateway rejecting the request, e.g. 413 for a big body).
   * `size` is the number of rows (upsert) or ids (delete) in the request; nothing is written when it answers.
   */
  http?: (table: string, op: "upsert" | "delete", size: number) => { status: number; message: string } | null;
  /** Fail any write to this table with a network style error (no Postgres code). */
  networkDown?: (table: string) => boolean;
  /**
   * SQLSTATE the owner trigger raises when the parent row is missing. `23503` after migration 20261124000700,
   * `P0001` before it (the trigger then raised a plain exception ahead of the foreign key check).
   */
  parentMissingCode?: string;
  /** Turn off the NOT NULL, parent (trigger + foreign key) and repayment cap checks. */
  looseSchema?: boolean;
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

/** Ascending like Postgres: numbers by value (also numeric strings such as bigint), text by code point, nulls last. */
function compareValues(a: unknown, b: unknown): number {
  if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1;
  const numeric = (v: unknown) => typeof v === "number" || (typeof v === "string" && NUMERIC.test(v));
  if (numeric(a) && numeric(b)) return Number(a) - Number(b);
  const x = String(a);
  const y = String(b);
  return x === y ? 0 : x < y ? -1 : 1;
}

/** In-memory slice of supabase-js: filtered, paged selects with ordering, atomic upserts with ON CONFLICT, cascading deletes. */
export function fakeSupabase(options: Options = {}) {
  const tables = new Map<string, Map<string, Row>>();
  const calls: { op: string; table: string; rows?: number; from?: number; to?: number }[] = [];
  const uniqueKeys = options.uniqueKeys ?? schemaUniqueKeys;
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name)!;
  };
  const keyOf = (name: string, row: Row) => String(name === "user_settings" ? row.user_id : row.id);
  const conflictColumn = (name: string) => (name === "user_settings" ? "user_id" : "id");
  const seed = (name: string, rows: Row[]) => rows.forEach((row) => {
    table(name).set(keyOf(name, row), row);
  });

  /** What the database checks for one row of a write, against `draft` (the table as this statement leaves it). */
  const checkRow = (name: string, row: Row, draft: Map<string, Row>): DbError | null => {
    if (options.looseSchema) return null;
    for (const [column, holds] of Object.entries(schemaChecks[name] ?? {})) {
      const value = row[column];
      if (value != null && !holds(Number(value))) {
        return { message: `new row for relation "${name}" violates check constraint on "${column}"`, code: "23514" };
      }
    }
    for (const column of schemaNotNull[name] ?? []) {
      if (row[column] == null) return { message: `null value in column "${column}" of relation "${name}" violates not-null constraint`, code: "23502" };
    }
    const parent = PARENTS[name];
    if (parent) {
      const owner = table(parent[0]).get(String(row[parent[1]]))?.user_id;
      if (owner !== row.user_id) {
        return { message: "parent row belongs to another user or does not exist", code: options.parentMissingCode ?? "23503" };
      }
    }
    if (name === "receivable_repayments" && !row.voided_at) {
      const principal = Number(table("receivables").get(String(row.receivable_id))?.principal_satang);
      let active = Number(row.amount_satang);
      for (const other of draft.values()) {
        if (other.id !== row.id && other.receivable_id === row.receivable_id && !other.voided_at) active += Number(other.amount_satang);
      }
      if (active > principal) return { message: "repayments exceed the amount lent", code: "23514" };
    }
    return null;
  };

  const client = {
    from: (name: string) => ({
      upsert: (rows: Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
        calls.push({ op: "upsert", table: name, rows: rows.length });
        let error: DbError | null = null;
        const inserted: Row[] = [];
        const http = options.http?.(name, "upsert", rows.length);
        if (http) {
          const failed = { error: { message: http.message }, status: http.status };
          return Object.assign(Promise.resolve(failed), { select: () => Promise.resolve({ data: null, error: failed.error }) });
        }
        if (options.networkDown?.(name)) error = { message: "TypeError: fetch failed" };
        else if ((opts?.onConflict ?? conflictColumn(name)) !== conflictColumn(name)) {
          error = { message: "there is no unique or exclusion constraint matching the ON CONFLICT specification", code: "42P10" };
        } else {
          const seen = new Set<string>();
          for (const row of rows) {
            const key = keyOf(name, row);
            if (seen.has(key)) {
              error ??= { message: "ON CONFLICT DO UPDATE command cannot affect row a second time", code: "21000" };
            }
            seen.add(key);
          }
          for (const row of rows) error ??= options.refuse?.(name, row) ?? null;
          if (!options.looseSchema) {
            for (const row of rows) {
              if (name === "user_settings") {
                const denied = Object.keys(row).find((column) => !USER_SETTINGS_WRITABLE.includes(column));
                if (denied) error ??= { message: `permission denied for table user_settings (column ${denied})`, code: "42501" };
              }
              // The primary key is global, but a row of another user is invisible to this one: RLS refuses the update.
              const owner = table(name).get(keyOf(name, row))?.user_id;
              if (owner !== undefined && owner !== row.user_id) {
                error ??= { message: `new row violates row-level security policy for table "${name}"`, code: "42501" };
              }
            }
          }
        }
        if (!error) {
          const draft = new Map(table(name));
          for (const row of rows) {
            const key = keyOf(name, row);
            if (opts?.ignoreDuplicates && draft.has(key)) continue;
            const merged = { ...draft.get(key), ...row };
            error ??= checkRow(name, merged, draft);
            const held = new Set(uniqueKeys(name, merged));
            for (const [otherKey, other] of draft) {
              if (otherKey === key) continue;
              if (uniqueKeys(name, other).some((k) => held.has(k))) {
                error ??= { message: "duplicate key value violates unique constraint", code: "23505" };
              }
            }
            draft.set(key, merged);
            inserted.push(row);
          }
          if (!error) tables.set(name, draft);
        }
        const result = { error };
        return Object.assign(Promise.resolve(result), {
          select: () => Promise.resolve({ data: error ? null : inserted, error }),
        });
      },
      delete: () => {
        const filters: ((row: Row) => boolean)[] = [];
        let httpFailure: { status: number; message: string } | null = null;
        const builder = {
          eq: (column: string, value: unknown) => {
            filters.push((row) => row[column] === value);
            return builder;
          },
          in: (column: string, ids: string[]) => {
            calls.push({ op: "delete", table: name, rows: ids.length });
            httpFailure = options.http?.(name, "delete", ids.length) ?? null;
            filters.push((row) => ids.includes(String(row[column])));
            return builder;
          },
          then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
            if (httpFailure) return Promise.resolve({ error: { message: httpFailure.message }, status: httpFailure.status }).then(resolve, reject);
            if (options.networkDown?.(name)) return Promise.resolve({ error: { message: "TypeError: fetch failed" } }).then(resolve, reject);
            const hit = [...table(name)].filter(([, row]) => filters.every((keep) => keep(row)));
            for (const [, row] of hit) {
              const refused = options.refuseDelete?.(name, row);
              if (refused) return Promise.resolve({ error: refused }).then(resolve, reject);
            }
            for (const [key, row] of hit) {
              table(name).delete(key);
              for (const [child, [parent, column]] of Object.entries(PARENTS)) {
                if (parent !== name) continue;
                for (const [childKey, childRow] of table(child)) if (childRow[column] === row.id) table(child).delete(childKey);
              }
            }
            return Promise.resolve({ error: null }).then(resolve, reject);
          },
        };
        return builder;
      },
      update: (values: Row) => {
        const filters: [string, unknown][] = [];
        const builder = {
          eq: (column: string, value: unknown) => {
            filters.push([column, value]);
            return builder;
          },
          then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
            calls.push({ op: "update", table: name });
            let error: DbError | null = null;
            if (options.networkDown?.(name)) error = { message: "TypeError: fetch failed" };
            const draft = new Map(table(name));
            if (!error) {
              for (const [key, row] of draft) {
                if (!filters.every(([column, value]) => row[column] === value)) continue;
                const merged = { ...row, ...values };
                error ??= options.refuse?.(name, merged) ?? checkRow(name, merged, draft);
                const held = new Set(uniqueKeys(name, merged));
                for (const [otherKey, other] of draft) {
                  if (otherKey !== key && uniqueKeys(name, other).some((k) => held.has(k))) {
                    error ??= { message: "duplicate key value violates unique constraint", code: "23505" };
                  }
                }
                draft.set(key, merged);
              }
              if (!error) tables.set(name, draft);
            }
            return Promise.resolve({ error }).then(resolve, reject);
          },
        };
        return builder;
      },
      select: (cols: string) => {
        const orderBy: string[] = [];
        const filters: [string, unknown][] = [];
        const matching = () =>
          [...table(name).values()].filter((row) =>
            filters.every(([column, value]) => (Array.isArray(value) ? value.includes(String(row[column])) : row[column] === value)));
        const builder = {
          eq: (column: string, value: unknown) => {
            filters.push([column, value]);
            return builder;
          },
          in: (column: string, values: string[]) => {
            filters.push([column, values]);
            return builder;
          },
          order: (col: string) => {
            orderBy.push(col);
            return builder;
          },
          range: async (from: number, to: number) => {
            const sorted = matching().sort((a, b) => {
              for (const col of orderBy) {
                const c = compareValues(a[col], b[col]);
                if (c !== 0) return c;
              }
              return 0;
            });
            const wanted = to - from + 1;
            const page = sorted.slice(from, from + Math.min(wanted, options.maxRows ?? wanted));
            calls.push({ op: "select", table: name, rows: page.length, from, to });
            return { data: cols === "id" ? page.map((r) => ({ id: r.id })) : page, error: null };
          },
          maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
        };
        return builder;
      },
    }),
  };

  return { client: client as unknown as Client, calls, table, seed, ids: (name: string) => [...table(name).keys()] };
}
