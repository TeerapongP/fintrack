import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFLICT_MESSAGE, IMPORT_UNFINISHED_MESSAGE, LOCAL_KEY, serializeLocalState, type CloudDeps } from "@/features/finance/data/persist-storage";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import { parseImport } from "@/features/finance/domain/serialization";
import type { AppState } from "@/features/finance/domain/types";
import { createCloudStore, createLocalStore, type BrowserDeps } from "@/features/finance/store/create-stores";
import { SaveFailedError, type SaveFailure } from "@/features/finance/data/repository";
import { IMPORT_UNSAVED_MESSAGE, REJECTED_EDIT_MESSAGE, UPLOAD_UNSAVED_MESSAGE } from "@/features/finance/store/store";
import { syncErrorText } from "@/features/finance/data/sync";
import { createNov2026State } from "./fixtures/nov-2026";
import { TODAY } from "./helpers/clock";

const NOW = new Date("2026-11-24T00:00:00Z");
const USER = "00000000-0000-4000-8000-000000000001";
const DECLINED_KEY = `fintrack:upload-declined:${USER}`;

function browser(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const storage = {
    getItem: vi.fn((k: string) => files.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void files.set(k, v)),
    removeItem: vi.fn((k: string) => void files.delete(k)),
  };
  let fire: (change: { key: string | null; newValue: string | null }) => void = () => {};
  const subscribeStorage = vi.fn((listener: typeof fire) => {
    fire = listener;
    return () => {};
  });
  const deps: BrowserDeps = { storage: () => storage, subscribeStorage };
  return { files, storage, deps, fire: (c: Parameters<typeof fire>[0]) => fire(c) };
}

function cloudDeps(over: Partial<CloudDeps> = {}): Parameters<typeof createCloudStore>[2] {
  return {
    getClient: () => ({}) as never,
    save: vi.fn(async () => {}),
    createSettings: vi.fn(async () => true),
    ...over,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a halted cloud persister", () => {
  async function haltedStore() {
    const createSettings = vi.fn(async () => false);
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, browser().deps, cloudDeps({ createSettings }), TODAY);
    store.getState().updateSettings({ minReserveSatang: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    return store;
  }

  it("should not promise an automatic retry in the banner, since a halted persister never retries", async () => {
    const store = await haltedStore();
    const text = syncErrorText(store.getState().syncMessage, store.getState().backend);
    expect(text).toBe(CONFLICT_MESSAGE);
    expect(text).not.toContain("ระบบจะลองใหม่อัตโนมัติ");
  });

  it("should promise a retry in the banner only when the persister really retries", async () => {
    const save = vi.fn().mockRejectedValue(new Error("offline"));
    const store = createCloudStore({ kind: "ready", userId: USER, state: createNov2026State(NOW) }, browser().deps, cloudDeps({ save }), TODAY);
    store.getState().updateSettings({ minReserveSatang: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(syncErrorText(store.getState().syncMessage, "cloud")).toContain("ระบบจะลองใหม่อัตโนมัติ");
  });

  it("should refuse later edits with an error status and a toast, leaving the screen state unchanged", async () => {
    const store = await haltedStore();
    expect(store.getState().syncStatus).toBe("error");
    const before = store.getState().state;
    store.getState().updateSettings({ minReserveSatang: 99 });
    expect(store.getState().state).toBe(before);
    expect(store.getState().syncMessage).toBe(CONFLICT_MESSAGE);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "error", text: REJECTED_EDIT_MESSAGE });
  });

  it("should report a rejected edit through the action's own return value", async () => {
    const store = await haltedStore();
    expect(store.getState().upsertTransaction({
      id: "t", type: "expense", amountSatang: 100, occurredAt: "2026-11-24T10:00", categoryId: "food", paymentMethod: "",
      note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web",
    })).toBe(REJECTED_EDIT_MESSAGE);
    expect(store.getState().state.transactions).toHaveLength(0);
    expect(store.getState().run((s) => ({ ok: true, state: { ...s, goals: [] } }), "ok")).toBe(false);
  });

  it("should not report a replace as saved", async () => {
    const store = await haltedStore();
    expect(await store.getState().replaceState(createNov2026State(NOW))).toBe(false);
    expect(await store.getState().resetAll()).toBe(false);
  });
});

describe("import in cloud mode", () => {
  it("should resolve true only after the first diff save finished and show the imported state at once", async () => {
    const save = vi.fn<CloudDeps["save"]>(async () => {});
    const start = createEmptyState(NOW);
    const store = createCloudStore({ kind: "ready", userId: USER, state: start }, browser().deps, cloudDeps({ save }), TODAY);
    const next = createNov2026State(NOW);
    const epoch = store.getState().replaceEpoch;
    const pending = store.getState().replaceState(next);
    // Cloud mode regenerates every id once before saving, so the screen holds the same data under new ids.
    const shown = store.getState().state;
    expect(shown.debts.map((d) => d.code)).toEqual(next.debts.map((d) => d.code));
    expect(shown.debts.some((d) => next.debts.some((n) => n.id === d.id))).toBe(false);
    expect(store.getState().replaceEpoch).toBe(epoch + 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][2]).toBe(start);
    expect(save.mock.calls[0][3]).toBe(shown);
    expect(store.getState().syncStatus).toBe("saved");
  });

  it("should warn not to close the page while the import retries, keep the screen, and resolve true once a retry saved it", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const store = createCloudStore({ kind: "ready", userId: USER, state: createEmptyState(NOW) }, browser().deps, cloudDeps({ save }), TODAY);
    const result = store.getState().replaceState(createNov2026State(NOW));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe(false);
    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().syncMessage).toContain(IMPORT_UNFINISHED_MESSAGE);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "error", text: IMPORT_UNSAVED_MESSAGE });
    expect(store.getState().state.debts).toHaveLength(17);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][3]).toBe(save.mock.calls[0][3]);
    expect(store.getState().syncStatus).toBe("saved");
    expect(store.getState().syncMessage).toBeNull();
  });

  it("should confirm a reset only once it was saved, and keep the retry going after a failure", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const store = createCloudStore({ kind: "ready", userId: USER, state: createNov2026State(NOW) }, browser().deps, cloudDeps({ save }), TODAY);
    const reset = store.getState().resetAll();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await reset).toBe(false);
    expect(store.getState().toasts.some((t) => t.text === "รีเซ็ตข้อมูลเป็นค่าว่างแล้ว")).toBe(false);
    expect(store.getState().state.debts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.getState().syncStatus).toBe("saved");
    expect(await store.getState().resetAll()).toBe(true);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "info", text: "รีเซ็ตข้อมูลเป็นค่าว่างแล้ว" });
  });

  it("should resolve true in local mode once the browser stored it, false when the write failed", async () => {
    const b = browser();
    const store = createLocalStore(b.deps, TODAY);
    expect(await store.getState().replaceState(createNov2026State(NOW))).toBe(true);
    expect(b.files.has(LOCAL_KEY)).toBe(true);
    b.storage.setItem.mockImplementationOnce(() => { throw new Error("quota"); });
    expect(await store.getState().replaceState(createEmptyState(NOW))).toBe(false);
    expect(store.getState().syncStatus).toBe("error");
  });
});

