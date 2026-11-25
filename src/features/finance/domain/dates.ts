import { format, parse } from "date-fns";
import { th } from "date-fns/locale";

export type MonthKey = string; // "YYYY-MM"

export function monthOf(date: string | Date): MonthKey {
  if (typeof date === "string") return date.slice(0, 7);
  return format(date, "yyyy-MM");
}

export function addMonths(month: MonthKey, n: number): MonthKey {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return `${ny}-${String(nm).padStart(2, "0")}`;
}

export function monthDiff(from: MonthKey, to: MonthKey): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

export function monthRange(start: MonthKey, count: number): MonthKey[] {
  return Array.from({ length: count }, (_, i) => addMonths(start, i));
}

export function daysInMonth(month: MonthKey): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

/** Clamp a due day (1-31) into the month. */
export function dateInMonth(month: MonthKey, day: number): string {
  const d = Math.min(Math.max(1, day), daysInMonth(month));
  return `${month}-${String(d).padStart(2, "0")}`;
}

export function monthLabel(month: MonthKey, style: "long" | "short" = "long"): string {
  const d = parse(`${month}-01`, "yyyy-MM-dd", new Date());
  return format(d, style === "long" ? "LLLL yyyy" : "LLL yy", { locale: th });
}

/** 'YYYY-MM-DD[THH:mm...]' -> 'dd/MM/yyyy'. Pure string math, no timezone shift. */
export function formatDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** 'YYYY-MM-DDTHH:mm...' -> 'dd/MM/yyyy HH:mm'. */
export function formatDateTime(iso: string): string {
  return `${formatDate(iso)} ${iso.slice(11, 16)}`;
}

/** Real calendar date typed as dd/MM/yyyy -> 'YYYY-MM-DD', else null. */
export function parseDMY(text: string): string | null {
  const match = text.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1) return null;
  const monthKey = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
  const lastDay = new Date(Date.UTC(2001, month, 0)).getUTCDate() + (month === 2 && isLeapYear(year) ? 1 : 0);
  if (day > lastDay) return null;
  return `${monthKey}-${String(day).padStart(2, "0")}`;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** 'YYYY-MM' -> 'MM/yyyy'. */
export function formatMonthSlash(month: MonthKey): string {
  return `${month.slice(5, 7)}/${month.slice(0, 4)}`;
}

/** 'MM/yyyy' (1-2 digit month) -> 'YYYY-MM', else null. */
export function parseMonthSlash(text: string): string | null {
  const match = text.trim().match(/^(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const month = Number(match[1]);
  const year = Number(match[2]);
  if (month < 1 || month > 12 || year < 1) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}
