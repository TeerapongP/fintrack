import { describe, expect, it, vi } from "vitest";
import { rowsToState, stateToRows } from "@/features/finance/data/mappers";
import { parseLocalState, serializeLocalState, type Persister } from "@/features/finance/data/persist-storage";
import { knownIdsOf, loadState, saveState, SaveFailedError, type Client } from "@/features/finance/data/repository";
import { emptyStateFor, isBlankState } from "@/features/finance/domain/empty-state";
import { remapIdsForImport } from "@/features/finance/domain/import-ids";
import { exportJson, parseImport, validateState } from "@/features/finance/domain/serialization";
import type { AppState, Asset } from "@/features/finance/domain/types";
import { assetFormErrors } from "@/features/finance/components/net-worth-view";
import { createFintrackStore, REJECTED_EDIT_MESSAGE } from "@/features/finance/store/store";
import { createNov2026State } from "./fixtures/nov-2026";
import { MONTH, TODAY } from "./helpers/clock";
import { fakeSupabase } from "./helpers/fake-supabase";

const NOW = new Date("2026-11-24T00:00:00Z");
const INSTANT = "2026-11-24T03:00:00.000Z";
const USER = "00000000-0000-4000-8000-000000000001";
const A1 = "30000000-0000-4000-8000-000000000001";

const asset = (over: Partial<Asset> = {}): Asset => ({
  id: A1, name: "ทองคำแท่ง", category: "gold", valueSatang: 4_250_050, note: "2 บาท",
  history: [{ month: "2026-10", valueSatang: 4_000_000 }, { month: "2026-11", valueSatang: 4_250_050 }],
  createdAt: "2026-10-01T00:00:00.000Z", updatedAt: INSTANT, ...over,
});

const withAssets = (assets: Asset[]): AppState => ({ ...createNov2026State(NOW), assets });

const withoutAssets = (state: AppState): Partial<AppState> => {
  const copy: Partial<AppState> = { ...state };
  delete copy.assets;
  return copy;
};

function makeStore(initial: AppState = withAssets([]), accepts = true, today = TODAY, instant = INSTANT) {
  const persist = vi.fn((): boolean => accepts);
  const flush = vi.fn(async () => true);
  const persister: Persister = { persist, flush };
  const store = createFintrackStore(initial, () => persister, { today, instant: () => instant });
  return { store, persist, flush };
}