describe("migration prompt outcomes", () => {
  const localRaw = () => serializeLocalState(createNov2026State(NOW));
  const open = (initial: Record<string, string>, state: AppState | null = null, over: Partial<CloudDeps> = {}) => {
    const b = browser(initial);
    return { b, store: createCloudStore({ kind: "ready", userId: USER, state }, b.deps, cloudDeps(over), TODAY) };
  };

  it("should treat dismissal as later: nothing written, prompt gone, offer still available", () => {
    const { b, store } = open({ [LOCAL_KEY]: localRaw() });
    store.getState().postponeMigration();
    expect(store.getState().migration).toBe("later");
    expect(store.getState().migrationOffered).toBe(true);
    expect(b.storage.setItem).not.toHaveBeenCalled();
    expect(open({ [LOCAL_KEY]: localRaw() }).store.getState().migration).toBe("prompt");
  });

  it("should write the flag only for the explicit keep-local choice", () => {
    const { b, store } = open({ [LOCAL_KEY]: localRaw() });
    store.getState().declineMigration();
    expect(b.files.get(DECLINED_KEY)).toBe("1");
    expect(store.getState().migration).toBe("declined");
  });

  it("should let the settings button clear the flag and ask again after a decline", () => {
    const { b, store } = open({ [LOCAL_KEY]: localRaw(), [DECLINED_KEY]: "1" });
    expect(store.getState().migration).toBe("none");
    expect(store.getState().migrationOffered).toBe(true);
    store.getState().reopenMigration();
    expect(b.files.has(DECLINED_KEY)).toBe(false);
    expect(store.getState().migration).toBe("prompt");
  });

  it("should show the export hint, not an upload prompt, when the cloud already has data", () => {
    const cloud = createEmptyState(NOW);
    cloud.settings.netSalarySatang = 123;
    const save = vi.fn();
    const { store } = open({ [LOCAL_KEY]: localRaw() }, cloud, { save });
    expect(store.getState().migration).toBe("hint");
    expect(store.getState().migrationOffered).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("should upload nothing, delete nothing and keep the local copy when the account has data, however the user asks", async () => {
    const cloud = createEmptyState(NOW);
    cloud.settings.netSalarySatang = 123;
    const save = vi.fn<CloudDeps["save"]>(async () => {});
    const raw = localRaw();
    const { b, store } = open({ [LOCAL_KEY]: raw, [DECLINED_KEY]: "1" }, cloud, { save });
    expect(store.getState().migration).toBe("none");
    store.getState().reopenMigration();
    expect(store.getState().migration).toBe("hint");
    await store.getState().acceptMigration();
    expect(store.getState().migration).toBe("hint");
    expect(save).not.toHaveBeenCalled();
    expect(store.getState().state).toBe(cloud);
    expect(b.files.get(LOCAL_KEY)).toBe(raw);
    expect(b.files.has(DECLINED_KEY)).toBe(true);
  });

  it("should hand out the local copy as the app's export file without deleting it", () => {
    const cloud = createEmptyState(NOW);
    cloud.settings.netSalarySatang = 123;
    const raw = localRaw();
    const { b, store } = open({ [LOCAL_KEY]: raw }, cloud);
    const exported = parseImport(store.getState().localCopyJson() ?? "");
    expect(exported.ok && exported.state.debts).toHaveLength(17);
    expect(exported.ok && exported.state.transactions).toEqual(createNov2026State(NOW).transactions);
    expect(b.files.get(LOCAL_KEY)).toBe(raw);
    expect(open({}, cloud).store.getState().localCopyJson()).toBeNull();
  });

  it("should close the hint as later without writing the declined flag, and let the settings button show it again", () => {
    const cloud = createEmptyState(NOW);
    cloud.settings.netSalarySatang = 123;
    const { b, store } = open({ [LOCAL_KEY]: localRaw() }, cloud);
    store.getState().postponeMigration();
    expect(store.getState().migration).toBe("later");
    expect(b.storage.setItem).not.toHaveBeenCalled();
    expect(b.files.has(DECLINED_KEY)).toBe(false);
    store.getState().reopenMigration();
    expect(store.getState().migration).toBe("hint");
    expect(b.storage.setItem).not.toHaveBeenCalled();
  });

  it("should upload a blank account as a plain upload and clear the local copy only after the save", async () => {
    let finish: () => void = () => {};
    const save = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const { b, store } = open({ [LOCAL_KEY]: localRaw() }, createEmptyState(NOW), { save });
    expect(store.getState().migration).toBe("prompt");
    const accepted = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(5);
    expect(b.files.has(LOCAL_KEY)).toBe(true);
    expect(store.getState().migration).toBe("uploading");
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    await accepted;
    expect(save).toHaveBeenCalledTimes(1);
    expect(store.getState().migration).toBe("done");
    expect(store.getState().state.debts).toHaveLength(17);
    expect(b.files.has(LOCAL_KEY)).toBe(false);
  });

  it("should keep the local copy while the upload is not saved, and delete it by itself when the persister's retry saved it", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const { b, store } = open({ [LOCAL_KEY]: localRaw() }, null, { save });
    const accepted = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(1000);
    await accepted;
    expect(store.getState().migration).toBe("later");
    expect(store.getState().state.debts).toHaveLength(17);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "error", text: UPLOAD_UNSAVED_MESSAGE });
    expect(b.files.has(LOCAL_KEY)).toBe(true);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][3]).toBe(save.mock.calls[0][3]);
    expect(store.getState().syncStatus).toBe("saved");
    expect(save).toHaveBeenCalledTimes(2);
    expect(store.getState().migration).toBe("done");
    expect(store.getState().migrationOffered).toBe(false);
    expect(b.files.has(LOCAL_KEY)).toBe(false);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "success", text: "นำข้อมูลในเครื่องขึ้นบัญชีแล้ว" });
  });

  it("should delete the local copy once when the user confirms again right after the retry saved it", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const { b, store } = open({ [LOCAL_KEY]: localRaw() }, null, { save });
    const accepted = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(1000);
    await accepted;
    store.getState().reopenMigration();
    const again = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(1000);
    await again;
    expect(save).toHaveBeenCalledTimes(2);
    expect(store.getState().migration).toBe("done");
    expect(b.files.has(LOCAL_KEY)).toBe(false);
    expect(store.getState().toasts.filter((t) => t.text === "นำข้อมูลในเครื่องขึ้นบัญชีแล้ว")).toHaveLength(1);
  });

  it("should keep the local copy, show the Thai reason and not retry when the database refuses a row of the upload", async () => {
    const failure: SaveFailure = { table: "goals", op: "upsert", id: "g1", label: 'เป้าหมาย "A"', detail: "check", code: "23514" };
    const cloud = createEmptyState(NOW);
    const save = vi.fn().mockRejectedValue(new SaveFailedError([failure], cloud, 3));
    const { b, store } = open({ [LOCAL_KEY]: localRaw(), [DECLINED_KEY]: "1" }, cloud, { save });
    store.getState().reopenMigration();
    const accepted = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(1000);
    await accepted;
    expect(store.getState().migration).toBe("later");
    expect(b.files.has(LOCAL_KEY)).toBe(true);
    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().syncMessage).toContain('เป้าหมาย "A"');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("should not offer a local copy that fails validation, so a refused upload cannot loop", async () => {
    const broken = createNov2026State(NOW);
    const first = broken.payments[0] ?? {
      id: "00000000-0000-4000-8000-0000000000a1", debtId: broken.debts[0].id, month: "2026-11", kind: "installment" as const,
      amountSatang: 100, discountSatang: 0, paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web" as const,
    };
    broken.payments = [first, { ...first, id: "00000000-0000-4000-8000-0000000000a2" }];
    const save = vi.fn();
    const { store } = open({ [LOCAL_KEY]: serializeLocalState(broken) }, null, { save });
    expect(store.getState().migration).toBe("none");
    expect(store.getState().migrationOffered).toBe(false);
    expect(store.getState().migrationNotice).toContain("นำขึ้นบัญชีไม่ได้");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).not.toHaveBeenCalled();
  });

  it("should treat a cloud row created by issue_link_code (settings only, no goals) as empty and still prompt", () => {
    const row = { ...createEmptyState(NOW), goals: [] };
    expect(open({ [LOCAL_KEY]: localRaw() }, row).store.getState().migration).toBe("prompt");
  });
});

