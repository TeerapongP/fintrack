import { describe, expect, it } from "vitest";
import { knownIdsOf, saveState } from "@/features/finance/data/repository";
import type { AppState } from "@/features/finance/domain/types";
import { createNov2026State } from "./fixtures/nov-2026";
import { fakeSupabase } from "./helpers/fake-supabase";

const USER = "00000000-0000-4000-8000-000000000001";
const R1 = "00000000-0000-4000-8000-0000000000a1";

const base = createNov2026State(new Date("2026-11-24T00:00:00Z"));
const tabState: AppState = {
  ...base,
  receivables: [{ id: R1, person: "เปา", description: "", principalSatang: 50000, lentOn: "2026-01-01", dueDate: null, createdAt: "2026-01-01T00:00:00Z" }],
  receivableRepayments: [],
};
const raisedByLine: AppState = { ...tabState, receivables: [{ ...tabState.receivables[0], principalSatang: 60000 }] };
const principalInDb = (db: ReturnType<typeof fakeSupabase>) => Number(db.table("receivables").get(R1)?.principal_satang);

describe("a stale tab saving after LINE raised a principal", () => {
  it("should not write the receivable row back when the tab only changed something else (known before)", async () => {
    const db = fakeSupabase();
    await saveState(db.client, USER, null, tabState);
    await saveState(db.client, USER, tabState, raisedByLine);
    await saveState(db.client, USER, tabState, { ...tabState, settings: { ...tabState.settings, minReserveSatang: 12345 } });
    expect(principalInDb(db)).toBe(60000);
    expect(Number(db.table("user_settings").get(USER)?.min_reserve_satang)).toBe(12345);
  });

  it("should keep the raised principal when the tab saves with an unknown before (merge against the cloud)", async () => {
    const db = fakeSupabase();
    await saveState(db.client, USER, null, tabState);
    await saveState(db.client, USER, tabState, raisedByLine);
    const after = { ...tabState, settings: { ...tabState.settings, minReserveSatang: 777 } };
    await saveState(db.client, USER, null, after, knownIdsOf(tabState), tabState);
    expect(principalInDb(db)).toBe(60000);
  });

  it("should let a repayment from the stale tab pass, since the database checks it against the raised principal", async () => {
    const db = fakeSupabase();
    await saveState(db.client, USER, null, tabState);
    await saveState(db.client, USER, tabState, raisedByLine);
    const repayment = { id: "00000000-0000-4000-8000-0000000000b1", receivableId: R1, amountSatang: 55000, receivedOn: "2026-02-01", note: "", voidedAt: null, source: "web" as const };
    const after = { ...tabState, receivableRepayments: [repayment] };
    await saveState(db.client, USER, tabState, after).then(() => undefined, () => undefined);
    // 550 > the tab's 500 but within the raised 600: the cap uses the cloud principal.
    expect(db.ids("receivable_repayments")).toEqual([repayment.id]);
    expect(principalInDb(db)).toBe(60000);
  });
});
