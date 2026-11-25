import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCloudPersister, RETRY_MS, SAVE_DEBOUNCE_MS,
} from "@/features/finance/data/persist-storage";
import {
  describeSaveFailures, restoreRefusedRow, SaveFailedError, type SaveFailure,
} from "@/features/finance/data/repository";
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

const deleteFailure = (id: string): SaveFailure => ({ table: "goals", op: "delete", id, label: 'เป้าหมาย "Trip"', detail: "denied", code: "42501" });
const upsertFailure = (id: string): SaveFailure => ({ table: "goals", op: "upsert", id, label: 'เป้าหมาย "Bad"', detail: "check", code: "23514" });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a refused delete", () => {
  it("should name the entity and say the row reappears unless it is restored", () => {
    const text = describeSaveFailures([deleteFailure("g1")]);
    expect(text).toContain('ลบไม่สำเร็จ: เป้าหมาย "Trip"');
    expect(text).toContain("จะกลับมาเมื่อโหลดหน้าใหม่");
    expect(text).toContain("กู้คืนรายการ");
  });

  it("should keep the save wording for refused saves and add the delete wording only for deletes", () => {
    const text = describeSaveFailures([upsertFailure("g2"), deleteFailure("g1")]);
    expect(text).toContain('บันทึกไม่สำเร็จ: เป้าหมาย "Bad"');
    expect(text).toContain('ลบไม่สำเร็จ: เป้าหมาย "Trip"');
    expect(describeSaveFailures([upsertFailure("g2")])).not.toContain("กู้คืนรายการ");
  });

  it("should put the deleted row back from the cloud state and leave other cases untouched", () => {
    const cloudState = createNov2026State(NOW);
    const goal = cloudState.goals[0];
    const screen = { ...cloudState, goals: cloudState.goals.filter((g) => g.id !== goal.id) };
    const restored = restoreRefusedRow(screen, cloudState, deleteFailure(goal.id));
    expect(restored.goals.map((g) => g.id)).toContain(goal.id);
    expect(restoreRefusedRow(cloudState, cloudState, deleteFailure(goal.id))).toBe(cloudState);
    expect(restoreRefusedRow(screen, cloudState, deleteFailure("missing"))).toBe(screen);
    expect(restoreRefusedRow(screen, cloudState, upsertFailure(goal.id))).toBe(screen);
  });

  it("should not restore a payment whose debt is not on screen, and restore it once the debt is back", () => {
    const base = createNov2026State(NOW);
    const debt = base.debts[0];
    const payment = {
      id: "pay-1", debtId: debt.id, month: "2026-11", kind: "installment" as const, amountSatang: 100, discountSatang: 0,
      paidAt: "2026-11-24T10:00", note: "", voidedAt: null, source: "web" as const,
    };
    const cloudState = { ...base, payments: [payment] };
    const screen = { ...base, debts: base.debts.slice(1), payments: [] };
    const failure: SaveFailure = { table: "debt_payments", op: "delete", id: payment.id, label: "การชำระ", detail: "denied", code: "42501" };
    expect(restoreRefusedRow(screen, cloudState, failure)).toBe(screen);
    const withDebt = { ...screen, debts: base.debts };
    expect(restoreRefusedRow(withDebt, cloudState, failure).payments).toEqual([payment]);
  });

  it("should offer a restore, bring the row back and then report saved", async () => {
    const loaded = createNov2026State(NOW);
    const goal = loaded.goals[0];
    const afterDelete = { ...loaded, goals: loaded.goals.filter((g) => g.id !== goal.id) };
    const save = vi.fn().mockRejectedValueOnce(new SaveFailedError([deleteFailure(goal.id)], loaded, 0)).mockResolvedValue(undefined);
    const { persister, deps } = cloud(loaded, { save });

    persister.persist(afterDelete, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    const [status, message, restorable] = (deps.setStatus as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(status).toBe("error");
    expect(message).toContain("กู้คืนรายการ");
    expect(restorable).toBe(true);

    const restored = persister.restoreRefused!(afterDelete);
    expect(restored?.goals.map((g) => g.id)).toContain(goal.id);
    persister.persist(restored!, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(deps.setStatus).toHaveBeenLastCalledWith("saved");
    expect(persister.restoreRefused!(restored!)).toBeNull();
  });

  it("should report nothing to restore when no delete was refused", async () => {
    const loaded = createNov2026State(NOW);
    const { persister } = cloud(loaded);
    expect(persister.restoreRefused!(loaded)).toBeNull();
  });
});

describe("a refusal in an unknown-base save", () => {
  it("should return to a known base once everything except the refused rows is saved", async () => {
    const loaded = createNov2026State(NOW);
    const bad = { ...loaded.goals[0], id: "g-bad" };
    const withBad = { ...loaded, goals: [...loaded.goals, bad] };
    const save = vi.fn()
      .mockRejectedValueOnce(new SaveFailedError([upsertFailure("g-bad")], loaded, 0))
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue(undefined);
    const { persister, deps } = cloud(loaded, { save });

    persister.persist(withBad, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    const edited = { ...withBad, settings: { ...withBad.settings, salaryDay: 5 } };
    persister.persist(edited, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(save.mock.calls[1][2]).not.toBeNull();

    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(save).toHaveBeenCalledTimes(3);
    expect(save.mock.calls[2][2]).toBeNull();
    expect(deps.setStatus).toHaveBeenLastCalledWith("error", expect.stringContaining("Bad"), false);

    const edited2 = { ...edited, settings: { ...edited.settings, salaryDay: 6 } };
    persister.persist(edited2, "edit");
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(save).toHaveBeenCalledTimes(4);
    expect(save.mock.calls[3][2]).not.toBeNull();
    expect(save.mock.calls[3][3]).toMatchObject({ goals: expect.not.arrayContaining([expect.objectContaining({ id: "g-bad" })]) });
  });
});