describe("adopting another tab's state", () => {
  it("should bump the replace epoch so forms seeded from the old state remount", () => {
    const b = browser();
    const store = createLocalStore(b.deps, TODAY);
    const stop = store.subscribe(() => {});
    const epoch = store.getState().replaceEpoch;
    const theirs = createNov2026State(NOW);
    b.fire({ key: LOCAL_KEY, newValue: serializeLocalState(theirs) });
    expect(store.getState().state).toEqual(theirs);
    expect(store.getState().replaceEpoch).toBe(epoch + 1);
    stop();
  });

  it("should adopt a value written while unsubscribed exactly once when React subscribes, unsubscribes and subscribes again", () => {
    const b = browser({ [LOCAL_KEY]: serializeLocalState(createEmptyState(NOW)) });
    const store = createLocalStore(b.deps, TODAY);
    const initial = store.getState().state;
    const epoch = store.getState().replaceEpoch;

    const stopFirst = store.subscribe(() => {});
    expect(store.getState().state).toBe(initial);
    expect(store.getState().replaceEpoch).toBe(epoch);
    stopFirst();

    const theirs = createNov2026State(NOW);
    b.files.set(LOCAL_KEY, serializeLocalState(theirs));
    const notified = vi.fn();
    const stopSecond = store.subscribe(notified);
    expect(store.getState().state).toEqual(theirs);
    expect(store.getState().replaceEpoch).toBe(epoch + 1);
    expect(notified).toHaveBeenCalledTimes(1);
    stopSecond();

    const stopThird = store.subscribe(() => {});
    expect(store.getState().replaceEpoch).toBe(epoch + 1);
    stopThird();
    expect(b.storage.setItem).not.toHaveBeenCalled();
  });
});

