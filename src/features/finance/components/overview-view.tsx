"use client";

import { AlertTriangle, Info } from "lucide-react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardTitle, Empty, Kpi } from "@/components/ui";
import { categoryName } from "../domain/categories";
import { transactionsInMonth, isSpend } from "../domain/cashflow";
import { monthLabel } from "../domain/dates";
import { debtFreeMonth, hasReimbursement } from "../domain/forecast";
import { formatTHB } from "../domain/money";
import { buildInsights } from "../domain/insights";
import { totalOutstanding } from "../domain/receivables";
import { CHART, PIE_COLORS, tooltipStyle } from "./chart-theme";
import { OnboardingCard } from "./onboarding-card";
import { useFinance } from "./hooks";

/** Chart values stay in satang; only axis labels are shown as whole baht. */
const axisFmt = (satang: number) => {
  const baht = Math.trunc(satang / 100);
  return Math.abs(baht) >= 1000 ? `${Math.round(baht / 1000)}k` : String(baht);
};

export function OverviewView() {
  const { state, month, today, currentMonth, kpis, summary, forecast } = useFinance();
  const insights = buildInsights(state, month, currentMonth, forecast, today);

  const spendByCat = Object.entries(
    transactionsInMonth(state.transactions, month).filter(isSpend).reduce<Record<string, number>>((acc, t) => {
      acc[t.categoryId] = (acc[t.categoryId] ?? 0) + t.amountSatang;
      return acc;
    }, {}),
  ).map(([id, v]) => ({ name: categoryName(state, id), value: v }));
  const breakdown = [
    ...spendByCat,
    ...(summary.debtBurdenSatang > 0 ? [{ name: "ภาระผ่อนหนี้", value: summary.debtBurdenSatang }] : []),
  ];

  const series = forecast.slice(0, 13).map((r) => ({
    name: monthLabel(r.month, "short"),
    รายรับ: r.income,
    รายจ่าย: r.totalExpense,
    เงินเหลือ: r.remaining,
    หนี้คงเหลือ: r.debtBalance,
    เงินออม: r.savings,
  }));
  const debtFree = debtFreeMonth(state);
  const needsSetup = state.debts.length === 0 && state.budgetItems.length === 0 && state.transactions.length === 0;
  const shortDebtBars = forecast.filter((r) => r.debtTotal > 0 || r.debtBalance > 0).slice(0, 12).map((r) => ({ name: monthLabel(r.month, "short"), ภาระผ่อน: r.debtTotal }));

  return (
    <div className="space-y-5">
      <h1 className="text-lg font-semibold">ภาพรวม {monthLabel(month)}</h1>

      {needsSetup ? <OnboardingCard currentMonth={currentMonth} hasSalary={state.settings.netSalarySatang > 0} /> : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="รายรับเดือนนี้" value={formatTHB(kpis.income)} tone="ok" />
        <Kpi label="รายจ่ายจริงเดือนนี้" value={formatTHB(kpis.actualExpense)} hint="รายการที่บันทึก + หนี้ที่จ่ายแล้ว" />
        <Kpi label="ภาระผ่อนหนี้เดือนนี้" value={formatTHB(kpis.debtBurden)} tone="warn" />
        <Kpi label="เงินคงเหลือที่ใช้ได้" value={formatTHB(kpis.available)} hint="หลังหักงบ ค่าใช้จ่ายจริง และหนี้" tone={kpis.available < 0 ? "danger" : "ok"} />
        <Kpi label="เงินออมสะสม (จริง)" value={formatTHB(kpis.actualSavings)} />
        <Kpi label="หนี้คงเหลือทั้งหมด" value={formatTHB(kpis.totalDebt)} hint={`ระยะสั้น ${formatTHB(kpis.shortTermDebt)}`} />
        <Kpi label="Savings Rate" value={`${kpis.savingsRatePct.toFixed(1)}%`} />
        <Kpi label="Debt-to-Income" value={`${kpis.dtiPct.toFixed(1)}%`} tone={kpis.dtiPct > 40 ? "danger" : kpis.dtiPct > 30 ? "warn" : "ok"} />
      </div>

      {state.receivables.length > 0 ? (
        <p className="text-xs text-muted">ยอดที่คนอื่นค้างชำระเรา {formatTHB(totalOutstanding(state))} (ไม่นับรวมใน Cash Flow จนกว่าจะได้รับจริง)</p>
      ) : null}

      <Card>
        <CardTitle>Smart Insights</CardTitle>
        {insights.length === 0 ? <Empty title="ยังไม่มีข้อมูลให้วิเคราะห์" /> : (
          <ul className="space-y-2">
            {insights.map((i) => (
              <li key={i.id} className="flex gap-2 text-sm">
                {i.level === "warn" ? <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warn-text" /> : <Info size={16} className="mt-0.5 shrink-0 text-accent-text" />}
                <span>{i.text}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle>Income vs Expenses</CardTitle>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={series}>
              <CartesianGrid stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: CHART.axis }} />
              <YAxis tickFormatter={axisFmt} tick={{ fontSize: 11, fill: CHART.axis }} />
              <Tooltip {...tooltipStyle} formatter={(v) => formatTHB(Number(v))} />
              <Legend />
              <Bar dataKey="รายรับ" fill={CHART.income} radius={[3, 3, 0, 0]} />
              <Bar dataKey="รายจ่าย" fill={CHART.expense} radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Card>
        <Card>
          <CardTitle>Expense Breakdown</CardTitle>
          {breakdown.length === 0 ? <Empty title="ยังไม่มีรายจ่าย" hint="เพิ่มรายการในหน้า Transactions" /> : (
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={breakdown} dataKey="value" nameKey="name" innerRadius={50} outerRadius={85}>
                  {breakdown.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                </Pie>
                <Tooltip {...tooltipStyle} formatter={(v) => formatTHB(Number(v))} />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          )}
        </Card>
        <Card>
          <CardTitle>Debt Balance Over Time</CardTitle>
          <ResponsiveContainer width="100%" height={240}>
            <AreaChart data={series}>
              <CartesianGrid stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: CHART.axis }} />
              <YAxis tickFormatter={axisFmt} tick={{ fontSize: 11, fill: CHART.axis }} />
              <Tooltip {...tooltipStyle} formatter={(v) => formatTHB(Number(v))} />
              <Area dataKey="หนี้คงเหลือ" stroke={CHART.debt} fill={CHART.debt} fillOpacity={0.15} />
            </AreaChart>
          </ResponsiveContainer>
        </Card>
        <Card>
          <CardTitle>Savings Growth (คาดการณ์)</CardTitle>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={series}>
              <CartesianGrid stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: CHART.axis }} />
              <YAxis tickFormatter={axisFmt} tick={{ fontSize: 11, fill: CHART.axis }} />
              <Tooltip {...tooltipStyle} formatter={(v) => formatTHB(Number(v))} />
              <Line dataKey="เงินออม" stroke={CHART.savings} strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
          <p className="mt-2 text-xs text-muted">เส้นนี้เป็นการคาดการณ์ ไม่ใช่ยอดเงินออมจริง</p>
        </Card>
        <Card>
          <CardTitle>Monthly Cash Flow</CardTitle>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={series}>
              <CartesianGrid stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: CHART.axis }} />
              <YAxis tickFormatter={axisFmt} tick={{ fontSize: 11, fill: CHART.axis }} />
              <Tooltip {...tooltipStyle} formatter={(v) => formatTHB(Number(v))} />
              <Bar dataKey="เงินเหลือ" radius={[3, 3, 0, 0]}>
                {series.map((r, i) => <Cell key={i} fill={r.เงินเหลือ >= 0 ? CHART.income : CHART.expense} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          {hasReimbursement(forecast) ? <p className="mt-2 text-xs text-muted">เงินเหลือรวมเงินที่ได้รับโอนคืน</p> : null}
        </Card>
        <Card>
          <CardTitle>Debt-Free Timeline</CardTitle>
          {debtFree ? <p className="mb-2 text-sm">คาดว่าปลดหนี้ระยะสั้นทั้งหมดในเดือน <b>{monthLabel(debtFree)}</b></p> : <p className="mb-2 text-sm text-muted">ไม่มีหนี้ระยะสั้น</p>}
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={shortDebtBars}>
              <CartesianGrid stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: CHART.axis }} />
              <YAxis tickFormatter={axisFmt} tick={{ fontSize: 11, fill: CHART.axis }} />
              <Tooltip {...tooltipStyle} formatter={(v) => formatTHB(Number(v))} />
              <Bar dataKey="ภาระผ่อน" fill={CHART.debt} radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Card>
      </div>
    </div>
  );
}
