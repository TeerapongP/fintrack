"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Tooltip, XAxis, YAxis, ResponsiveContainer } from "recharts";
import { AlertTriangle } from "lucide-react";
import { Badge, Card, CardTitle, CheckRow, Empty, Field, Input, LinkButton, MoneyText, Select, SelectionBar } from "@/components/ui";
import { monthLabel } from "../domain/dates";
import { formatTHB, parseNonNegativeBahtInput, satangToBahtString, sumSatang } from "../domain/money";
import { debtBalance } from "../domain/schedule";
import type { AppState } from "../domain/types";
import { runSimulation, STRATEGIES, type SimResult, type Strategy } from "../domain/simulator";
import { CHART, tooltipStyle } from "./chart-theme";
import { useFinance } from "./hooks";
import { useStore } from "../store/store";


interface ParsedInput {
  strategy: Strategy; lumpS: number; extraS: number; reserveS: number;
  candidateIds: string[]; customIds: string[]; discounts: Record<string, number>;
}

let lastRun: { state: AppState; currentMonth: string; inputKey: string; result: SimResult } | null = null;

/** Single-entry cache so re-renders that change nothing numeric never redo the knapsack search. */
function cachedSimulation(state: AppState, currentMonth: string, inputKey: string): SimResult {
  if (lastRun && lastRun.state === state && lastRun.currentMonth === currentMonth && lastRun.inputKey === inputKey) return lastRun.result;
  const p = JSON.parse(inputKey) as ParsedInput;
  const result = runSimulation(state, {
    strategy: p.strategy, lumpSumSatang: p.lumpS, extraMonthlySatang: p.extraS, reserveSatang: p.reserveS,
    candidateIds: p.candidateIds, customIds: p.customIds, discounts: p.discounts, currentMonth,
  });
  lastRun = { state, currentMonth, inputKey, result };
  return result;
}

