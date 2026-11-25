import { actualSavings, monthSummary } from "./cashflow";
import { bangkokToday } from "./bangkok-time";
import { addMonths, dateInMonth, monthLabel, monthOf, type MonthKey } from "./dates";
import type { ForecastRow } from "./forecast";
import { formatTHB } from "./money";
import { debtBalance, summarizeDebt } from "./schedule";
import type { AppState } from "./types";

export interface Insight {
  id: string;
  level: "info" | "warn";
  text: string;
}

const dayNumber = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;

/** Days from `today` to the next occurrence of a due day (this month, else next month; short months clamp). */
export function daysUntilNextDue(dueDay: number, today: string): number {
  const thisMonth = monthOf(today);
  const candidate = dateInMonth(thisMonth, dueDay);
  const next = candidate >= today.slice(0, 10) ? candidate : dateInMonth(addMonths(thisMonth, 1), dueDay);
  return dayNumber(next) - dayNumber(today);
}

/** Rule-based insights. Every sentence is built from numbers computed from the user's data. */
export function buildInsights(state: AppState, month: MonthKey, currentMonth: MonthKey, forecast: ForecastRow[], today: string = bangkokToday()): Insight[] {
  const out: Insight[] = [];
  const s = monthSummary(state, month);
  const reserve = state.settings.minReserveSatang;
  const savings = actualSavings(state, month);

  out.push({
    id: "free",
    level: s.availableSatang < 0 ? "warn" : "info",
    text: s.availableSatang < 0
      ? `Cash flow ติดลบ ${formatTHB(-s.availableSatang)} ใน ${monthLabel(month)}`
      : `${monthLabel(month)} เหลือเงินสำหรับใช้จ่ายหลังหักงบและหนี้ ${formatTHB(s.availableSatang)}`,
  });

  const over = s.budgetLines.filter((l) => l.overSatang > 0);
  if (over.length) {
    out.push({ id: "over", level: "warn", text: `ใช้จ่ายเกินงบ: ${over.map((l) => `${l.item.name} เกิน ${formatTHB(l.overSatang)}`).join(", ")}` });
  } else {
    out.push({ id: "within", level: "info", text: "ยังไม่มีหมวดงบที่ใช้จ่ายเกินงบในเดือนนี้" });
  }

  const ending = state.debts
    .map((d) => ({ d, sum: summarizeDebt(d, state.payments) }))
    .filter((x) => x.sum.balance > 0 && x.sum.remainingInstallments === 1);
  if (ending.length) {
    out.push({ id: "ending", level: "info", text: `หนี้ที่เหลืองวดสุดท้าย ${ending.length} รายการ รวม ${formatTHB(ending.reduce((a, x) => a + x.sum.balance, 0))}: ${ending.map((x) => x.d.name).join(", ")}` });
  }

  const cur = forecast.find((r) => r.month === month);
  const next = forecast.find((r) => r.month === addMonths(month, 1));
  if (cur && next && cur.debtTotal > next.debtTotal) {
    out.push({ id: "relief", level: "info", text: `เดือนหน้าภาระผ่อนลดลง ${formatTHB(cur.debtTotal - next.debtTotal)} (จาก ${formatTHB(cur.debtTotal)} เหลือ ${formatTHB(next.debtTotal)})` });
  }

  out.push({ id: "reserve", level: "info", text: `เงินสำรองขั้นต่ำที่ตั้งไว้ ${formatTHB(reserve)}` });
  if (savings < reserve) {
    out.push({ id: "reserve-low", level: "warn", text: `เงินออมจริง ${formatTHB(savings)} ต่ำกว่าเงินสำรองขั้นต่ำ ${formatTHB(reserve)} ขาดอีก ${formatTHB(reserve - savings)}` });
  }

  const hit = forecast.find((r) => r.savings >= 10_000_000);
  out.push({
    id: "100k",
    level: "info",
    text: hit ? `คาดว่าเงินออมถึง ${formatTHB(10_000_000)} ในเดือน ${monthLabel(hit.month)} (ประมาณการ)` : `เงินออมยังไม่ถึง ${formatTHB(10_000_000)} ภายในช่วงประมาณการ`,
  });

  const postLeft = cur ? cur.remaining : s.availableSatang;
  const shortTermLeft = state.debts.filter((d) => d.shortTerm).reduce((a, d) => a + debtBalance(d, state.payments), 0);
  if (shortTermLeft > 0) {
    out.push({
      id: "strategy",
      level: "info",
      text: savings < reserve
        ? "แนะนำรักษาสภาพคล่องก่อน เพราะเงินออมยังต่ำกว่าเงินสำรองขั้นต่ำ"
        : postLeft > 0
          ? `เงินออมถึงเงินสำรองแล้ว และเหลือเงินเดือนละ ${formatTHB(postLeft)} สามารถพิจารณาเร่งปิดหนี้ในหน้า Simulator`
          : "ยังไม่ควรเร่งปิดหนี้ เพราะเงินเหลือรายเดือนไม่เป็นบวก",
    });
  }

  const near = month === currentMonth
    ? state.debts.filter((d) => {
      if (d.dueDay === null || debtBalance(d, state.payments) <= 0) return false;
      const days = daysUntilNextDue(d.dueDay, today);
      return days >= 0 && days <= 3;
    })
    : [];
  if (near.length) out.push({ id: "due", level: "warn", text: `หนี้ใกล้ครบกำหนดภายใน 3 วัน: ${near.map((d) => d.name).join(", ")}` });

  return out;
}
