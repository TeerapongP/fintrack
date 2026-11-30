"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Badge, Card, CardTitle, Empty } from "@/components/ui";
import { cn } from "@/lib/utils";
import { buildCalendarEvents, type CalendarEvent, type Direction } from "../domain/calendar-events";
import { addMonths, dateInMonth, daysInMonth, formatDate, monthLabel } from "../domain/dates";
import { formatTHB } from "../domain/money";
import { useStore } from "../store/store";
import { useFinance } from "./hooks";

const WEEKDAYS = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];
const DIRECTION_DOT: Record<Direction, string> = { in: "bg-accent", out: "bg-danger", save: "bg-warn" };
const DIRECTION_LABEL: Record<Direction, string> = { in: "รับ", out: "จ่าย", save: "ออม" };

function dayOf(isoDate: string): number {
  return Number(isoDate.slice(8, 10));
}

export function CalendarView() {
  const { state, month, today, currentMonth } = useFinance();
  const setMonth = useStore((s) => s.setMonth);
  const [pickedDay, setPickedDay] = useState<number | null>(null);

  const { events, unknown } = useMemo(() => buildCalendarEvents(state, month), [state, month]);

  const dayCount = daysInMonth(month);
  const todayDay = month === currentMonth ? dayOf(today) : null;
  const selectedDay = Math.min(pickedDay ?? todayDay ?? 1, dayCount);
  const [year, monthNumber] = month.split("-").map(Number);
  const leadingBlanks = new Date(year, monthNumber - 1, 1).getDay();
  const cells: (number | null)[] = [
    ...Array.from({ length: leadingBlanks }, () => null),
    ...Array.from({ length: dayCount }, (_, i) => i + 1),
  ];

  const eventsOn = (day: number) => events.filter((e) => e.day === day);
  const selectedEvents = eventsOn(selectedDay);
  const upcoming = events.filter((e) => e.direction !== "in" && (month > currentMonth || (month === currentMonth && e.day >= dayOf(today))));
  const dateText = (day: number) => formatDate(dateInMonth(month, day));

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">ปฏิทินการเงิน</h1>
        <div className="flex items-center gap-1">
          <button type="button" aria-label="เดือนก่อนหน้า" onClick={() => setMonth(addMonths(month, -1))} className="rounded-lg p-2 hover:bg-surface-2"><ChevronLeft size={18} /></button>
          <span className="min-w-24 text-center text-sm font-medium">{monthLabel(month)}</span>
          <button type="button" aria-label="เดือนถัดไป" onClick={() => setMonth(addMonths(month, 1))} className="rounded-lg p-2 hover:bg-surface-2"><ChevronRight size={18} /></button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card>
          <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted">
            {WEEKDAYS.map((w) => <div key={w} className="py-1">{w}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {cells.map((day, i) => {
              if (day === null) return <div key={`blank-${i}`} />;
              const dayEvents = eventsOn(day);
              const isSelected = day === selectedDay;
              return (
                <button type="button"
                  key={day}
                  onClick={() => setPickedDay(day)}
                  aria-pressed={isSelected}
                  aria-label={`วันที่ ${day}${dayEvents.length ? ` มี ${dayEvents.length} รายการ` : ""}`}
                  className={cn(
                    "flex min-h-14 flex-col items-center gap-1 rounded-lg border p-1 text-sm transition sm:min-h-20 sm:items-start",
                    isSelected ? "border-accent bg-accent-soft" : "border-border hover:bg-surface-2",
                    day === todayDay && "font-bold text-accent-text",
                  )}
                >
                  <span>{day}</span>
                  <span className="flex flex-wrap justify-center gap-0.5 sm:justify-start">
                    {dayEvents.map((e) => <span key={e.id} className={cn("h-1.5 w-1.5 rounded-full", DIRECTION_DOT[e.direction])} />)}
                  </span>
                  {dayEvents.length ? <span className="hidden w-full truncate text-left text-[10px] font-normal text-muted sm:block">{dayEvents[0].label}{dayEvents.length > 1 ? ` +${dayEvents.length - 1}` : ""}</span> : null}
                </button>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted">
            {(Object.keys(DIRECTION_DOT) as Direction[]).map((d) => (
              <span key={d} className="flex items-center gap-1"><span className={cn("h-2 w-2 rounded-full", DIRECTION_DOT[d])} />{DIRECTION_LABEL[d]}</span>
            ))}
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardTitle>วันที่ {dateText(selectedDay)}</CardTitle>
            {selectedEvents.length === 0 ? (
              <p className="text-sm text-muted">ไม่มีรายการในวันนี้</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {selectedEvents.map((e) => <EventRow key={e.id} event={e} />)}
              </ul>
            )}
          </Card>

          <Card>
            <CardTitle>Upcoming Payments</CardTitle>
            {upcoming.length === 0 ? (
              <p className="text-sm text-muted">ไม่มีรายการที่ต้องจ่ายต่อจากนี้ในเดือนนี้</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {upcoming.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-2 py-2">
                    <span className="flex min-w-0 items-center gap-2 [overflow-wrap:anywhere]"><Badge tone="muted">{dateText(e.day)}</Badge><span className="min-w-0">{e.label}</span></span>
                    <span className="num shrink-0 whitespace-nowrap font-medium">{e.amountSatang === null ? "-" : formatTHB(e.amountSatang)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <Card>
        <CardTitle right={<Badge tone="warn">{unknown.length} รายการ</Badge>}>ยังไม่ระบุวันครบกำหนด</CardTitle>
        {unknown.length === 0 ? (
          <Empty title="ทุกรายการมีวันครบกำหนดแล้ว" />
        ) : (
          <>
            <p className="mb-2 text-xs text-muted">ระบบไม่เดาวันครบกำหนดให้ กรุณาระบุในหน้า หนี้สิน หรือ ตั้งค่า เพื่อให้แสดงบนปฏิทิน</p>
            <ul className="divide-y divide-border text-sm">
              {unknown.map((u) => (
                <li key={u.id} className="flex min-w-0 flex-col gap-0.5 py-2 sm:flex-row sm:items-center sm:justify-between">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{u.label}</span>
                  <span className="min-w-0 text-xs text-muted [overflow-wrap:anywhere]">{u.hint}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
    </div>
  );
}

function EventRow({ event }: { event: CalendarEvent }) {
  return (
    <li className="flex items-center justify-between gap-2 py-2">
      <span className="flex min-w-0 items-center gap-2 [overflow-wrap:anywhere]"><span className={cn("h-2 w-2 shrink-0 rounded-full", DIRECTION_DOT[event.direction])} /><span className="min-w-0">{event.label}</span></span>
      <span className="num shrink-0 whitespace-nowrap font-medium">{event.amountSatang === null ? DIRECTION_LABEL[event.direction] : formatTHB(event.amountSatang)}</span>
    </li>
  );
}