describe("asset store actions", () => {
  it("should add the asset, persist it and toast without waiting for cloud sync when the input is valid", () => {
    const { store, persist, flush } = makeStore();
    const res = store.getState().saveAsset({ name: " เงินฝาก ", category: "deposit", valueSatang: 1_000_000, note: "" });
    expect(res.ok).toBe(true);
    const [saved] = store.getState().state.assets;
    expect(saved).toMatchObject({ name: "เงินฝาก", category: "deposit", valueSatang: 1_000_000, createdAt: INSTANT, updatedAt: INSTANT });
    expect(saved.history).toEqual([{ month: MONTH, valueSatang: 1_000_000 }]);
    expect(res.ok && res.id).toBe(saved.id);
    expect(persist).toHaveBeenLastCalledWith(store.getState().state, "edit");
    expect(flush).not.toHaveBeenCalled();
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "success", text: "เพิ่มสินทรัพย์แล้ว" });
  });

  it("should edit the value and record the snapshot of the current Bangkok month when the asset exists", async () => {
    const { store } = makeStore(withAssets([asset()]), true, "2026-12-02", "2026-12-02T03:00:00.000Z");
    const res = store.getState().saveAsset({ name: "ทองคำแท่ง", category: "gold", valueSatang: 4_400_000, note: "2 บาท" }, A1);
    expect(res.ok).toBe(true);
    const [edited] = store.getState().state.assets;
    expect(edited.valueSatang).toBe(4_400_000);
    expect(edited.history.at(-1)).toEqual({ month: "2026-12", valueSatang: 4_400_000 });
    expect(edited.history).toHaveLength(3);
    expect(store.getState().toasts.at(-1)?.text).toBe("แก้ไขสินทรัพย์แล้ว");
  });

  it("should return the field error and not persist when validation fails", () => {
    const initial = withAssets([]);
    const { store, persist, flush } = makeStore(initial);
    const res = store.getState().saveAsset({ name: "", category: "cash", valueSatang: 100, note: "" });
    expect(res).toMatchObject({ ok: false, field: "name" });
    const negative = store.getState().saveAsset({ name: "x", category: "cash", valueSatang: -1, note: "" });
    expect(negative).toMatchObject({ ok: false, field: "value" });
    expect(persist).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
    expect(store.getState().state).toBe(initial);
  });

  it("should report not found when an unknown asset is edited", () => {
    const { store, persist } = makeStore();
    expect(store.getState().saveAsset({ name: "x", category: "cash", valueSatang: 1, note: "" }, A1)).toMatchObject({ ok: false, field: "general" });
    expect(persist).not.toHaveBeenCalled();
  });

  it("should keep the screen unchanged and report the rejection when the persister refuses the save", () => {
    const initial = withAssets([]);
    const { store, flush } = makeStore(initial, false);
    const res = store.getState().saveAsset({ name: "x", category: "cash", valueSatang: 1, note: "" });
    expect(res).toEqual({ ok: false, error: REJECTED_EDIT_MESSAGE, field: "general" });
    expect(store.getState().state).toBe(initial);
    expect(flush).not.toHaveBeenCalled();
  });

  it("should count a save at 00:00 on 1 January Bangkok time as the new month when the instant is late on 31 December UTC", () => {
    const { store } = makeStore(withAssets([asset()]), true, "2026-12-31", "2026-12-31T17:00:00.000Z");
    const res = store.getState().saveAsset({ name: "ทองคำแท่ง", category: "gold", valueSatang: 4_500_000, note: "2 บาท" }, A1);
    expect(res.ok).toBe(true);
    const [edited] = store.getState().state.assets;
    expect(edited.history.at(-1)).toEqual({ month: "2027-01", valueSatang: 4_500_000 });
    expect(edited.updatedAt).toBe("2026-12-31T17:00:00.000Z");
  });

  it("should keep the last December snapshot when the instant is still 31 December in Bangkok", () => {
    const { store } = makeStore(withAssets([asset()]), true, "2026-12-31", "2026-12-31T16:59:00.000Z");
    store.getState().saveAsset({ name: "ทองคำแท่ง", category: "gold", valueSatang: 4_500_000, note: "2 บาท" }, A1);
    expect(store.getState().state.assets[0].history.at(-1)).toEqual({ month: "2026-12", valueSatang: 4_500_000 });
  });

  it("should give the form a visible general error when the asset was deleted elsewhere before saving", () => {
    const { store } = makeStore(withAssets([]));
    const res = store.getState().saveAsset({ name: "x", category: "cash", valueSatang: 1, note: "" }, A1);
    expect(assetFormErrors(res)).toEqual({ general: "ไม่พบรายการ" });
    expect(assetFormErrors({ ok: false, error: "ใส่ชื่อสินทรัพย์", field: "name" })).toEqual({ name: "ใส่ชื่อสินทรัพย์" });
    expect(assetFormErrors({ ok: true, id: A1 })).toEqual({});
  });

  it("should delete the asset and toast when it exists", () => {
    const { store, persist } = makeStore(withAssets([asset()]));
    expect(store.getState().deleteAsset(A1)).toBe(true);
    expect(store.getState().state.assets).toEqual([]);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(store.getState().toasts.at(-1)?.text).toBe("ลบสินทรัพย์แล้ว");
  });

  it("should fail with an error toast when deleting an unknown asset", () => {
    const { store, persist } = makeStore();
    expect(store.getState().deleteAsset(A1)).toBe(false);
    expect(persist).not.toHaveBeenCalled();
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "error", text: "ไม่พบรายการ" });
  });
});

