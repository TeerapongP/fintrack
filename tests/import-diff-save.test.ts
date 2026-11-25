import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMPORT_UNFINISHED_MESSAGE, LOCAL_KEY, serializeLocalState } from "@/features/finance/data/persist-storage";
import {
  dispositionOf, HTTP_REFUSED, loadState, saveState, SaveFailedError, type KnownIds,
} from "@/features/finance/data/repository";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import type { AppState, Goal, Transaction } from "@/features/finance/domain/types";
import { createCloudStore, type BrowserDeps } from "@/features/finance/store/create-stores";
import { IMPORT_UNSAVED_MESSAGE, REJECTED_EDIT_MESSAGE } from "@/features/finance/store/store";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeSupabase } from "./helpers/fake-supabase";
import { TODAY } from "./helpers/clock";

const NOW = new Date("2026-11-24T00:00:00Z");
const USER = "00000000-0000-4000-8000-000000000001";
const LINE_TX_ID = "00000000-0000-4000-8000-00000000f001";
const RETRY_MS = 10_000;

const tx = (id: string, note: string): Transaction => ({
  id, type: "expense", amountSatang: 12_300, occurredAt: "2026-11-20T10:00", categoryId: "food", paymentMethod: "cash",
  note, tags: [], recurrence: "none", recurrenceUntil: null, source: "web",
});

/** A transaction made by LINE after the tab loaded: it is in the cloud, not in the tab. */
const lineTx = (): Transaction => ({ ...tx(LINE_TX_ID, "จาก LINE"), source: "line" });

const withTransactions = (state: AppState, transactions: Transaction[]): AppState => ({ ...state, transactions });

const TABLES = [
  ["budget_items", "budgetItems"], ["debts", "debts"], ["receivables", "receivables"], ["goals", "goals"],
  ["transactions", "transactions"], ["debt_payments", "payments"], ["receivable_repayments", "receivableRepayments"],
] as const satisfies readonly (readonly [keyof KnownIds, keyof AppState])[];

const idsOf = (state: AppState, key: keyof AppState) => (state[key] as { id: string }[]).map((r) => r.id).sort();

function browser(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const storage = {
    getItem: vi.fn((k: string) => files.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void files.set(k, v)),
    removeItem: vi.fn((k: string) => void files.delete(k)),
  };
  const deps: BrowserDeps = { storage: () => storage, subscribeStorage: () => () => {} };
  return { files, deps };
}

