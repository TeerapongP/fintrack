import { describe, expect, it } from "vitest";
import { createNov2026State } from "./fixtures/nov-2026";
import { exportJson, parseImport, transactionsToCsv } from "@/features/finance/domain/serialization";
import type { AppState, Transaction } from "@/features/finance/domain/types";

const tx = (over: Partial<Transaction>): Transaction => ({
  id: "11111111-1111-4111-8111-111111111111", type: "expense", amountSatang: 12345, occurredAt: "2026-11-05T09:30", categoryId: "food",
  paymentMethod: "เงินสด", note: "", tags: [], recurrence: "none", recurrenceUntil: null, source: "web", ...over,
});

const seed = (): AppState => createNov2026State(new Date("2026-11-24T00:00:00Z"));

describe("serialization", () => {
  it("should round trip equal state when exporting then importing", () => {
    const state = { ...seed(), transactions: [tx({ tags: ["a", "b"] })] };
    const result = parseImport(exportJson(state));
    expect(result).toEqual({ ok: true, state });
  });

  it("should default missing collections to empty when the file omits them", () => {
    const { settings } = seed();
    const result = parseImport(JSON.stringify({ app: "fintrack", version: 1, state: { settings } }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state.receivables).toEqual([]);
      expect(result.state.receivableRepayments).toEqual([]);
    }
  });

  it("should reject garbage when the text is not valid JSON or the wrong shape", () => {
    expect(parseImport("not json").ok).toBe(false);
    expect(parseImport("{}").ok).toBe(false);
    expect(parseImport(JSON.stringify({ app: "other", version: 1, state: seed() })).ok).toBe(false);
  });

  it("should reject float satang when an amount is not an integer", () => {
    const state = { ...seed(), transactions: [tx({ amountSatang: 10.5 })] };
    expect(parseImport(exportJson(state)).ok).toBe(false);
  });

  it("should reject negative satang when an amount is below zero", () => {
    const state = { ...seed(), transactions: [tx({ amountSatang: -1 })] };
    expect(parseImport(exportJson(state)).ok).toBe(false);
  });

  it("should reject a malformed month when planStartMonth is invalid", () => {
    const state = seed();
    const bad = { ...state, settings: { ...state.settings, planStartMonth: "2026-13" } };
    expect(parseImport(exportJson(bad)).ok).toBe(false);
  });

  it("should escape commas, quotes and newlines when building CSV", () => {
    const state = { ...seed(), transactions: [tx({ note: 'a,b "q"\nline', tags: ["x", "y"] })] };
    const csv = transactionsToCsv(state);
    expect(csv.startsWith("﻿date,time,type,category,amount")).toBe(true);
    expect(csv).toContain('"a,b ""q""\nline"');
    expect(csv).toContain("2026-11-05,09:30,expense,ค่าอาหาร,123.45,เงินสด,");
    expect(csv).toContain(",x|y,none");
  });
});
