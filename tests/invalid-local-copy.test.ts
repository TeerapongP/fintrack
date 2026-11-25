import { describe, expect, it, vi } from "vitest";
import { LOCAL_KEY, serializeLocalState } from "@/features/finance/data/persist-storage";
import { createEmptyState } from "@/features/finance/domain/empty-state";
import { createCloudStore, type BrowserDeps } from "@/features/finance/store/create-stores";
import { createNov2026State } from "./fixtures/nov-2026";
import { TODAY } from "./helpers/clock";

const NOW = new Date("2026-11-24T00:00:00Z");
const USER = "00000000-0000-4000-8000-000000000001";
const DECLINED_KEY = `fintrack:upload-declined:${USER}`;

function browser(initial: Record<string, string>) {
  const files = new Map(Object.entries(initial));
  const storage = {
    getItem: vi.fn((k: string) => files.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void files.set(k, v)),
    removeItem: vi.fn((k: string) => void files.delete(k)),
  };
  const deps: BrowserDeps = { storage: () => storage, subscribeStorage: () => () => {} };
  return { files, storage, deps };
}

/** A local copy that parses but fails validation, with trailing whitespace so a re-serialized copy would differ byte for byte. */
const invalidRaw = () => {
  const broken = createNov2026State(NOW);
  broken.debts[0] = { ...broken.debts[0], id: "not-a-uuid" };
  return `${serializeLocalState(broken)}\n`;
};
const cloudWithData = () => {
  const state = createEmptyState(NOW);
  state.settings.netSalarySatang = 123;
  return state;
};
const deps = { getClient: () => ({}) as never };

describe("an invalid local copy next to a signed-in account", () => {
  it("should offer the raw file and explain the reason when the cloud account already has data", () => {
    const raw = invalidRaw();
    const b = browser({ [LOCAL_KEY]: raw });
    const store = createCloudStore({ kind: "ready", userId: USER, state: cloudWithData() }, b.deps, deps, TODAY);
    expect(store.getState().migration).toBe("none");
    expect(store.getState().migrationNotice).toContain("นำขึ้นบัญชีไม่ได้");
    expect(store.getState().invalidLocalRawJson()).toBe(raw);
    expect(b.files.get(LOCAL_KEY)).toBe(raw);
    expect(b.storage.setItem).not.toHaveBeenCalled();
    expect(b.storage.removeItem).not.toHaveBeenCalled();
  });

  it("should offer the raw file and explain the reason when the user declined an upload earlier", () => {
    const raw = invalidRaw();
    const b = browser({ [LOCAL_KEY]: raw, [DECLINED_KEY]: "1" });
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, b.deps, deps, TODAY);
    expect(store.getState().migrationNotice).toContain("นำขึ้นบัญชีไม่ได้");
    expect(store.getState().invalidLocalRawJson()).toBe(raw);
  });

  it("should offer the raw file when the cloud account is blank and nothing was declined", () => {
    const raw = invalidRaw();
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, browser({ [LOCAL_KEY]: raw }).deps, deps, TODAY);
    expect(store.getState().migrationNotice).toContain("นำขึ้นบัญชีไม่ได้");
    expect(store.getState().invalidLocalRawJson()).toBe(raw);
  });

  it("should offer the raw file with its own notice when the local text cannot be read at all", () => {
    const raw = "{not json";
    const b = browser({ [LOCAL_KEY]: raw });
    const store = createCloudStore({ kind: "ready", userId: USER, state: cloudWithData() }, b.deps, deps, TODAY);
    expect(store.getState().migrationNotice).toContain("อ่านไม่ได้");
    expect(store.getState().invalidLocalRawJson()).toBe(raw);
    expect(b.files.get(LOCAL_KEY)).toBe(raw);
  });

  it("should offer no raw file for a valid copy, a blank copy or no copy", () => {
    const valid = browser({ [LOCAL_KEY]: serializeLocalState(createNov2026State(NOW)) });
    const blank = browser({ [LOCAL_KEY]: serializeLocalState(createEmptyState(NOW)) });
    for (const b of [valid, blank, browser({})]) {
      const store = createCloudStore({ kind: "ready", userId: USER, state: null }, b.deps, deps, TODAY);
      expect(store.getState().invalidLocalRawJson()).toBeNull();
      expect(store.getState().migrationNotice).toBeNull();
    }
  });
});