describe("asset schema and local storage", () => {
  it("should round-trip assets through export and import when the data is valid", () => {
    const state = withAssets([asset()]);
    const parsed = parseImport(exportJson(state));
    expect(parsed.ok && parsed.state.assets).toEqual([asset()]);
  });

  it("should default assets to an empty list when an older export has none", () => {
    const legacy = withoutAssets(withAssets([]));
    const res = validateState(legacy);
    expect(res.ok && res.state.assets).toEqual([]);
  });

  it("should reject a negative value when the asset is validated", () => {
    const res = validateState(withAssets([asset({ valueSatang: -1 })]));
    expect(res.ok).toBe(false);
  });

  it("should reject a fractional satang value when the asset is validated", () => {
    expect(validateState(withAssets([asset({ valueSatang: 1.5 })])).ok).toBe(false);
  });

  it("should reject an unknown category when the asset is validated", () => {
    const res = validateState(withAssets([asset({ category: "stamps" as Asset["category"] })]));
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toContain("หมวดหมู่สินทรัพย์ไม่ถูกต้อง");
  });

  it("should reject a blank name when the asset is validated", () => {
    expect(validateState(withAssets([asset({ name: "  " })])).ok).toBe(false);
  });

  it("should sort history by month and keep the last value of a repeated month when an import is unsorted", () => {
    const res = validateState(withAssets([asset({ history: [
      { month: "2026-11", valueSatang: 300 }, { month: "2026-09", valueSatang: 100 }, { month: "2026-11", valueSatang: 350 },
    ] })]));
    if (!res.ok) throw new Error(res.error);
    expect(res.state.assets[0].history).toEqual([{ month: "2026-09", valueSatang: 100 }, { month: "2026-11", valueSatang: 350 }]);
  });

  it("should reject duplicate asset ids when the asset list is validated", () => {
    expect(validateState(withAssets([asset(), asset()])).ok).toBe(false);
  });

  it("should read assets back from local storage and default them when an older copy has none", () => {
    expect(parseLocalState(serializeLocalState(withAssets([asset()])))?.assets).toEqual([asset()]);
    const legacy = withoutAssets(withAssets([]));
    expect(parseLocalState(JSON.stringify({ state: { state: legacy }, version: 1 }))?.assets).toEqual([]);
  });

  it("should treat a state with an asset as not blank", () => {
    const fresh = emptyStateFor(TODAY);
    expect(isBlankState(fresh, MONTH)).toBe(true);
    expect(isBlankState({ ...fresh, assets: [asset()] }, MONTH)).toBe(false);
  });

  it("should give imported assets fresh ids unless the id is already owned", () => {
    const remapped = remapIdsForImport(withAssets([asset()]), withAssets([]), () => "40000000-0000-4000-8000-000000000001");
    expect(remapped.assets[0].id).toBe("40000000-0000-4000-8000-000000000001");
    expect(remapIdsForImport(withAssets([asset()]), withAssets([asset()])).assets[0].id).toBe(A1);
  });
});

