import { dateInMonth, type MonthKey } from "./dates";
import type { Satang } from "./money";
import { outstanding } from "./receivables";
import { debtSlots } from "./schedule";
import type { AppState } from "./types";

export type Direction = "in" | "out" | "save";

export interface CalendarEvent {
  id: string;
  day: number;
  label: string;
  direction: Direction;
  amountSatang: Satang | null;
}

/** Something that belongs on the calendar but has no due day yet. The app never guesses one. */
export interface UnknownDay {
  id: string;
  label: string;
  hint: string;
}

const dayOf = (isoDate: string): number => Number(isoDate.slice(8, 10));

/** Everything dated in `month`, sorted by day, and everything that still needs a due day. A due day past the month end clamps to its last day. */
export function buildCalendarEvents(state: AppState, month: MonthKey): { events: CalendarEvent[]; unknown: UnknownDay[] } {
  const found: CalendarEvent[] = [];
  const missing: UnknownDay[] = [];
  const place = (id: string, day: number | null, label: string, direction: Direction, amountSatang: Satang | null, hint: string) => {
    if (day === null) missing.push({ id, label, hint });
    else found.push({ id, day: dayOf(dateInMonth(month, day)), label, direction, amountSatang });
  };

  place("salary", state.settings.salaryDay, "เงินเดือนเข้า", "in", state.settings.netSalarySatang, "ตั้งค่าได้ที่หน้า ตั้งค่า");
  place("savings-plan", state.settings.savingsPlanDay, "โอนเงินออม", "save", null, "ตั้งค่าได้ที่หน้า ตั้งค่า");

  for (const item of state.budgetItems) {
    const isRent = item.categoryIds.includes("rent");
    const isCar = item.categoryIds.includes("car_payment");
    if (!isRent && !isCar) continue;
    place(`budget-${item.id}`, item.dueDay, item.name, "out", item.amountSatang, "ตั้งวันครบกำหนดได้ที่หน้า ตั้งค่า");
  }

  for (const debt of state.debts) {
    const slot = debtSlots(debt, state.payments).find((s) => s.month === month && s.status === "unpaid");
    if (!slot) continue;
    place(`debt-${debt.id}`, debt.dueDay, debt.name, "out", slot.amountSatang, "ตั้งวันครบกำหนดได้ที่หน้า หนี้สิน");
  }

  for (const r of state.receivables) {
    const left = outstanding(r, state.receivableRepayments);
    if (left <= 0) continue;
    const label = `รับคืนจาก ${r.person}`;
    if (r.dueDate === null) missing.push({ id: `rcv-${r.id}`, label, hint: "ตั้งวันครบกำหนดได้ที่หน้า ลูกหนี้" });
    else if (r.dueDate.slice(0, 7) === month) found.push({ id: `rcv-${r.id}`, day: dayOf(r.dueDate), label, direction: "in", amountSatang: left });
  }

  found.sort((a, b) => a.day - b.day);
  return { events: found, unknown: missing };
}
