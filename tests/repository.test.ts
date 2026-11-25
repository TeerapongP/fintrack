import { describe, expect, it } from "vitest";
import { createSettingsIfMissing, knownIdsOf, loadState, saveState } from "@/features/finance/data/repository";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import type { AppState } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";

const USER = "00000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-11-24T00:00:00Z");

type Row = Record<string, unknown> & { id?: string };
type Failure = { op: "upsert" | "delete" | "select"; table?: string };

/** An in-memory stand-in for the slice of supabase-js the repository uses,  */
function fakeDb() {
  const tables = new Map<string, Map<string, Row>>();
  const calls: { op: string; table: string; arg?: unknown }[] = [];
  let failure: Failure | null = null;
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name)!;
  };
  const keyOf = (name: string, row: Row) => String(name === "user_settings" ? row.user_id : row.id);
  const err = (message: string) => ({ error: { message } });
  const shouldFail = (op: Failure["op"], name?: string) => failure?.op === op && (!failure.table || failure.table === name);

  const client = {
    from: (name: string) => ({
      upsert: (rows: Row[], opts?: { ignoreDuplicates?: boolean }) => {
        calls.push({ op: "upsert", table: name, arg: rows });
        const inserted: Row[] = [];
        let result = { error: null as { message: string } | null };
        if (shouldFail("upsert", name)) result = err("upsert failed");
        else {
          for (const row of rows) {
            const key = keyOf(name, row);
            if (opts?.ignoreDuplicates && table(name).has(key)) continue;
            table(name).set(key, { ...table(name).get(key), ...row });
            inserted.push(row);
          }
        }
        return Object.assign(Promise.resolve(result), {
          select: () => Promise.resolve({ data: inserted, error: result.error }),
        });
      },
      delete: () => ({
        eq: (_col: string, value: string) => {
          calls.push({ op: "delete", table: name, arg: value });
          // `delete().eq()` alone deletes every row of the user, but only when awaited: chaining `.in()` must not run it.
          const deleteAll = async () => {
            if (shouldFail("delete", name)) return err("delete failed");
            for (const [key, row] of table(name)) if (row.user_id === value) table(name).delete(key);
            return { error: null };
          };
          return {
            then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => deleteAll().then(resolve, reject),
            in: async (_c: string, ids: string[]) => {
              calls.push({ op: "deleteIn", table: name, arg: ids });
              if (shouldFail("delete", name)) return err("delete failed");
              for (const id of ids) if (table(name).get(id)?.user_id === value) table(name).delete(id);
              return { error: null };
            },
          };
        },
      }),
      select: (cols: string) => {
        calls.push({ op: "select", table: name, arg: cols });
        let inFilter: { column: string; values: string[] } | null = null;
        const rows = () => [...table(name).values()].filter((r) => !inFilter || inFilter.values.includes(String(r[inFilter.column])));
        const data = () => (cols === "id" ? rows().map((r) => ({ id: r.id })) : rows());
        const failed = shouldFail("select", name);
        const builder = {
          eq: () => builder,
          in: (column: string, values: string[]) => {
            inFilter = { column, values };
            return builder;
          },
          order: () => builder,
          range: (from: number, to: number) =>
            Promise.resolve(failed ? { data: null, ...err("select failed") } : { data: data().slice(from, to + 1), error: null }),
          maybeSingle: () =>
            Promise.resolve(failed ? { data: null, ...err("select failed") } : { data: rows()[0] ?? null, error: null }),
          then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(failed ? { data: null, ...err("select failed") } : { data: data(), error: null }).then(resolve, reject),
        };
        return builder;
      },
    }),
  };

  return {
    client: client as never,
    calls,
    table,
    failWith: (f: Failure | null) => { failure = f; },
    ids: (name: string) => [...table(name).keys()].sort(),
    seed(state: AppState) {
      // what a previous successful save leaves behind
      return saveState(client as never, USER, null, state);
    },
  };
}

describe("what saveState sends", () => {
  it("should not send the LINE-owned columns of any row", async () => {
    const db = fakeDb();
    await saveState(db.client, USER, null, createNov2026State(NOW));
    const sent = db.calls.filter((c) => c.op === "upsert").flatMap((c) => c.arg as Record<string, unknown>[]);
    const keys = new Set(sent.flatMap((r) => Object.keys(r)));
    expect(sent.length).toBeGreaterThan(0);
    for (const forbidden of ["line_user_id", "line_link_code", "line_link_expires_at", "line_message_id"]) {
      expect(keys.has(forbidden)).toBe(false);
    }
  });
});