/** A cloud that holds `cloud` (plus a LINE transaction the tab never saw) and a store whose tab loaded `loaded`. */
async function openTab(loaded: AppState, options: Parameters<typeof fakeSupabase>[0] = {}, withLineRow = true) {
  const db = fakeSupabase(options);
  await saveState(db.client, USER, null, withLineRow ? withTransactions(loaded, [...loaded.transactions, lineTx()]) : loaded);
  const b = browser();
  const store = createCloudStore({ kind: "ready", userId: USER, state: loaded }, b.deps, { getClient: () => db.client }, TODAY);
  return { db, store, b };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("import in cloud mode against the real diff save", () => {
  const loadedWithTransactions = () => {
    const base = createNov2026State(NOW);
    return withTransactions(base, ["a", "b", "c", "d"].map((n, i) => tx(`00000000-0000-4000-8000-00000000a00${i}`, n)));
  };

  it("should keep a row LINE created, delete rows the tab knew that the file lacks and upsert the imported rows", async () => {
    const loaded = loadedWithTransactions();
    const { db, store } = await openTab(loaded);
    const kept = loaded.transactions.slice(0, 2);
    const file = withTransactions({ ...loaded, goals: [] }, [...kept, tx("00000000-0000-4000-8000-00000000b001", "new from file")]);

    const result = store.getState().replaceState(file);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe(true);

    const onScreen = store.getState().state;
    expect(onScreen.transactions.map((t) => t.note).sort()).toEqual(["a", "b", "new from file"]);
    const cloudIds = db.ids("transactions").sort();
    expect(cloudIds).toEqual([...idsOf(onScreen, "transactions"), LINE_TX_ID].sort());
    expect(db.ids("goals")).toEqual([]);
    expect(store.getState().syncStatus).toBe("saved");

    const reloaded = await loadState(db.client, USER);
    expect(reloaded?.transactions.map((t) => t.note).sort()).toEqual(["a", "b", "new from file", "จาก LINE"]);
  });

  it("should not write rows the import leaves unchanged, so an edit another device made to one of them survives", async () => {
    const loaded = loadedWithTransactions();
    const { db, store } = await openTab(loaded, {}, false);
    const theirs = loaded.transactions.map((t, i) => (i === 0 ? { ...t, note: "edited elsewhere" } : t));
    await saveState(db.client, USER, loaded, withTransactions(loaded, theirs));

    const result = store.getState().replaceState({ ...loaded, goals: [] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe(true);
    expect(db.table("transactions").get(loaded.transactions[0].id)?.note).toBe("edited elsewhere");
  });

  it("should delete only the rows the tab knows when it is reset, so a LINE row survives and shows up after a reload", async () => {
    const loaded = loadedWithTransactions();
    const { db, store } = await openTab(loaded);

    const reset = store.getState().resetAll();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await reset).toBe(true);

    expect(store.getState().state.debts).toHaveLength(0);
    const target = store.getState().state;
    for (const [table, key] of TABLES) {
      const expected = table === "transactions" ? [...idsOf(target, key), LINE_TX_ID].sort() : idsOf(target, key);
      expect(db.ids(table).sort(), table).toEqual(expected);
    }
    expect(db.ids("debts")).toEqual([]);
    expect(db.ids("debt_payments")).toEqual([]);
    expect(db.ids("user_settings")).toEqual([USER]);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "info", text: "รีเซ็ตข้อมูลเป็นค่าว่างแล้ว" });
    const reloaded = await loadState(db.client, USER);
    expect(reloaded?.transactions.map((t) => t.id)).toEqual([LINE_TX_ID]);
  });

  it("should converge on exactly the target for the rows it knows after a save cut off half way is retried", async () => {
    const loaded = loadedWithTransactions();
    const down = { on: false };
    const { db, store } = await openTab(loaded, { networkDown: (table) => down.on && table === "goals" });
    down.on = true;
    const file: AppState = {
      ...loaded,
      debts: loaded.debts.slice(2),
      payments: [],
      goals: loaded.goals.map((g, i): Goal => (i === 0 ? { ...g, name: "renamed by import" } : g)),
      transactions: [...loaded.transactions.slice(0, 2), tx("00000000-0000-4000-8000-00000000b002", "imported")],
    };

    const first = store.getState().replaceState(file);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await first).toBe(false);
    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().syncMessage).toContain(IMPORT_UNFINISHED_MESSAGE);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "error", text: IMPORT_UNSAVED_MESSAGE });
    expect(db.ids("debts")).toHaveLength(loaded.debts.length - 2);
    expect(db.ids("goals")).toHaveLength(loaded.goals.length);

    down.on = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(store.getState().syncStatus).toBe("saved");
    expect(store.getState().syncMessage).toBeNull();

    const target = store.getState().state;
    for (const [table, key] of TABLES) {
      const expected = table === "transactions" ? [...idsOf(target, key), LINE_TX_ID].sort() : idsOf(target, key);
      expect(db.ids(table).sort(), table).toEqual(expected);
    }
    expect(db.table("goals").get(target.goals[0].id)?.name).toBe("renamed by import");
  });

  it("should save the rest of an import and name a row the database refuses, in Thai, without retrying it", async () => {
    const loaded = loadedWithTransactions();
    const { db, store } = await openTab(loaded, {
      refuse: (table, row) => (table === "goals" && row.name === "BAD" ? { message: "out of range", code: "22003" } : null),
    });
    const badGoal: Goal = { ...loaded.goals[0], id: "00000000-0000-4000-8000-00000000c001", name: "BAD" };
    const file = withTransactions({ ...loaded, goals: [...loaded.goals, badGoal] }, [tx("00000000-0000-4000-8000-00000000b003", "fine")]);

    const result = store.getState().replaceState(file);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe(false);

    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().syncMessage).toContain('เป้าหมาย "BAD"');
    expect(store.getState().syncMessage).toContain("ตัวเลขหรือค่าที่กรอกอยู่นอกช่วงที่ฐานข้อมูลรับได้");
    expect(store.getState().syncMessage).toContain("ข้อมูลส่วนอื่นบันทึกแล้ว");
    expect(db.ids("goals")).toHaveLength(loaded.goals.length);
    const notes = [...db.table("transactions").values()].map((r) => r.note).sort();
    expect(notes).toEqual(["fine", "จาก LINE"]);

    const upsertsBefore = db.calls.filter((c) => c.op === "upsert").length;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(db.calls.filter((c) => c.op === "upsert")).toHaveLength(upsertsBefore);
  });

  it("should accept edits while the import is retrying and save them together with the import", async () => {
    const loaded = loadedWithTransactions();
    const down = { on: false };
    const { db, store } = await openTab(loaded, { networkDown: (table) => down.on && table === "goals" });
    down.on = true;
    const result = store.getState().replaceState({ ...loaded, goals: [] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe(false);
    expect(store.getState().syncMessage).toContain(IMPORT_UNFINISHED_MESSAGE);

    store.getState().updateSettings({ minReserveSatang: 777 });
    expect(store.getState().state.settings.minReserveSatang).toBe(777);
    expect(store.getState().toasts.some((t) => t.text === REJECTED_EDIT_MESSAGE)).toBe(false);

    down.on = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS + 1000);
    expect(store.getState().syncStatus).toBe("saved");
    expect(db.ids("goals")).toEqual([]);
    expect(db.table("user_settings").get(USER)?.min_reserve_satang).toBe(777);
    expect(db.ids("transactions")).toContain(LINE_TX_ID);
  });
});

