"use client";

import { useMemo } from "react";
import { useStore } from "../store/store";
import { computeKpis, monthSummary } from "../domain/cashflow";
import { currentMonthOf } from "../domain/bangkok-time";
import { buildForecast } from "../domain/forecast";

export function useFinance() {
  const state = useStore((s) => s.state);
  const month = useStore((s) => s.selectedMonth);
  const today = useStore((s) => s.today);
  const currentMonth = currentMonthOf(today);
  const kpis = useMemo(() => computeKpis(state, month), [state, month]);
  const summary = useMemo(() => monthSummary(state, month), [state, month]);
  const forecast = useMemo(
    () => buildForecast(state, { months: 36, currentMonth }),
    [state, currentMonth],
  );
  return { state, month, today, currentMonth, kpis, summary, forecast };
}
