import { describe, expect, it, vi } from "vitest";
import { describeSelection, retainVisible, selectAllState, selectRange, seriesIdOf, seriesIdsOf, toggleAll, toggleOne } from "@/components/selection";
import type { Persister } from "@/features/finance/data/persist-storage";
import type { AppState, Transaction } from "@/features/finance/domain/types";
import { createFintrackStore } from "@/features/finance/store/store";
import { createNov2026State } from "./fixtures/nov-2026";
import { TODAY } from "./helpers/clock";

const NOW = new Date("2026-11-24T00:00:00Z");
const id = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const tx = (n: number, over: Partial<Transaction> = {}): Transaction => ({
  id: id(n), type: "expense", amountSatang: n * 100, occurredAt: `2026-11-${String(n).padStart(2, "0")}T10:00`, categoryId: "food",
  paymentMethod: "เงินสด", note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web", ...over,
});

const withTxs = (transactions: Transaction[]): AppState => ({ ...createNov2026State(NOW), transactions });

function makeStore(initial: AppState, accepts = true) {
  const persist = vi.fn((): boolean => accepts);
  const flush = vi.fn(async () => true);
  const persister: Persister = { persist, flush };
  return { store: createFintrackStore(initial, () => persister, { today: TODAY }), persist };
}

describe("deleteTransactions", () => {
  it("should delete exactly the given ids in one commit when every id exists", () => {
    const { store, persist } = makeStore(withTxs([tx(1), tx(2), tx(3), tx(4)]));
    const removed = store.getState().deleteTransactions([id(1), id(3)]);
    expect(removed).toBe(2);
    expect(store.getState().state.transactions.map((t) => t.id)).toEqual([id(2), id(4)]);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenLastCalledWith(store.getState().state, "edit");
  });

  it("should ignore unknown ids and delete the known ones when the list is mixed", () => {
    const { store } = makeStore(withTxs([tx(1), tx(2)]));
    expect(store.getState().deleteTransactions([id(2), id(99)])).toBe(1);
    expect(store.getState().state.transactions.map((t) => t.id)).toEqual([id(1)]);
  });

  it("should do nothing and not persist when the list is empty or only unknown ids", () => {
    const initial = withTxs([tx(1)]);
    const { store, persist } = makeStore(initial);
    expect(store.getState().deleteTransactions([])).toBe(0);
    expect(store.getState().deleteTransactions([id(42)])).toBe(0);
    expect(store.getState().state).toBe(initial);
    expect(persist).not.toHaveBeenCalled();
  });

  it("should count a repeated id once when the same id is passed twice", () => {
    const { store } = makeStore(withTxs([tx(1), tx(2)]));
    expect(store.getState().deleteTransactions([id(1), id(1)])).toBe(1);
  });

  it("should leave the same state as single deletes when the same ids are removed one by one", () => {
    const initial = withTxs([tx(1), tx(2, { recurrence: "monthly", source: "line" }), tx(3, { type: "income", categoryId: "salary" }), tx(4)]);
    const bulk = makeStore(initial).store;
    const single = makeStore(initial).store;
    bulk.getState().deleteTransactions([id(2), id(3)]);
    single.getState().deleteTransaction(id(2));
    single.getState().deleteTransaction(id(3));
    expect(bulk.getState().state).toEqual(single.getState().state);
    expect(bulk.getState().state.payments).toBe(initial.payments);
    expect(bulk.getState().state.receivableRepayments).toBe(initial.receivableRepayments);
  });

  it("should keep the screen unchanged and report zero when the persister refuses the edit", () => {
    const initial = withTxs([tx(1)]);
    const { store } = makeStore(initial, false);
    expect(store.getState().deleteTransactions([id(1)])).toBe(0);
    expect(store.getState().state).toBe(initial);
  });
});

describe("selection helpers", () => {
  const visible = ["a", "b", "c", "d"];

  it("should report none, some and all when the visible list is partly selected", () => {
    expect(selectAllState(new Set(), visible)).toBe("none");
    expect(selectAllState(new Set(["b"]), visible)).toBe("some");
    expect(selectAllState(new Set(visible), visible)).toBe("all");
    expect(selectAllState(new Set(["x"]), visible)).toBe("none");
  });

  it("should report none when nothing is visible", () => {
    expect(selectAllState(new Set(["a"]), [])).toBe("none");
  });

  it("should select every visible row when select-all is used on a partial selection", () => {
    expect([...toggleAll(new Set(["b"]), visible)]).toEqual(visible);
  });

  it("should clear the selection when select-all is used while every row is selected", () => {
    expect(toggleAll(new Set(visible), visible).size).toBe(0);
  });

  it("should select only the filtered rows when select-all runs on a filtered list", () => {
    expect([...toggleAll(new Set(), ["b", "d"])]).toEqual(["b", "d"]);
  });

  it("should drop ids that are no longer visible when the filter changes", () => {
    expect([...retainVisible(new Set(["a", "c", "z"]), ["c", "d"])]).toEqual(["c"]);
  });

  it("should return the same set when every selected id is still visible", () => {
    const selected = new Set(["a", "b"]);
    expect(retainVisible(selected, visible)).toBe(selected);
  });

  it("should add and remove one id when a single row is toggled", () => {
    const one = toggleOne(new Set(), "a", true);
    expect([...one]).toEqual(["a"]);
    expect(toggleOne(one, "a", false).size).toBe(0);
  });

  it("should select every row between the anchor and the target when shift is held", () => {
    expect([...selectRange(new Set(), visible, "d", "b", true)].sort()).toEqual(["b", "c", "d"]);
    expect([...selectRange(new Set(visible), visible, "a", "c", false)]).toEqual(["d"]);
  });

  it("should toggle only the target when there is no anchor or the anchor is hidden", () => {
    expect([...selectRange(new Set(), visible, null, "c", true)]).toEqual(["c"]);
    expect([...selectRange(new Set(), visible, "zz", "c", true)]).toEqual(["c"]);
    const selected = new Set(["a"]);
    expect(selectRange(selected, visible, "a", "hidden", true)).toBe(selected);
  });

  it("should map recurring occurrences to their series id once when ids are converted for deletion", () => {
    expect(seriesIdOf(`${id(1)}@2026-12-01`)).toBe(id(1));
    expect(seriesIdsOf([`${id(1)}@2026-11-03`, `${id(1)}@2026-11-10`, id(2)])).toEqual([id(1), id(2)]);
  });
});

describe("describeSelection", () => {
  it("should say only the row count when no recurring row is selected", () => {
    const summary = describeSelection([tx(1), tx(2, { type: "income" })]);
    expect(summary).toMatchObject({ rows: 2, series: 2, recurringSeries: 0, netSatang: 100, text: "เลือกแล้ว 2 รายการ" });
  });

  it("should name the recurring series when occurrences of one series are selected", () => {
    const weekly = tx(3, { recurrence: "weekly" });
    const rows = [{ ...weekly, id: `${id(3)}@2026-11-10` }, { ...weekly, id: `${id(3)}@2026-11-17` }, tx(4)];
    const summary = describeSelection(rows);
    expect(summary).toMatchObject({ rows: 3, series: 2, recurringSeries: 1, netSatang: -1000 });
    expect(summary.text).toBe("เลือกแล้ว 3 รายการ (1 ชุดที่ทำซ้ำ)");
  });

  it("should return an empty text when nothing is selected", () => {
    expect(describeSelection([])).toMatchObject({ rows: 0, series: 0, text: "", netSatang: 0 });
  });
});
