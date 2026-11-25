import { describe, expect, it, vi } from "vitest";
import { resolveCloudBoot, LOAD_BACKOFF_MS } from "@/features/finance/data/boot";
import { LOCAL_KEY, serializeLocalState, type CloudDeps, type Persister } from "@/features/finance/data/persist-storage";
import { SaveFailedError } from "@/features/finance/data/repository";
import { createEmptyState, isBlankState } from "@/features/finance/domain/empty-state";
import { addReceivable } from "@/features/finance/domain/receivables";
import type { AppState, Receivable } from "@/features/finance/domain/types";
import { createCloudStore, createLocalStore, type BrowserDeps } from "@/features/finance/store/create-stores";
import { createFintrackStore, REJECTED_EDIT_MESSAGE } from "@/features/finance/store/store";
import { createNov2026State } from "./fixtures/nov-2026";
import { MONTH, TODAY } from "./helpers/clock";

const NOW = new Date("2026-11-24T00:00:00Z");
const USER = "00000000-0000-4000-8000-000000000001";

function fakePersister(accepts = true) {
  const persist = vi.fn((): boolean => accepts);
  const flush = vi.fn(async () => true);
  const persister: Persister = { persist, flush };
  return { persister, persist, flush };
}

const receivable = (over: Partial<Receivable> = {}): Receivable => ({
  id: crypto.randomUUID(), person: "เปา", description: "", principalSatang: 50000, lentOn: "2026-11-20",
  dueDate: null, createdAt: "2026-11-20T00:00:00.000Z", ...over,
});

describe("store actions persist from inside the action", () => {
  it("should call persist with the new state and kind edit for an edit and import for a reset", () => {
    const { persister, persist } = fakePersister();
    const store = createFintrackStore(createNov2026State(NOW), () => persister, { today: TODAY });
    expect(persist).not.toHaveBeenCalled();
    store.getState().updateSettings({ minReserveSatang: 1 });
    expect(persist).toHaveBeenLastCalledWith(store.getState().state, "edit");
    const epoch = store.getState().replaceEpoch;
    store.getState().resetAll();
    expect(persist).toHaveBeenLastCalledWith(store.getState().state, "import");
    expect(store.getState().replaceEpoch).toBe(epoch + 1);
  });

  it("should leave the screen unchanged and toast when the persister refuses an edit", () => {
    const { persister, persist } = fakePersister(false);
    const initial = createNov2026State(NOW);
    const store = createFintrackStore(initial, () => persister, { today: TODAY });
    store.getState().updateSettings({ minReserveSatang: 1 });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(store.getState().state).toBe(initial);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: "error", text: REJECTED_EDIT_MESSAGE });
    expect(store.getState().upsertTransaction({
      id: "t", type: "expense", amountSatang: 100, occurredAt: "2026-11-24T10:00", categoryId: "food", paymentMethod: "",
      note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web",
    })).toBe(REJECTED_EDIT_MESSAGE);
    expect(store.getState().state).toBe(initial);
    expect(store.getState().run((s) => ({ ok: true, state: { ...s, goals: [] } }), "ok")).toBe(false);
  });

  it("should not persist when a command is rejected", () => {
    const { persister, persist } = fakePersister();
    const store = createFintrackStore(createNov2026State(NOW), () => persister, { today: TODAY });
    expect(store.getState().receive("00000000-0000-4000-8000-0000000000ff", 100, "2026-11-24")).toBe(false);
    expect(persist).not.toHaveBeenCalled();
    expect(store.getState().toasts.at(-1)?.kind).toBe("error");
  });

  it("should watch other tabs only while the store is subscribed and not write their state back", () => {
    const detach = vi.fn();
    let push: (s: AppState) => void = () => {};
    const watchExternal = vi.fn((onState: (s: AppState) => void) => { push = onState; return detach; });
    const persist = vi.fn((): boolean => true);
    const store = createFintrackStore(createEmptyState(NOW), () => ({ persist, flush: async () => true, watchExternal }), { today: TODAY });
    expect(watchExternal).not.toHaveBeenCalled();
    const stopA = store.subscribe(() => {});
    const stopB = store.subscribe(() => {});
    expect(watchExternal).toHaveBeenCalledTimes(1);
    const theirs = createNov2026State(NOW);
    push(theirs);
    expect(store.getState().state).toBe(theirs);
    expect(persist).not.toHaveBeenCalled();
    stopA();
    expect(detach).not.toHaveBeenCalled();
    stopB();
    expect(detach).toHaveBeenCalledTimes(1);
  });
});

