import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_KEY, serializeLocalState, type CloudDeps } from "@/features/finance/data/persist-storage";
import { LOAD_BACKOFF_MS, resolveCloudBoot } from "@/features/finance/data/boot";
import {
  HTTP_AUTH, LOAD_SESSION_EXPIRED_MESSAGE, loadFailureMessage, loadState, RepositoryError, SESSION_EXPIRED_MESSAGE,
  type Client,
} from "@/features/finance/data/repository";
import { IMPORT_UNFINISHED_MESSAGE } from "@/features/finance/data/persist-storage";
import { isSessionExpiredMessage } from "@/features/finance/data/sync";
import { saveState } from "@/features/finance/data/repository";
import type { AppState, Transaction } from "@/features/finance/domain/types";
import { createEmptyState, isBlankState } from "@/features/finance/domain/empty-state";
import { createCloudStore, type BrowserDeps } from "@/features/finance/store/create-stores";
import { LOCAL_COPY_HINT_TEXT } from "@/features/finance/store/store";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeSupabase } from "./helpers/fake-supabase";
import { TODAY } from "./helpers/clock";

const NOW = new Date("2026-11-24T00:00:00Z");
const USER = "00000000-0000-4000-8000-000000000001";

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

function cloudDeps(over: Partial<CloudDeps> = {}): Parameters<typeof createCloudStore>[2] {
  return { getClient: () => ({}) as never, save: vi.fn(async () => {}), createSettings: vi.fn(async () => true), ...over };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the session-expired decision", () => {
  it("should still be true when the unfinished-import warning is appended to the message", () => {
    expect(isSessionExpiredMessage(`${SESSION_EXPIRED_MESSAGE} ${IMPORT_UNFINISHED_MESSAGE}`)).toBe(true);
  });

  it("should be false for other messages that merely mention the session or are empty", () => {
    expect(isSessionExpiredMessage(IMPORT_UNFINISHED_MESSAGE)).toBe(false);
    expect(isSessionExpiredMessage(`${IMPORT_UNFINISHED_MESSAGE} ${SESSION_EXPIRED_MESSAGE}`)).toBe(false);
    expect(isSessionExpiredMessage("")).toBe(false);
  });
});

describe("the local-copy hint", () => {
  it("should say that import replaces the screen and deletes rows missing from the file, not that cloud-only rows stay", () => {
    expect(LOCAL_COPY_HINT_TEXT).toContain("รายการที่ไม่มีในไฟล์จะถูกลบ");
    expect(LOCAL_COPY_HINT_TEXT).toContain("ยกเว้นรายการที่ถูกเพิ่มจากที่อื่นหลังเปิดหน้านี้");
    expect(LOCAL_COPY_HINT_TEXT).toContain("ส่งออกข้อมูลบัญชีปัจจุบันเก็บไว้ก่อน");
    expect(LOCAL_COPY_HINT_TEXT).not.toContain("จะยังอยู่");
  });

  it("should say the account has data or non-default settings and that rows other data still depends on are kept with a reason", () => {
    expect(LOCAL_COPY_HINT_TEXT).toContain("บัญชีนี้มีข้อมูลหรือการตั้งค่าที่ไม่ใช่ค่าเริ่มต้นอยู่แล้ว");
    expect(LOCAL_COPY_HINT_TEXT).toContain("รายการที่ลบไม่ได้เพราะมีข้อมูลจากที่อื่นผูกอยู่จะถูกเก็บไว้และแจ้งเหตุผล");
    expect(LOCAL_COPY_HINT_TEXT).not.toContain("บัญชีนี้มีข้อมูลอยู่แล้ว");
  });
});

const tx = (id: string, note: string): Transaction => ({
  id, type: "expense", amountSatang: 12_300, occurredAt: "2026-11-20T10:00", categoryId: "food", paymentMethod: "cash",
  note, tags: [], recurrence: "none", recurrenceUntil: null, source: "web",
});
const withTransactions = (state: AppState, transactions: Transaction[]): AppState => ({ ...state, transactions });
const LOAD_RETRY_MS = 10_000;
const ELSEWHERE_ID = "00000000-0000-4000-8000-00000000e001";