describe("asset persistence", () => {
  it("should map assets to rows and back without loss", () => {
    const state = withAssets([asset()]);
    const rows = stateToRows(state, USER);
    expect(rows.assets[0]).toMatchObject({ id: A1, user_id: USER, category: "gold", value_satang: 4_250_050, note: "2 บาท" });
    expect(rowsToState(rows)?.assets).toEqual([asset()]);
  });

  it("should drop malformed history entries when a row is read", () => {
    const rows = stateToRows(withAssets([asset()]), USER);
    rows.assets[0] = { ...rows.assets[0], value_history: [{ month: "2026-13", valueSatang: 1 }, { month: "2026-11", valueSatang: -1 }, "x", { month: "2026-11", valueSatang: 5 }] };
    expect(rowsToState(rows)?.assets[0].history).toEqual([{ month: "2026-11", valueSatang: 5 }]);
    rows.assets[0] = { ...rows.assets[0], value_history: [{ month: "2026-11", valueSatang: 3 }, { month: "2026-09", valueSatang: 1 }, { month: "2026-11", valueSatang: 4 }] };
    expect(rowsToState(rows)?.assets[0].history).toEqual([{ month: "2026-09", valueSatang: 1 }, { month: "2026-11", valueSatang: 4 }]);
    rows.assets[0] = { ...rows.assets[0], value_history: null };
    expect(rowsToState(rows)?.assets[0].history).toEqual([]);
  });

  it("should upsert only the changed asset and delete a removed one when saving a diff", async () => {
    const fake = fakeSupabase();
    const before = withAssets([asset()]);
    await saveState(fake.client, USER, null, before, knownIdsOf(withAssets([])));
    expect(fake.ids("assets")).toEqual([A1]);
    fake.calls.length = 0;
    const edited = { ...before, assets: [asset({ valueSatang: 5 })] };
    await saveState(fake.client, USER, before, edited);
    expect(fake.calls.filter((c) => c.table === "assets")).toEqual([{ op: "upsert", table: "assets", rows: 1 }]);
    expect(fake.table("assets").get(A1)?.value_satang).toBe(5);
    await saveState(fake.client, USER, edited, { ...edited, assets: [] });
    expect(fake.ids("assets")).toEqual([]);
    const loaded = await loadState(fake.client, USER);
    expect(loaded?.assets).toEqual([]);
  });

  it("should load assets from the cloud when the table has rows", async () => {
    const fake = fakeSupabase();
    const state = withAssets([asset()]);
    await saveState(fake.client, USER, null, state, knownIdsOf(withAssets([])));
    expect((await loadState(fake.client, USER))?.assets).toEqual([asset()]);
  });

  it.each(["PGRST205", "42P01"])("should load the rest of the account with no assets when the assets table is missing (%s)", async (code) => {
    const fake = fakeSupabase();
    await saveState(fake.client, USER, null, withAssets([]), knownIdsOf(withAssets([])));
    const client = missingAssetsTable(fake.client, code);
    const loaded = await loadState(client, USER);
    expect(loaded?.assets).toEqual([]);
    expect(loaded?.debts.length).toBeGreaterThan(0);
  });

  it("should still fail the load when reading assets fails for a transient reason", async () => {
    const fake = fakeSupabase();
    await saveState(fake.client, USER, null, withAssets([]), knownIdsOf(withAssets([])));
    await expect(loadState(missingAssetsTable(fake.client, "PGRST301"), USER)).rejects.toThrow();
  });

  it("should refuse only the asset row and save the rest when the assets table is missing on save", async () => {
    const fake = fakeSupabase();
    const before = withAssets([]);
    await saveState(fake.client, USER, null, before, knownIdsOf(before));
    const client = missingAssetsTable(fake.client, "PGRST205");
    const after = { ...before, assets: [asset()], settings: { ...before.settings, minReserveSatang: 123 } };
    const error = await saveState(client, USER, before, after).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaveFailedError);
    const failed = error as SaveFailedError;
    expect(failed.failures.map((f) => [f.table, f.id])).toEqual([["assets", A1]]);
    expect(failed.userMessage).toContain('สินทรัพย์ "ทองคำแท่ง"');
    expect(fake.table("user_settings").get(USER)?.min_reserve_satang).toBe(123);
  });
});

function missingAssetsTable(client: Client, code: string): Client {
  const error = { message: 'Could not find the table "public.assets" in the schema cache', code };
  const page = { data: null, error, status: 404 };
  const query = { eq: () => query, in: () => query, order: () => query, range: async () => page };
  const failing = {
    select: () => query,
    upsert: () => Object.assign(Promise.resolve({ error, status: 404 }), { select: async () => ({ data: null, error }) }),
    delete: () => ({ eq: () => Object.assign(Promise.resolve({ error, status: 404 }), { in: async () => ({ error, status: 404 }) }) }),
  };
  return { from: (name: string) => (name === "assets" ? failing : client.from(name as never)) } as unknown as Client;
}