describe("local storage probing", () => {
  it("should not write or remove anything while the store is created", () => {
    const b = browser();
    b.storage.setItem.mockImplementation(() => { throw new Error("must not write"); });
    b.storage.removeItem.mockImplementation(() => { throw new Error("must not remove"); });
    const store = createLocalStore(b.deps, TODAY);
    expect(store.getState().persistenceOk).toBe(true);
    expect(b.storage.setItem).not.toHaveBeenCalled();
    expect(b.storage.removeItem).not.toHaveBeenCalled();
  });

  it("should flag the device as unable to keep data after a failed write and clear it after a good one", () => {
    const b = browser();
    const store = createLocalStore(b.deps, TODAY);
    b.storage.setItem.mockImplementationOnce(() => { throw new Error("quota"); });
    store.getState().updateSettings({ minReserveSatang: 1 });
    expect(store.getState().persistenceOk).toBe(false);
    store.getState().updateSettings({ minReserveSatang: 2 });
    expect(store.getState().persistenceOk).toBe(true);
  });

  it("should report unusable storage when reading it throws", () => {
    const deps: BrowserDeps = {
      storage: () => ({ getItem: () => { throw new Error("denied"); }, setItem: vi.fn(), removeItem: vi.fn() }),
      subscribeStorage: () => () => {},
    };
    expect(createLocalStore(deps, TODAY).getState().persistenceOk).toBe(false);
  });
});

