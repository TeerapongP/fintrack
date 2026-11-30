import { addMonths, dateInMonth, daysInMonth, monthOf, type MonthKey } from "@/features/finance/domain/dates";

export interface CalendarCell {
  iso: string;
  day: number;
  disabled: boolean;
}

export const THAI_MONTH_NAMES = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
];
export const THAI_WEEKDAY_SHORT = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];

export function isDayDisabled(iso: string, min?: string, max?: string): boolean {
  return (min !== undefined && min !== "" && iso < min) || (max !== undefined && max !== "" && iso > max);
}

export function weekdayOf(iso: string): number {
  return new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))).getUTCDay();
}

export function buildMonthGrid(month: MonthKey, bounds: { min?: string; max?: string } = {}): (CalendarCell | null)[][] {
  const leading = weekdayOf(`${month}-01`);
  const slots: (CalendarCell | null)[] = Array.from({ length: leading }, () => null);
  for (let day = 1; day <= daysInMonth(month); day++) {
    const iso = dateInMonth(month, day);
    slots.push({ iso, day, disabled: isDayDisabled(iso, bounds.min, bounds.max) });
  }
  while (slots.length % 7 !== 0) slots.push(null);
  return Array.from({ length: slots.length / 7 }, (_, w) => slots.slice(w * 7, w * 7 + 7));
}

export function shiftDays(iso: string, delta: number): string {
  const d = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + delta));
  return `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function shiftMonths(iso: string, delta: number): string {
  return dateInMonth(addMonths(monthOf(iso), delta), Number(iso.slice(8, 10)));
}

export function moveFocus(iso: string, key: string): string | null {
  switch (key) {
    case "ArrowLeft": return shiftDays(iso, -1);
    case "ArrowRight": return shiftDays(iso, 1);
    case "ArrowUp": return shiftDays(iso, -7);
    case "ArrowDown": return shiftDays(iso, 7);
    case "PageUp": return shiftMonths(iso, -1);
    case "PageDown": return shiftMonths(iso, 1);
    case "Home": return `${monthOf(iso)}-01`;
    case "End": return dateInMonth(monthOf(iso), 31);
    default: return null;
  }
}

export function calendarCellId(popoverId: string, iso: string): string {
  return `${popoverId}-${iso}`;
}

export function focusTargetOnClose(textFieldHasFocus: boolean): "text" | "opener" {
  return textFieldHasFocus ? "text" : "opener";
}

export function startFocusIso(typed: string | null, today: string, min?: string, max?: string): string {
  const base = typed ?? today;
  return min && base < min ? min : max && base > max ? max : base;
}

export const escapeClosesPopover = (key: string, open: boolean): boolean => key === "Escape" && open;

export type GridKeyAction = { kind: "close" } | { kind: "select" } | { kind: "move"; iso: string } | null;

export function gridKeyAction(key: string, targetIsGrid: boolean, focusIso: string): GridKeyAction {
  if (key === "Escape") return { kind: "close" };
  if (!targetIsGrid) return null;
  if (key === "Enter" || key === " ") return { kind: "select" };
  const iso = moveFocus(focusIso, key);
  return iso ? { kind: "move", iso } : null;
}