describe("addReceivable validation", () => {
  const state = createEmptyState(NOW);
  const run = (over: Partial<Receivable>) => addReceivable(state, receivable(over), "2026-11-24");

  it("should accept a valid receivable and append it", () => {
    const r = run({});
    expect(r.ok && r.state.receivables).toHaveLength(1);
  });

  it.each<[string, Partial<Receivable>, string]>([
    ["principal is zero", { principalSatang: 0 }, "จำนวนเงิน"],
    ["principal is fractional", { principalSatang: 10.5 }, "จำนวนเงิน"],
    ["lentOn is malformed", { lentOn: "20/11/2026" }, "วันที่ให้ยืม"],
    ["lentOn is not a real date", { lentOn: "2026-02-31" }, "วันที่ให้ยืม"],
    ["lentOn is tomorrow in Bangkok", { lentOn: "2026-11-25" }, "อนาคต"],
    ["dueDate is malformed", { dueDate: "soon" }, "กำหนดรับคืน"],
    ["person is blank", { person: "  " }, "ชื่อ"],
  ])("should return a Thai error when %s", (_name, over, fragment) => {
    const r = run(over);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain(fragment);
  });

  it("should accept lending today and reject a duplicate id", () => {
    expect(run({ lentOn: "2026-11-24" }).ok).toBe(true);
    const first = receivable();
    const withFirst = { ...state, receivables: [first] };
    expect(addReceivable(withFirst, first, "2026-11-24").ok).toBe(false);
  });

  it("should leave the store untouched and toast when the store action is rejected", () => {
    const { persister, persist } = fakePersister();
    const store = createFintrackStore(state, () => persister, { today: TODAY });
    expect(store.getState().addReceivable(receivable({ principalSatang: 0 }))).toBe(false);
    expect(store.getState().state.receivables).toEqual([]);
    expect(persist).not.toHaveBeenCalled();
  });
});

describe("isBlankState", () => {
  it("should treat the empty state as blank and any user data as not blank", () => {
    expect(isBlankState(createEmptyState(NOW), "2026-11")).toBe(true);
    expect(isBlankState(createNov2026State(NOW), "2026-11")).toBe(false);
    const edited = createEmptyState(NOW);
    edited.settings.netSalarySatang = 1;
    expect(isBlankState(edited, "2026-11")).toBe(false);
  });
});

describe("resolveCloudBoot", () => {
  const clientWith = (user: { id: string } | null, error: { name: string; message: string } | null = null) =>
    ({ auth: { getUser: async () => ({ data: { user }, error }) } }) as never;
  const noSleep = { sleep: vi.fn(async () => {}) };

  it("should report ready with state null for an account with no settings row", async () => {
    const boot = await resolveCloudBoot(clientWith({ id: USER }), { ...noSleep, load: vi.fn(async () => null) });
    expect(boot).toEqual({ kind: "ready", userId: USER, state: null });
  });

  it("should return the loaded state", async () => {
    const state = createNov2026State(NOW);
    expect(await resolveCloudBoot(clientWith({ id: USER }), { ...noSleep, load: vi.fn(async () => state) })).toEqual({
      kind: "ready", userId: USER, state,
    });
  });

  it("should retry a failed read with bounded backoff and then succeed", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("blip")).mockResolvedValue(null);
    const sleep = vi.fn(async () => {});
    const boot = await resolveCloudBoot(clientWith({ id: USER }), { sleep, load });
    expect(boot?.kind).toBe("ready");
    expect(sleep).toHaveBeenCalledWith(LOAD_BACKOFF_MS[0]);
  });

  it("should report an error, never an empty account, when every attempt fails", async () => {
    const load = vi.fn().mockRejectedValue(new Error("down"));
    const boot = await resolveCloudBoot(clientWith({ id: USER }), { ...noSleep, load });
    expect(boot).toEqual({ kind: "error", message: "โหลดข้อมูลจากบัญชีไม่สำเร็จ" });
    expect(load).toHaveBeenCalledTimes(LOAD_BACKOFF_MS.length + 1);
  });

  it("should return null when nobody is signed in and an error when auth itself failed", async () => {
    const deps = { ...noSleep, load: vi.fn() };
    expect(await resolveCloudBoot(clientWith(null, { name: "AuthSessionMissingError", message: "x" }), deps)).toBeNull();
    expect((await resolveCloudBoot(clientWith(null, { name: "AuthRetryableFetchError", message: "net" }), deps))?.kind).toBe("error");
    expect(deps.load).not.toHaveBeenCalled();
  });
});