describe("upload of the local copy to the cloud", () => {
  const localState = () => withTransactions(createNov2026State(NOW), [tx("00000000-0000-4000-8000-00000000d001", "local tx")]);

  /** `cloud` is what the account holds; `seen` is the part of it the tab loaded (the rest was created elsewhere since). */
  async function openBlankAccount(options: Parameters<typeof fakeSupabase>[0] = {}, cloud: AppState | null = null, seen: AppState | null = cloud) {
    const db = fakeSupabase(options);
    if (cloud) await saveState(db.client, USER, null, cloud);
    const b = browser({ [LOCAL_KEY]: serializeLocalState(localState()) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: seen }, b.deps, { getClient: () => db.client }, TODAY);
    return { db, store, b };
  }

  it("should write every local row to a blank cloud account and clear the local copy only after the save succeeded, also when the persister's own retry finished it", async () => {
    const down = { on: true };
    const { db, store, b } = await openBlankAccount({ networkDown: (table) => down.on && table === "debts" });
    expect(store.getState().migration).toBe("prompt");

    const first = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(1000);
    await first;
    expect(b.files.has(LOCAL_KEY)).toBe(true);
    expect(store.getState().migration).toBe("later");

    down.on = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(store.getState().syncStatus).toBe("saved");
    expect(store.getState().migration).toBe("done");
    expect(b.files.has(LOCAL_KEY)).toBe(false);

    const shown = store.getState().state;
    for (const [table, key] of TABLES) expect(db.ids(table).sort(), table).toEqual(idsOf(shown, key));
    expect(db.ids("debts")).toHaveLength(17);
    expect(db.ids("user_settings")).toEqual([USER]);
  });
});

