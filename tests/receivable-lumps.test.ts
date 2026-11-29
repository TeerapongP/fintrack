import { describe, expect, it } from "vitest";
import { lumpNumber, lumpsNamed, normalizePersonName } from "@/features/finance/domain/receivables";
import type { Receivable } from "@/features/finance/domain/types";

const r = (id: string, person: string, createdAt: string | undefined): Receivable => ({
  id, person, description: "", principalSatang: 10000, lentOn: "2026-01-01", dueDate: null, createdAt: createdAt as string,
});
const ids = (receivables: Receivable[], person: string) => lumpsNamed({ receivables }, person).map((l) => `${l.n}:${l.receivable.id}`);

describe("lumpsNamed / lumpNumber", () => {
  it("should number by creation instant even when formats mix Z, +00:00 and +07:00", () => {
    const list = [r("b", "เปา", "2026-03-01T10:00:00+00:00"), r("a", "เปา", "2026-03-01T09:00:00.000Z"), r("c", "เปา", "2026-03-01T18:00:00+07:00")];
    expect(ids(list, "เปา")).toEqual(["1:a", "2:b", "3:c"]);
  });

  it("should put a missing or unreadable createdAt last and break ties by lower-cased id", () => {
    const list = [r("z", "เปา", undefined), r("B", "เปา", "2026-01-01T00:00:00Z"), r("a", "เปา", "2026-01-01T00:00:00Z"), r("y", "เปา", "nope")];
    expect(ids(list, "เปา")).toEqual(["1:a", "2:B", "3:y", "4:z"]);
  });

  it("should group names trimmed and case-insensitively and leave other people out", () => {
    const list = [r("1", "Pao", "2026-01-01T00:00:00Z"), r("2", " pao ", "2026-02-01T00:00:00Z"), r("3", "บอย", "2026-01-01T00:00:00Z")];
    expect(ids(list, "PAO")).toEqual(["1:1", "2:2"]);
    expect(lumpNumber({ receivables: list }, list[1])).toBe(2);
  });

  it("should give no number to a person with a single receivable", () => {
    const list = [r("1", "เปา", "2026-01-01T00:00:00Z"), r("2", "บอย", "2026-01-01T00:00:00Z")];
    expect(lumpNumber({ receivables: list }, list[0])).toBeNull();
  });

  it("should keep the number of a lump that is repaid, since numbering ignores repayments", () => {
    const list = [r("1", "เปา", "2026-01-01T00:00:00Z"), r("2", "เปา", "2026-02-01T00:00:00Z")];
    expect(lumpNumber({ receivables: list }, list[1])).toBe(2);
  });

  it("should renumber the later lumps when an earlier one is deleted", () => {
    const list = [r("1", "เปา", "2026-01-01T00:00:00Z"), r("2", "เปา", "2026-02-01T00:00:00Z"), r("3", "เปา", "2026-03-01T00:00:00Z")];
    expect(ids(list.slice(1), "เปา")).toEqual(["1:2", "2:3"]);
  });

  it("should treat inner whitespace as one space when grouping names", () => {
    const list = [r("1", "Pao  X", "2026-01-01T00:00:00Z"), r("2", "pao x", "2026-02-01T00:00:00Z")];
    expect(ids(list, " PAO   x ")).toEqual(["1:1", "2:2"]);
    expect(normalizePersonName("  Pao \t X ")).toBe("Pao X");
  });
});
