import Decimal from "decimal.js";
import { MAX_SATANG } from "./limits";

/** All money is integer satang (1 THB = 100 satang). Never use floats for money. */
export type Satang = number;

export function toSatang(baht: number | string): Satang {
  return new Decimal(baht).times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

/** Parses a baht amount typed by a person. Null when malformed or beyond +/- MAX_SATANG (the exact-integer ceiling). */
export function parseBahtInput(input: string): Satang | null {
  const cleaned = input.replace(/[,฿\s]/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const satang = new Decimal(cleaned).times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  if (satang.abs().greaterThan(MAX_SATANG)) return null;
  return satang.toNumber();
}

/** Like parseBahtInput but rejects negative amounts. */
export function parseNonNegativeBahtInput(input: string): Satang | null {
  const s = parseBahtInput(input);
  return s === null || s < 0 ? null : s;
}

export function satangToBahtString(s: Satang): string {
  return new Decimal(s).div(100).toFixed(2);
}

export function formatTHB(s: Satang, opts: { sign?: boolean; symbol?: boolean } = {}): string {
  const { sign = false, symbol = true } = opts;
  const abs = new Decimal(Math.abs(s)).div(100).toFixed(2);
  const [int, dec] = abs.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const prefix = s < 0 ? "-" : sign && s > 0 ? "+" : "";
  return `${prefix}${symbol ? "฿" : ""}${grouped}.${dec}`;
}

export function sumSatang(values: readonly Satang[]): Satang {
  return values.reduce((a, b) => a + b, 0);
}

/** Percentage with 1 decimal as number, 0 when denominator is 0. */
export function pct(numerator: Satang, denominator: Satang): number {
  if (denominator === 0) return 0;
  return new Decimal(numerator).div(denominator).times(100).toDecimalPlaces(1).toNumber();
}

/** Ceil a satang amount to whole baht (used for knapsack DP weights). */
export function ceilBaht(s: Satang): number {
  return Math.ceil(s / 100);
}