describe("an import against the real diff save", () => {
  it("should keep a row another device created after this page opened, while deleting rows the file lacks", async () => {
    const db = fakeSupabase();
    const opened = withTransactions(createNov2026State(NOW), [tx("00000000-0000-4000-8000-00000000a001", "in the file"), tx("00000000-0000-4000-8000-00000000a002", "not in the file")]);
    await saveState(db.client, USER, null, opened);
    const store = createCloudStore({ kind: "ready", userId: USER, state: opened }, browser().deps, { getClient: () => db.client }, TODAY);
    await saveState(db.client, USER, opened, withTransactions(opened, [...opened.transactions, tx(ELSEWHERE_ID, "created elsewhere")]));

    const result = store.getState().replaceState(withTransactions(opened, [opened.transactions[0]]));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe(true);

    expect(db.ids("transactions").sort()).toEqual(["00000000-0000-4000-8000-00000000a001", ELSEWHERE_ID].sort());
    expect(store.getState().state.transactions.map((t) => t.note)).toEqual(["in the file"]);
  });
});

describe("the load error when the session expired", () => {
  const stubClient = (status: number): Client => {
    const page = { data: null, error: { message: "Invalid JWT" }, status };
    const query: Record<string, unknown> = {
      eq: () => query, order: () => query, range: () => Promise.resolve(page),
      maybeSingle: () => Promise.resolve(page),
    };
    return { from: () => ({ select: () => query }) } as unknown as Client;
  };

  it("should map a 401 read to the load message with a sign-in hint and no claim about unsaved edits", async () => {
    const error = await loadState(stubClient(401), USER).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(RepositoryError);
    expect((error as RepositoryError).code).toBe(HTTP_AUTH);
    expect(loadFailureMessage(error)).toBe(LOAD_SESSION_EXPIRED_MESSAGE);
    expect(LOAD_SESSION_EXPIRED_MESSAGE).toContain("โหลดข้อมูลจากบัญชีไม่สำเร็จ");
    expect(LOAD_SESSION_EXPIRED_MESSAGE).toContain("เข้าสู่ระบบใหม่");
    expect(LOAD_SESSION_EXPIRED_MESSAGE).not.toContain("ส่งออก");
    expect(LOAD_SESSION_EXPIRED_MESSAGE).not.toContain("ยังไม่ได้บันทึก");
  });

  it("should keep the session notice with the export advice for a 401 on a save, where edits are pending", async () => {
    const db = fakeSupabase({ http: () => ({ status: 401, message: "Invalid JWT" }) });
    const error = await saveState(db.client, USER, null, createNov2026State(NOW)).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(RepositoryError);
    expect((error as RepositoryError).userMessage).toBe(SESSION_EXPIRED_MESSAGE);
    expect(SESSION_EXPIRED_MESSAGE).toContain("ส่งออก");

    const store = createCloudStore({ kind: "ready", userId: USER, state: createNov2026State(NOW) }, browser().deps, { getClient: () => db.client }, TODAY);
    store.getState().updateSettings({ minReserveSatang: 5 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().syncMessage).toContain(SESSION_EXPIRED_MESSAGE);
  });

  it("should give the boot error page the load text for a 401 and the plain load text for other failures", async () => {
    const noSleep = { sleep: async () => {} };
    const client = { auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) } } as unknown as Client;
    const auth = await resolveCloudBoot(client, { ...noSleep, load: () => loadState(stubClient(401), USER) });
    expect(auth).toEqual({ kind: "error", message: LOAD_SESSION_EXPIRED_MESSAGE });
    const down = await resolveCloudBoot(client, { ...noSleep, load: async () => { throw new Error("offline"); } });
    expect(down).toEqual({ kind: "error", message: "โหลดข้อมูลจากบัญชีไม่สำเร็จ" });
    expect(LOAD_BACKOFF_MS.length).toBeGreaterThan(0);
  });
});

describe("blank state and the plan start month", () => {
  it("should not be blank when only the plan start month differs from the current month", () => {
    const row = createEmptyState(NOW);
    expect(isBlankState(row, "2026-11")).toBe(true);
    expect(isBlankState({ ...row, settings: { ...row.settings, planStartMonth: "2027-01" } }, "2026-11")).toBe(false);
  });

  it("should offer the export hint, not an upload, when the account differs only by its plan start month", () => {
    const cloud = createEmptyState(NOW);
    const withMonth = { ...cloud, settings: { ...cloud.settings, planStartMonth: "2027-01" } };
    const b = browser({ [LOCAL_KEY]: serializeLocalState(createNov2026State(NOW)) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: withMonth }, b.deps, cloudDeps(), TODAY);
    expect(store.getState().migration).toBe("hint");
    expect(store.getState().localCopyUploadable()).toBe(false);
  });

  it("should offer the upload on a truly blank account and say the settings button uploads", () => {
    const b = browser({ [LOCAL_KEY]: serializeLocalState(createNov2026State(NOW)) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: createEmptyState(NOW) }, b.deps, cloudDeps(), TODAY);
    expect(store.getState().migration).toBe("prompt");
    expect(store.getState().localCopyUploadable()).toBe(true);
  });
});