export function SimulatorView() {
  const { state, currentMonth } = useFinance();
  const settings = useStore((s) => s.state.settings);
  const [strategy, setStrategy] = useState<Strategy>("cashflow");
  const [lump, setLump] = useState("5000");
  const [extra, setExtra] = useState("0");
  const [reserve, setReserve] = useState(satangToBahtString(settings.minReserveSatang));
  const open = state.debts.filter((d) => d.shortTerm && debtBalance(d, state.payments) > 0);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [custom, setCustom] = useState<Record<string, boolean>>({});
  const [discounts, setDiscounts] = useState<Record<string, string>>({});

  const candidateIds = open.filter((d) => selected[d.id] ?? true).map((d) => d.id);
  const lumpS = parseNonNegativeBahtInput(lump) ?? 0;
  const extraS = parseNonNegativeBahtInput(extra) ?? 0;
  const reserveS = parseNonNegativeBahtInput(reserve) ?? 0;
  const inputKey = JSON.stringify({
    strategy, lumpS, extraS, reserveS, candidateIds,
    customIds: open.filter((d) => custom[d.id]).map((d) => d.id),
    discounts: Object.fromEntries(Object.entries(discounts).map(([k, v]) => [k, parseNonNegativeBahtInput(v) ?? 0])),
  });
  const result = cachedSimulation(state, currentMonth, inputKey);
  const selectedDebts = open.filter((d) => selected[d.id] ?? true);

  const compare = result.rows.slice(0, 12).map((r, i) => ({ name: monthLabel(r.month, "short"), ก่อน: result.baselineRows[i].debtTotal, หลัง: r.debtTotal }));
  const row = (label: string, value: string) => <div className="flex justify-between border-b border-border py-2 text-sm last:border-0"><span className="min-w-0 text-muted">{label}</span><span className="num ml-3 text-right font-medium"><MoneyText text={value} /></span></div>;

  return (
    <div className="space-y-5">
      <h1 className="text-lg font-semibold">Debt Payoff Simulator</h1>
      <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
        <Card className="space-y-3">
          <Field label="กลยุทธ์"><Select value={strategy} onChange={(e) => setStrategy(e.target.value as Strategy)}>{STRATEGIES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</Select></Field>
          <p className="text-xs text-muted">{STRATEGIES.find((s) => s.id === strategy)?.hint}</p>
          <Field label="เงินก้อนที่มีสำหรับปิดหนี้ (บาท)"><Input inputMode="decimal" value={lump} onChange={(e) => setLump(e.target.value)} /></Field>
          <Field label="เงินโปะเพิ่มต่อเดือน (บาท)"><Input inputMode="decimal" value={extra} onChange={(e) => setExtra(e.target.value)} /></Field>
          <Field label="เงินสำรองขั้นต่ำที่ต้องรักษา (บาท)"><Input inputMode="decimal" value={reserve} onChange={(e) => setReserve(e.target.value)} /></Field>
          <div className="space-y-2">
            <p className="text-xs text-muted">เลือกรายการหนี้ที่ต้องการให้ปิดได้{strategy === "custom" ? " (ติ๊ก 'ปิด' เพื่อเลือกเอง)" : ""}</p>
            {open.length === 0 ? (
              <Empty title="ไม่มีหนี้ระยะสั้นที่ค้างอยู่" hint="เพิ่มหนี้ก่อนเพื่อจำลองการปิดหนี้" action={<LinkButton href="/debts" variant="primary">ไปที่หน้าหนี้สิน</LinkButton>} />
            ) : (
              <>
                <SelectionBar
                  selectedCount={selectedDebts.length}
                  totalCount={open.length}
                  summary={formatTHB(sumSatang(selectedDebts.map((d) => debtBalance(d, state.payments))))}
                  onSelectAll={() => setSelected(Object.fromEntries(open.map((d) => [d.id, true])))}
                  onClear={() => setSelected(Object.fromEntries(open.map((d) => [d.id, false])))}
                />
                <ul className="max-h-96 space-y-1.5 overflow-y-auto pr-1">
                  {open.map((d) => (
                    <li key={d.id}>
                      <CheckRow
                        checked={selected[d.id] ?? true}
                        onChange={(v) => setSelected({ ...selected, [d.id]: v })}
                        label={d.name}
                        hint={d.code}
                        amount={formatTHB(debtBalance(d, state.payments))}
                      >
                        <div className="space-y-1.5">
                          {strategy === "custom" ? <CheckRow checked={!!custom[d.id]} onChange={(v) => setCustom({ ...custom, [d.id]: v })} label="ปิด" /> : null}
                          <Input className="min-h-9 text-xs" aria-label={`ส่วนลดที่ยืนยันแล้วของ ${d.name}`} inputMode="decimal" placeholder="ส่วนลดที่ยืนยันแล้ว (ถ้ามี)" value={discounts[d.id] ?? ""} onChange={(e) => setDiscounts({ ...discounts, [d.id]: e.target.value })} />
                        </div>
                      </CheckRow>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </Card>

        <div className="space-y-4">
          {result.error ? <Card className="border-warn text-sm text-warn-text">{result.error}</Card> : null}
          {result.errors.map((m) => <Card key={m} className="border-warn text-sm text-warn-text">{m}</Card>)}
          {result.warnings.map((w) => <div key={w} className="flex items-start gap-2 rounded-xl border border-warn/50 bg-warn/10 p-3 text-sm text-warn-text"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{w}</div>)}
          <Card>
            <CardTitle right={<Badge tone="muted">งบปิดหนี้ {formatTHB(result.budgetSatang)}</Badge>}>ผลการจำลอง</CardTitle>
            {row("เงินที่ต้องใช้ปิดหนี้", formatTHB(result.costSatang))}
            {row("จำนวนรายการที่ปิดได้", `${result.closedCount} รายการ`)}
            {row("ค่างวดที่ลดลงต่อเดือน", formatTHB(result.monthlyReliefSatang))}
            {row("เงินสดคงเหลือหลังปิดหนี้", formatTHB(result.cashLeftSatang))}
            {result.items.some((i) => i.debt.paidOnBehalf) ? <p className="mt-2 text-xs text-muted">รวมยอดปิดของรายการจ่ายแทน ซึ่งจะได้รับโอนคืนในเดือนเดียวกัน</p> : null}
            {row("เดือนที่ปลดหนี้ทั้งหมด", result.debtFreeMonth ? `${monthLabel(result.debtFreeMonth)} (เดิม ${result.baselineDebtFreeMonth ? monthLabel(result.baselineDebtFreeMonth) : "-"})` : "เกินช่วงประมาณการ")}
            {row("เงินออมสะสมที่คาดการณ์ (36 เดือน)", `${formatTHB(result.projectedSavingsSatang)} (เดิม ${formatTHB(result.baselineSavingsSatang)})`)}
            {row("ส่วนลดที่ยืนยันแล้ว", result.interestSavedSatang === null ? "ไม่มี" : formatTHB(result.interestSavedSatang))}
            {row("ดอกเบี้ยที่ประหยัดได้", "ไม่มีข้อมูลยืนยัน")}
            <p className="mt-2 text-xs text-muted">ยอดหนี้รวมดอกเบี้ยแล้ว ระบบไม่สมมติว่าการปิดก่อนกำหนดจะประหยัดดอกเบี้ย จะแสดงเฉพาะส่วนลดที่คุณกรอกเอง</p>
          </Card>
          {result.items.length ? (
            <Card>
              <CardTitle>รายการที่ปิด</CardTitle>
              <ul className="divide-y divide-border text-sm">
                {result.items.map((i) => <li key={i.debt.id} className="flex justify-between py-1.5"><span className="min-w-0 [overflow-wrap:anywhere]">{i.debt.name}</span><span className="num shrink-0 pl-2 text-right">{formatTHB(i.costSatang)} · ลด {formatTHB(i.reliefSatang)}/เดือน</span></li>)}
              </ul>
            </Card>
          ) : null}
          <Card>
            <CardTitle>ภาระผ่อนรายเดือน ก่อน-หลัง</CardTitle>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={compare}>
                <CartesianGrid stroke={CHART.grid} vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: CHART.axis }} />
                <YAxis tick={{ fontSize: 11, fill: CHART.axis }} tickFormatter={(v) => String(Math.trunc(Number(v) / 100))} />
                <Tooltip {...tooltipStyle} formatter={(v) => formatTHB(Number(v))} />
                <Legend />
                <Bar dataKey="ก่อน" fill={CHART.debt} />
                <Bar dataKey="หลัง" fill={CHART.income} />
              </BarChart>
            </ResponsiveContainer>
          </Card>
        </div>
      </div>
    </div>
  );
}