describe("an import with rows the database refuses", () => {
  const refusal = (id: string): SaveFailure => ({ table: "goals", op: "upsert", id, label: 'เป้าหมาย "Big"', detail: "range", code: "22003" });

  it("should keep the screen, toast that it is not fully saved, show the Thai reason and not retry the refused row", async () => {
    const confirmed = createNov2026State(NOW);
    const imported = { ...createNov2026State(NOW), goals: [] };
    const save = vi.fn().mockRejectedValue(new SaveFailedError([refusal("g-x")], confirmed, 5));
    const store = createCloudStore({ kind: "ready", userId: USER, state: confirmed }, browser().deps, cloudDeps({ save }), TODAY);
    const pending = store.getState().replaceState(imported);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe(false);
    expect(store.getState().state.goals).toHaveLength(0);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "error", text: IMPORT_UNSAVED_MESSAGE });
    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().syncMessage).toContain("ตัวเลขหรือค่าที่กรอกอยู่นอกช่วง");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("should bump the replace epoch once so forms remount with the imported values", async () => {
    const store = createCloudStore({ kind: "ready", userId: USER, state: createNov2026State(NOW) }, browser().deps, cloudDeps(), TODAY);
    const pending = store.getState().replaceState(createEmptyState(NOW));
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    expect(store.getState().replaceEpoch).toBe(1);
  });

  it("should send new ids for a file from another account but keep ids the current state already owns", async () => {
    const mine = createNov2026State(NOW);
    const save = vi.fn<CloudDeps["save"]>(async () => {});
    const store = createCloudStore({ kind: "ready", userId: USER, state: mine }, browser().deps, cloudDeps({ save }), TODAY);
    const foreign = createNov2026State(NOW);
    foreign.debts = foreign.debts.map((d, i) => (i === 0 ? { ...mine.debts[0] } : d));
    const pending = store.getState().replaceState(foreign);
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    const sent = save.mock.calls[0][3];
    expect(sent.debts[0].id).toBe(mine.debts[0].id);
    expect(sent.debts[1].id).not.toBe(foreign.debts[1].id);
    expect(sent.debts[1].code).toBe(foreign.debts[1].code);
  });
});

describe("edits while an import is saving", () => {
  it("should accept edits while the import save is pending and save the newest state with the import", async () => {
    let finish: () => void = () => {};
    const save = vi.fn<CloudDeps["save"]>(() => new Promise<void>((resolve) => { finish = resolve; }));
    const store = createCloudStore({ kind: "ready", userId: USER, state: createNov2026State(NOW) }, browser().deps, cloudDeps({ save }), TODAY);
    const pending = store.getState().replaceState(createEmptyState(NOW));
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getState().syncStatus).toBe("saving");
    expect(store.getState().syncMessage).toBe(IMPORT_UNFINISHED_MESSAGE);

    store.getState().updateSettings({ minReserveSatang: 123 });
    expect(store.getState().state.settings.minReserveSatang).toBe(123);
    expect(store.getState().toasts.some((t) => t.text === REJECTED_EDIT_MESSAGE)).toBe(false);

    finish();
    await vi.advanceTimersByTimeAsync(1000);
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][3].settings.minReserveSatang).toBe(123);
    expect(store.getState().syncStatus).toBe("saved");
  });
});

describe("the date the server rendered with", () => {
  it("should use the date handed over by the server, not the client clock, for the first render", () => {
    const store = createCloudStore({ kind: "ready", userId: USER, state: createNov2026State(NOW) }, browser().deps, cloudDeps(), "2026-12-01");
    expect(store.getState().today).toBe("2026-12-01");
    expect(store.getState().selectedMonth).toBe("2026-12");
  });

  it("should pass it to the local store too", () => {
    const store = createLocalStore(browser().deps, "2027-01-31");
    expect(store.getState().today).toBe("2027-01-31");
    expect(store.getState().selectedMonth).toBe("2027-01");
  });
});
