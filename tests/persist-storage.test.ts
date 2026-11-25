import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCloudPersister, createLocalPersister, IMPORT_UNFINISHED_MESSAGE, LOCAL_KEY, parseLocalState, RETRY_MS, SAVE_DEBOUNCE_MS,
  serializeLocalState, type StorageChange,
} from "@/features/finance/data/persist-storage";
import { knownIdsOf } from "@/features/finance/data/repository";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import type { AppState } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";

const NOW = new Date("2026-11-24T00:00:00Z");
const client = {} as never;

function cloud(initial: AppState | null, over: Partial<Parameters<typeof createCloudPersister>[2]> = {}) {
  const deps = {
    getClient: () => client,
    save: vi.fn(async () => {}),
    createSettings: vi.fn(async () => true),
    setStatus: vi.fn(),
    ...over,
  };
  return { deps, persister: createCloudPersister("user-1", initial, deps) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("cloud persister", () => {
  it("should not write anything until an action persists a state", async () => {
    const { deps } = cloud(createNov2026State(NOW));
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 5);
    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.createSettings).not.toHaveBeenCalled();
  });

  it("should coalesce edits made inside the debounce window into one save against the loaded state", async () => {
    const loaded = createNov2026State(NOW);
    const { persister, deps } = cloud(loaded);
    const a = { ...loaded, goals: [] };
    const b = { ...loaded, goals: [], receivables: [] };
    persister.persist(a, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS - 100);
    persister.persist(b, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS - 100);
    expect(deps.save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(deps.save).toHaveBeenCalledTimes(1);
    expect(deps.save).toHaveBeenCalledWith(client, "user-1", loaded, b);
    expect(deps.setStatus).toHaveBeenLastCalledWith("saved");
  });

  it("should not save when the state returns to the saved one", async () => {
    const loaded = createNov2026State(NOW);
    const { persister, deps } = cloud(loaded);
    persister.persist({ ...loaded, goals: [] }, "edit");
    persister.persist(loaded, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 3);
    expect(deps.save).not.toHaveBeenCalled();
  });

  it("should save an import as a diff against the saved state like any edit, and keep diffing afterwards", async () => {
    const loaded = createNov2026State(NOW);
    const { persister, deps } = cloud(loaded);
    const reset = createEmptyState(NOW);
    persister.persist(reset, "import");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(deps.save).toHaveBeenCalledWith(client, "user-1", loaded, reset);
    expect(deps.setStatus).toHaveBeenCalledWith("saving", IMPORT_UNFINISHED_MESSAGE);
    expect(deps.setStatus).toHaveBeenLastCalledWith("saved");
    const edited = { ...reset, goals: [] };
    persister.persist(edited, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(deps.save).toHaveBeenLastCalledWith(client, "user-1", reset, edited);
  });

  it("should never run two saves at once and should save the newest state afterwards", async () => {
    const loaded = createNov2026State(NOW);
    let release: () => void = () => {};
    let running = 0;
    let maxRunning = 0;
    const save = vi.fn(async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise<void>((resolve) => { release = resolve; });
      running -= 1;
    });
    const { persister } = cloud(loaded, { save });
    const a = { ...loaded, goals: [] };
    const b = { ...loaded, receivables: [], goals: [] };
    persister.persist(a, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    persister.persist(b, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 3);
    expect(save).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith(client, "user-1", a, b);
    expect(maxRunning).toBe(1);
  });

  it("should report an error and retry every ten seconds with an unknown base until the save succeeds", async () => {
    const loaded = createNov2026State(NOW);
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const { persister, deps } = cloud(loaded, { save });
    const edited = { ...loaded, goals: [] };
    persister.persist(edited, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(deps.setStatus).toHaveBeenLastCalledWith("error", "บันทึกไม่สำเร็จ ระบบจะลองใหม่อัตโนมัติ");
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith(client, "user-1", null, edited, knownIdsOf(loaded), loaded);
    expect(deps.setStatus).toHaveBeenLastCalledWith("saved");
  });

  it("should upsert everything on retry when a failed save was followed by re-adding the same row", async () => {
    const loaded = createNov2026State(NOW);
    const save = vi.fn().mockRejectedValueOnce(new Error("failed after delete")).mockResolvedValue(undefined);
    const { persister } = cloud(loaded, { save });
    const removed = { ...loaded, debts: loaded.debts.slice(1), payments: [] };
    persister.persist(removed, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    const readded = { ...loaded, debts: [...loaded.debts], payments: [] };
    persister.persist(readded, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(save).toHaveBeenLastCalledWith(client, "user-1", null, readded, knownIdsOf(loaded), loaded);
  });

  it("should keep the do-not-close warning while an import retries and drop it once the save succeeded", async () => {
    const loaded = createNov2026State(NOW);
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const { persister, deps } = cloud(loaded, { save });
    const reset = createEmptyState(NOW);
    persister.persist(reset, "import");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(deps.setStatus).toHaveBeenLastCalledWith("error", expect.stringContaining(IMPORT_UNFINISHED_MESSAGE));
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(deps.setStatus).toHaveBeenCalledWith("saving", IMPORT_UNFINISHED_MESSAGE);
    expect(save).toHaveBeenLastCalledWith(client, "user-1", null, reset, expect.anything(), loaded);
    expect(deps.setStatus).toHaveBeenLastCalledWith("saved");
  });

  it("should accept edits while an import is retrying and save the newest state", async () => {
    const loaded = createNov2026State(NOW);
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const { persister } = cloud(loaded, { save });
    const imported = { ...loaded, goals: [] };
    persister.persist(imported, "import");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    const edited = { ...imported, receivables: [] };
    expect(persister.persist(edited, "edit")).toBe(true);
    await vi.advanceTimersByTimeAsync(RETRY_MS + SAVE_DEBOUNCE_MS);
    expect(save).toHaveBeenLastCalledWith(client, "user-1", null, edited, knownIdsOf(loaded), loaded);
  });

  it("should resolve flush with true after a save and false after a failed save", async () => {
    const loaded = createNov2026State(NOW);
    const ok = cloud(loaded);
    ok.persister.persist({ ...loaded, goals: [] }, "edit");
    expect(await ok.persister.flush()).toBe(true);
    expect(ok.deps.save).toHaveBeenCalledTimes(1);

    const bad = cloud(loaded, { save: vi.fn().mockRejectedValue(new Error("down")) });
    bad.persister.persist({ ...loaded, goals: [] }, "edit");
    expect(await bad.persister.flush()).toBe(false);
  });

  describe("brand-new account", () => {
    it("should create the settings row with insert-if-missing before the first save", async () => {
      const { persister, deps } = cloud(null);
      const state = createEmptyState(NOW);
      persister.persist(state, "edit");
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
      expect(deps.createSettings).toHaveBeenCalledWith(client, "user-1", state);
      expect(deps.save).toHaveBeenCalledWith(client, "user-1", null, state, knownIdsOf(state), null);
    });

    it("should stop and say so when a settings row already exists instead of overwriting it", async () => {
      const { persister, deps } = cloud(null, { createSettings: vi.fn(async () => false) });
      persister.persist(createEmptyState(NOW), "edit");
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + RETRY_MS * 2);
      expect(deps.save).not.toHaveBeenCalled();
      expect(deps.setStatus).toHaveBeenLastCalledWith("error", expect.stringContaining("รีเฟรช"));
    });

    it("should keep trying to create the row after a network failure and never skip the creation step", async () => {
      const createSettings = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(true);
      const { persister, deps } = cloud(null, { createSettings });
      persister.persist(createEmptyState(NOW), "edit");
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + RETRY_MS);
      expect(createSettings).toHaveBeenCalledTimes(2);
      expect(deps.save).toHaveBeenCalledTimes(1);
    });
  });
});

describe("local persister", () => {
  function setup(initialRaw: string | null = null) {
    const files = new Map<string, string>();
    if (initialRaw !== null) files.set(LOCAL_KEY, initialRaw);
    const storage = {
      getItem: vi.fn((k: string) => files.get(k) ?? null),
      setItem: vi.fn((k: string, v: string) => void files.set(k, v)),
      removeItem: vi.fn((k: string) => void files.delete(k)),
    };
    let listener: ((c: StorageChange) => void) | null = null;
    const unsubscribe = vi.fn(() => { listener = null; });
    const setStatus = vi.fn();
    const persister = createLocalPersister({
      storage, initialRaw, setStatus,
      subscribeStorage: (l) => { listener = l; return unsubscribe; },
    });
    return { files, storage, persister, setStatus, unsubscribe, fire: (c: StorageChange) => listener?.(c) };
  }

  it("should write the whole state in the persist envelope other tools read", () => {
    const { persister, files } = setup();
    const state = createNov2026State(NOW);
    persister.persist(state, "edit");
    expect(JSON.parse(files.get(LOCAL_KEY)!)).toEqual({ state: { state }, version: 1 });
    expect(parseLocalState(files.get(LOCAL_KEY)!)).toEqual(state);
  });

  it("should not write to storage when it is only created and watched", () => {
    const { storage, persister } = setup(serializeLocalState(createNov2026State(NOW)));
    persister.watchExternal!(() => {});
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it("should return null when the stored value is corrupt or has no state", () => {
    expect(parseLocalState(null)).toBeNull();
    expect(parseLocalState("{not json")).toBeNull();
    expect(parseLocalState(JSON.stringify({ state: {}, version: 1 }))).toBeNull();
  });

  it("should keep a copy of unreadable stored data before the first write replaces it", () => {
    const { persister, files } = setup("{not json");
    persister.persist(createEmptyState(NOW), "edit");
    expect(files.get(`${LOCAL_KEY}:corrupt-backup`)).toBe("{not json");
  });

  it("should report a storage write failure and clear it once a write works", () => {
    const { persister, storage, setStatus } = setup();
    storage.setItem.mockImplementationOnce(() => { throw new Error("quota"); });
    persister.persist(createEmptyState(NOW), "edit");
    expect(setStatus).toHaveBeenLastCalledWith("error", "quota");
    persister.persist(createEmptyState(NOW), "edit");
    expect(setStatus).toHaveBeenLastCalledWith("local");
  });

  describe("two tabs", () => {
    it("should adopt the state another tab wrote", () => {
      const { persister, fire } = setup();
      const adopted = vi.fn();
      persister.watchExternal!(adopted);
      const theirs = createNov2026State(NOW);
      fire({ key: LOCAL_KEY, newValue: serializeLocalState(theirs) });
      expect(adopted).toHaveBeenCalledWith(theirs);
    });

    it("should ignore other keys and values that are not a state", () => {
      const { persister, fire } = setup();
      const adopted = vi.fn();
      persister.watchExternal!(adopted);
      fire({ key: "other", newValue: serializeLocalState(createEmptyState(NOW)) });
      fire({ key: LOCAL_KEY, newValue: "garbage" });
      fire({ key: LOCAL_KEY, newValue: null });
      expect(adopted).not.toHaveBeenCalled();
    });

    it("should not treat its own last write as another tab's write", () => {
      const { persister, fire } = setup();
      const adopted = vi.fn();
      persister.watchExternal!(adopted);
      const mine = createNov2026State(NOW);
      persister.persist(mine, "edit");
      fire({ key: LOCAL_KEY, newValue: serializeLocalState(mine) });
      expect(adopted).not.toHaveBeenCalled();
    });

    it("should catch up on a write that landed before it started watching and stop when unsubscribed", () => {
      const { persister, files, unsubscribe } = setup(serializeLocalState(createEmptyState(NOW)));
      const newer = createNov2026State(NOW);
      files.set(LOCAL_KEY, serializeLocalState(newer));
      const adopted = vi.fn();
      const stop = persister.watchExternal!(adopted);
      expect(adopted).toHaveBeenCalledWith(newer);
      stop();
      expect(unsubscribe).toHaveBeenCalled();
    });
  });
});