describe("HTTP rejections without a database code", () => {
  const manyTransactions = (count: number) =>
    withTransactions(createEmptyState(NOW), Array.from({ length: count }, (_, i) => tx(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, `t${i}`)));

  it.each([413, 400, 414, 431])(
    "should refuse every row of a table with the Thai reason when the gateway answers %s, and save the other tables",
    async (status) => {
      const db = fakeSupabase({ http: (table) => (table === "goals" ? { status, message: "Request Entity Too Large" } : null) });
      const state = createNov2026State(NOW);
      const error = await saveState(db.client, USER, null, state).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(SaveFailedError);
      const failed = error as SaveFailedError;
      expect(failed.failures).toHaveLength(state.goals.length);
      expect(new Set(failed.failures.map((f) => f.code))).toEqual(new Set([HTTP_REFUSED]));
      expect(failed.userMessage).toContain("ข้อมูลใหญ่เกินไปหรือรูปแบบไม่ถูกต้อง");
      expect(db.ids("goals")).toEqual([]);
      expect(db.ids("debts")).toHaveLength(17);
    },
  );

  it("should split a request the gateway finds too big and write every row", async () => {
    const db = fakeSupabase({ http: (_table, _op, size) => (size > 40 ? { status: 413, message: "Payload Too Large" } : null) });
    await saveState(db.client, USER, null, manyTransactions(130));
    expect(db.ids("transactions")).toHaveLength(130);
  });

  it("should send upserts in requests of at most 200 rows and deletes of at most 100 ids", async () => {
    const db = fakeSupabase();
    await saveState(db.client, USER, null, manyTransactions(450));
    await saveState(db.client, USER, manyTransactions(450), createEmptyState(NOW));
    const sizes = (op: string) => db.calls.filter((c) => c.op === op && c.table === "transactions").map((c) => c.rows!);
    expect(Math.max(...sizes("upsert"))).toBeLessThanOrEqual(200);
    expect(Math.max(...sizes("delete"))).toBeLessThanOrEqual(100);
    expect(db.ids("transactions")).toEqual([]);
  });

  it("should stop retrying a permanent HTTP refusal but keep retrying network errors, 5xx, 408 and 429", async () => {
    expect(dispositionOf({ message: "Payload Too Large", code: HTTP_REFUSED })).toBe("row");
    for (const status of [503, 500, 502, 408, 429]) {
      const answers = [true, false];
      const db = fakeSupabase({ http: (table) => (table === "goals" && answers.shift() ? { status, message: "try later" } : null) });
      const error = await saveState(db.client, USER, null, createNov2026State(NOW)).then(() => null, (e: unknown) => e);
      expect(error, String(status)).not.toBeInstanceOf(SaveFailedError);
      expect(error, String(status)).toBeInstanceOf(Error);
    }
    const down = fakeSupabase({ networkDown: (table) => table === "goals" });
    const networkError = await saveState(down.client, USER, null, createNov2026State(NOW)).then(() => null, (e: unknown) => e);
    expect(networkError).not.toBeInstanceOf(SaveFailedError);
    expect(networkError).toBeInstanceOf(Error);
  });

  it("should not retry an import refused with a 413 on a timer, and name the rows in the status", async () => {
    const loaded = createNov2026State(NOW);
    const db = fakeSupabase({ http: (table) => (table === "goals" ? { status: 413, message: "Payload Too Large" } : null) });
    await saveState(db.client, USER, null, { ...loaded, goals: [] });
    const store = createCloudStore({ kind: "ready", userId: USER, state: { ...loaded, goals: [] } }, browser().deps, { getClient: () => db.client }, TODAY);
    const result = store.getState().replaceState(loaded);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe(false);
    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().syncMessage).toContain("ข้อมูลใหญ่เกินไปหรือรูปแบบไม่ถูกต้อง");
    const upserts = db.calls.filter((c) => c.op === "upsert").length;
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(db.calls.filter((c) => c.op === "upsert")).toHaveLength(upserts);
  });
});