function browser(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const storage = {
    getItem: vi.fn((k: string) => files.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void files.set(k, v)),
    removeItem: vi.fn((k: string) => void files.delete(k)),
  };
  const deps: BrowserDeps = { storage: () => storage, subscribeStorage: () => () => {} };
  return { files, storage, deps };
}

function cloudDeps(over: { save?: unknown } = {}): Parameters<typeof createCloudStore>[2] {
  return {
    getClient: () => ({}) as never,
    save: (over.save ?? vi.fn(async () => {})) as CloudDeps["save"],
    createSettings: vi.fn(async () => true),
  };
}

describe("local to cloud migration on sign in", () => {
  const local = () => createNov2026State(NOW);

  it("should offer the upload when the cloud account has no data and this browser does", () => {
    const { deps } = browser({ [LOCAL_KEY]: serializeLocalState(local()) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, deps, cloudDeps(), TODAY);
    expect(store.getState().migration).toBe("prompt");
    expect(store.getState().state).toSatisfy((s: AppState) => isBlankState(s, MONTH));
  });

  it("should offer the upload when the cloud row exists but is still blank", () => {
    const { deps } = browser({ [LOCAL_KEY]: serializeLocalState(local()) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: createEmptyState(NOW) }, deps, cloudDeps(), TODAY);
    expect(store.getState().migration).toBe("prompt");
  });

  it("should delete the local copy only after the cloud save succeeded", async () => {
    const { deps, files, storage } = browser({ [LOCAL_KEY]: serializeLocalState(local()) });
    let finish: () => void = () => {};
    const save = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, deps, cloudDeps({ save }), TODAY);
    vi.useFakeTimers();
    const pending = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(5);
    expect(store.getState().migration).toBe("uploading");
    expect(files.has(LOCAL_KEY)).toBe(true);
    expect(storage.removeItem).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(5);
    await pending;
    vi.useRealTimers();
    expect(save).toHaveBeenCalledTimes(1);
    expect(files.has(LOCAL_KEY)).toBe(false);
    expect(store.getState().migration).toBe("done");
    expect(store.getState().state.debts).toHaveLength(17);
  });

  it("should keep the local copy intact and offer the upload again later when the cloud refuses a row for good", async () => {
    const { deps, files } = browser({ [LOCAL_KEY]: serializeLocalState(local()) });
    const failure = { table: "goals", op: "upsert", id: "g1", label: "g", detail: "dup", code: "23505" } as const;
    const save = vi.fn().mockRejectedValue(new SaveFailedError([failure], null, 0));
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, deps, cloudDeps({ save }), TODAY);
    vi.useFakeTimers();
    const pending = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    vi.useRealTimers();
    expect(files.has(LOCAL_KEY)).toBe(true);
    expect(store.getState().migration).toBe("later");
    expect(store.getState().toasts.at(-1)?.kind).toBe("error");
    expect(store.getState().state.debts).toHaveLength(17);
    expect(store.getState().replaceEpoch).toBe(1);
  });

  it("should neither upload nor delete when the user keeps the data local only", () => {
    const raw = serializeLocalState(local());
    const { deps, files } = browser({ [LOCAL_KEY]: raw });
    const save = vi.fn();
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, deps, cloudDeps({ save }), TODAY);
    store.getState().declineMigration();
    expect(store.getState().migration).toBe("declined");
    expect(save).not.toHaveBeenCalled();
    expect(files.get(LOCAL_KEY)).toBe(raw);
    expect([...files.keys()].filter((k) => k !== LOCAL_KEY)).toEqual([`fintrack:upload-declined:${USER}`]);
  });

  it("should not ask again on a later visit after the user declined", () => {
    const { deps } = browser({
      [LOCAL_KEY]: serializeLocalState(local()), [`fintrack:upload-declined:${USER}`]: "1",
    });
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, deps, cloudDeps(), TODAY);
    expect(store.getState().migration).toBe("none");
  });

  it("should never upload to a cloud account that has data, show the export hint and leave local data untouched", () => {
    const { deps, files, storage } = browser({ [LOCAL_KEY]: serializeLocalState(local()) });
    const cloudState = createEmptyState(NOW);
    cloudState.settings.netSalarySatang = 123;
    const save = vi.fn();
    const store = createCloudStore({ kind: "ready", userId: USER, state: cloudState }, deps, cloudDeps({ save }), TODAY);
    expect(store.getState().migration).toBe("hint");
    expect(store.getState().state).toBe(cloudState);
    expect(save).not.toHaveBeenCalled();
    expect(files.has(LOCAL_KEY)).toBe(true);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("should not prompt when this browser has no data or only blank data", () => {
    expect(createCloudStore({ kind: "ready", userId: USER, state: null }, browser().deps, cloudDeps(), TODAY).getState().migration).toBe("none");
    const blank = browser({ [LOCAL_KEY]: serializeLocalState(createEmptyState(NOW)) });
    expect(createCloudStore({ kind: "ready", userId: USER, state: null }, blank.deps, cloudDeps(), TODAY).getState().migration).toBe("none");
  });

  it("should explain instead of prompting when the local data cannot pass validation", () => {
    const broken = local();
    broken.debts[0] = { ...broken.debts[0], id: "not-a-uuid" };
    const { deps, files } = browser({ [LOCAL_KEY]: serializeLocalState(broken) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, deps, cloudDeps(), TODAY);
    expect(store.getState().migration).toBe("none");
    expect(store.getState().migrationNotice).toContain("นำขึ้นบัญชีไม่ได้");
    expect(files.has(LOCAL_KEY)).toBe(true);
  });

  it("should never write financial data to localStorage in cloud mode", async () => {
    vi.useFakeTimers();
    const { deps, storage } = browser();
    const save = vi.fn(async () => {});
    const store = createCloudStore({ kind: "ready", userId: USER, state: createNov2026State(NOW) }, deps, cloudDeps({ save }), TODAY);
    store.getState().updateSettings({ minReserveSatang: 5 });
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    expect(save).toHaveBeenCalledTimes(1);
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});

describe("local store", () => {
  it("should start from the stored state and persist edits back to the same key", () => {
    const stored = createNov2026State(NOW);
    const { deps, files } = browser({ [LOCAL_KEY]: serializeLocalState(stored) });
    const store = createLocalStore(deps, TODAY);
    expect(store.getState().state).toEqual(stored);
    store.getState().updateSettings({ minReserveSatang: 42 });
    expect(JSON.parse(files.get(LOCAL_KEY)!).state.state.settings.minReserveSatang).toBe(42);
  });

  it("should replace its state when another tab changes the stored value while subscribed", () => {
    const { deps } = browser();
    let fire: (c: { key: string | null; newValue: string | null }) => void = () => {};
    deps.subscribeStorage = (listener) => { fire = listener; return () => {}; };
    const store = createLocalStore(deps, TODAY);
    const stop = store.subscribe(() => {});
    const theirs = createNov2026State(NOW);
    fire({ key: LOCAL_KEY, newValue: serializeLocalState(theirs) });
    expect(store.getState().state).toEqual(theirs);
    stop();
  });

  it("should start empty when nothing is stored and flag unusable storage", () => {
    expect(createLocalStore(browser().deps, TODAY).getState().state.debts).toEqual([]);
    const blocked: BrowserDeps = { storage: () => null, subscribeStorage: () => () => {} };
    expect(createLocalStore(blocked, TODAY).getState().persistenceOk).toBe(false);
  });
});