describe("the local copy after the persister's own retry finished a queued upload", () => {
  it("should remove the local copy and finish when the retry timer saves the queued upload", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const b = browser({ [LOCAL_KEY]: serializeLocalState(createNov2026State(NOW)) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: createEmptyState(NOW) }, b.deps, cloudDeps({ save }), TODAY);
    const accepted = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(1000);
    await accepted;
    expect(b.files.has(LOCAL_KEY)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.getState().migration).toBe("done");
    expect(b.files.has(LOCAL_KEY)).toBe(false);
    expect(store.getState().migrationOffered).toBe(false);
  });

  it("should keep the local copy when a save finishes that is not the queued upload", async () => {
    const b = browser({ [LOCAL_KEY]: serializeLocalState(createNov2026State(NOW)) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: createEmptyState(NOW) }, b.deps, cloudDeps(), TODAY);
    store.getState().postponeMigration();
    store.getState().updateSettings({ minReserveSatang: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getState().syncStatus).toBe("saved");
    expect(b.files.has(LOCAL_KEY)).toBe(true);
    expect(store.getState().migration).toBe("later");
  });
});

describe("the local copy after a queued upload and later saves", () => {
  const UPLOAD_TX = "00000000-0000-4000-8000-00000000d001";
  const localState = (extra: Transaction[] = []) => withTransactions(createNov2026State(NOW), [tx(UPLOAD_TX, "from the local copy"), ...extra]);
  const idsOf = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

  it("should clear the local copy only once the cloud holds every uploaded row, when another edit was saved with the retry", async () => {
    const down = { on: true };
    const db = fakeSupabase({ networkDown: (table) => down.on && table === "debts" });
    const upload = localState();
    const b = browser({ [LOCAL_KEY]: serializeLocalState(upload) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, b.deps, { getClient: () => db.client }, TODAY);

    const accepted = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(1000);
    await accepted;
    store.getState().updateSettings({ minReserveSatang: 777 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.getState().syncStatus).toBe("error");
    expect(b.files.has(LOCAL_KEY)).toBe(true);
    expect(db.ids("debts")).toEqual([]);

    down.on = false;
    await vi.advanceTimersByTimeAsync(LOAD_RETRY_MS);
    expect(store.getState().syncStatus).toBe("saved");
    expect(store.getState().migration).toBe("done");
    expect(b.files.has(LOCAL_KEY)).toBe(false);
    const shown = store.getState().state;
    expect(shown.debts).toHaveLength(upload.debts.length);
    expect(db.ids("debts").sort()).toEqual(idsOf(shown.debts));
    expect(db.ids("transactions").sort()).toEqual(idsOf(shown.transactions));
    expect(db.ids("goals").sort()).toEqual(idsOf(shown.goals));
    expect(db.table("user_settings").get(USER)?.min_reserve_satang).toBe(777);
  });

  it("should keep the local copy when a later clean save succeeds while a row of the upload is still refused", async () => {
    const db = fakeSupabase({ refuse: (table, row) => (table === "transactions" && row.note === "refused for good" ? { message: "out of range", code: "22003" } : null) });
    const upload = localState([tx("00000000-0000-4000-8000-00000000d002", "refused for good")]);
    const b = browser({ [LOCAL_KEY]: serializeLocalState(upload) });
    const store = createCloudStore({ kind: "ready", userId: USER, state: null }, b.deps, { getClient: () => db.client }, TODAY);

    const accepted = store.getState().acceptMigration();
    await vi.advanceTimersByTimeAsync(1000);
    await accepted;
    expect(store.getState().syncStatus).toBe("error");
    expect(store.getState().migration).toBe("later");
    expect(b.files.has(LOCAL_KEY)).toBe(true);
    expect([...db.table("transactions").values()].map((r) => r.note)).toEqual(["from the local copy"]);

    store.getState().updateSettings({ minReserveSatang: 5 });
    await vi.advanceTimersByTimeAsync(LOAD_RETRY_MS);
    expect(db.table("user_settings").get(USER)?.min_reserve_satang).toBe(5);
    expect(store.getState().migration).not.toBe("done");
    expect(b.files.has(LOCAL_KEY)).toBe(true);
    expect(store.getState().toasts.some((t) => t.text.includes("นำข้อมูลในเครื่องขึ้นบัญชีแล้ว"))).toBe(false);
  });
});