describe("saveState", () => {
  it("should only delete rows the previous state had when saving a diff", async () => {
    const db = fakeDb();
    const before = createNov2026State(NOW);
    await db.seed(before);
    db.calls.length = 0;
    const after = { ...before, debts: before.debts.slice(1), payments: [] };
    await saveState(db.client, USER, before, after);
    const removed = db.calls.filter((c) => c.op === "deleteIn" && c.table === "debts");
    expect(removed).toHaveLength(1);
    expect(removed[0].arg).toEqual([before.debts[0].id]);
    expect(db.calls.filter((c) => c.op === "select" && c.table !== "debt_payments")).toEqual([]);
    expect(db.calls.filter((c) => c.op === "select").map((c) => c.arg)).toEqual(["id,debt_id"]);
  });

  it("should write nothing for unchanged rows when the base is known", async () => {
    const db = fakeDb();
    const state = createNov2026State(NOW);
    await db.seed(state);
    db.calls.length = 0;
    await saveState(db.client, USER, state, { ...state, goals: state.goals.slice(1) });
    expect(db.calls.filter((c) => c.op === "upsert" && c.table === "debts")).toEqual([]);
  });

  it("should never write the LINE-owned columns", async () => {
    const db = fakeDb();
    await saveState(db.client, USER, null, createNov2026State(NOW));
    for (const call of db.calls.filter((c) => c.op === "upsert")) {
      for (const row of call.arg as Record<string, unknown>[]) {
        expect(Object.keys(row).filter((k) => k.startsWith("line_"))).toEqual([]);
      }
    }
  });

  const foreignRows = (db: ReturnType<typeof fakeDb>, full: AppState) => {
    // rows another device or LINE created after this tab loaded: this session never saw them
    db.table("debts").set("ffffffff-0000-4000-8000-000000000001", {
      id: "ffffffff-0000-4000-8000-000000000001", user_id: USER, code: "LINE-NEW", name: "x", provider: "x",
    });
    db.table("debt_payments").set("ffffffff-0000-4000-8000-000000000002", {
      id: "ffffffff-0000-4000-8000-000000000002", user_id: USER, debt_id: full.debts[5].id, month: "2026-11", kind: "partial",
      source: "line",
    });
    db.table("goals").set("ffffffff-0000-4000-8000-000000000003", { id: "ffffffff-0000-4000-8000-000000000003", user_id: USER });
  };

  it("should keep rows this session never saw and delete only the rows the user deleted when the base is unknown", async () => {
    const db = fakeDb();
    const full = createNov2026State(NOW);
    await db.seed(full);
    foreignRows(db, full);
    const trimmed = { ...full, debts: full.debts.slice(2), payments: [] };
    db.calls.length = 0;
    await saveState(db.client, USER, null, trimmed, knownIdsOf(full));
    expect(db.ids("debts")).toEqual([...trimmed.debts.map((d) => d.id), "ffffffff-0000-4000-8000-000000000001"].sort());
    expect(db.table("debt_payments").has("ffffffff-0000-4000-8000-000000000002")).toBe(true);
    expect(db.table("goals").has("ffffffff-0000-4000-8000-000000000003")).toBe(true);
    expect(db.calls.filter((c) => c.op === "select" && c.table !== "debt_payments")).toEqual([]);
  });

  it("should delete nothing when the base is unknown and no known ids are given", async () => {
    const db = fakeDb();
    const full = createNov2026State(NOW);
    await db.seed(full);
    foreignRows(db, full);
    await saveState(db.client, USER, null, { ...full, debts: [], payments: [], goals: [] });
    expect(db.table("debts").size).toBe(full.debts.length + 1);
    expect(db.table("goals").size).toBe(full.goals.length + 1);
    expect(db.calls.filter((c) => c.op === "deleteIn")).toEqual([]);
  });

  it("should still delete a row the user removed after a failed save that had already deleted nothing", async () => {
    const db = fakeDb();
    const full = createNov2026State(NOW);
    await db.seed(full);
    const removed = full.debts[0];
    await saveState(db.client, USER, null, { ...full, debts: full.debts.slice(1), payments: [] }, knownIdsOf(full));
    expect(db.table("debts").has(removed.id)).toBe(false);
  });

  it("should bring a row back when a save failed after its delete and the same row was re-added", async () => {
    const db = fakeDb();
    const initial = createNov2026State(NOW);
    await db.seed(initial);
    const removed = initial.debts[0];
    const renamedGoals = initial.goals.map((g, i) => (i === 0 ? { ...g, name: "renamed" } : g));
    const withoutIt = { ...initial, debts: initial.debts.slice(1), payments: [], goals: renamedGoals };

    db.failWith({ op: "upsert", table: "goals" });
    await expect(saveState(db.client, USER, initial, withoutIt)).rejects.toThrow("upsert failed");
    expect(db.table("debts").has(removed.id)).toBe(false);

    db.failWith(null);
    const readded = { ...initial, payments: [] };
    await saveState(db.client, USER, null, readded);
    expect(db.table("debts").has(removed.id)).toBe(true);
    expect(db.ids("debts")).toEqual(initial.debts.map((d) => d.id).sort());
  });

  it("should leave more than one page of rows it never saw untouched, without listing them", async () => {
    const db = fakeDb();
    const state = createEmptyState(NOW);
    for (let i = 0; i < 1500; i += 1) {
      db.table("goals").set(`g${i}`, { id: `g${i}`, user_id: USER });
    }
    await saveState(db.client, USER, null, state, knownIdsOf(state));
    expect(db.table("goals").size).toBe(1500 + state.goals.length);
    expect(db.calls.some((c) => c.op === "select")).toBe(false);
  });
});

describe("loadState and createSettingsIfMissing", () => {
  it("should return null for an account without a settings row", async () => {
    expect(await loadState(fakeDb().client, USER)).toBeNull();
  });

  it("should throw instead of returning null when a read fails", async () => {
    const db = fakeDb();
    await db.seed(createEmptyState(NOW));
    db.failWith({ op: "select", table: "debts" });
    await expect(loadState(db.client, USER)).rejects.toMatchObject({
      name: "RepositoryError",
      detail: "select failed",
      userMessage: "โหลดข้อมูลจากบัญชีไม่สำเร็จ",
    });
  });

  it("should create the settings row once and report true", async () => {
    const db = fakeDb();
    expect(await createSettingsIfMissing(db.client, USER, createEmptyState(NOW))).toBe(true);
    expect(db.table("user_settings").has(USER)).toBe(true);
  });

  it("should not overwrite an existing settings row and report false", async () => {
    const db = fakeDb();
    const real = createNov2026State(NOW);
    await db.seed(real);
    expect(await createSettingsIfMissing(db.client, USER, createEmptyState(NOW))).toBe(false);
    expect(db.table("user_settings").get(USER)?.net_salary_satang).toBe(real.settings.netSalarySatang);
  });
});
