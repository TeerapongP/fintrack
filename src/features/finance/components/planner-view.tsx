"use client";

import { useMemo, useState } from "react";
import { Badge, Button, Card, CardTitle, CheckRow, ConfirmModal, Empty, Field, Input, LinkButton, Select, SelectionBar } from "@/components/ui";
import { cn } from "@/lib/utils";
import { monthLabel, type MonthKey } from "../domain/dates";
import {
  applyScenario, buildForecast, EMPTY_SCENARIO, hasReimbursement, isScenarioEmpty, scenarioErrors, type ForecastRow, type Scenario,
} from "../domain/forecast";
import { formatTHB, parseBahtInput, sumSatang, type Satang } from "../domain/money";
import { debtBalance } from "../domain/schedule";
import { useStore } from "../store/store";
import { useFinance } from "./hooks";

const FORECAST_MONTHS = 36;

interface Parsed {
  value: Satang;
  error: string | null;
}

function parseOptional(text: string): Parsed {
  if (text.trim() === "") return { value: 0, error: null };
  const value = parseBahtInput(text);
  return value === null ? { value: 0, error: "กรอกเป็นตัวเลข เช่น 1500 หรือ 1500.50" } : { value, error: null };
}

function parseNonNegative(text: string): Parsed {
  const parsed = parseOptional(text);
  return parsed.value < 0 ? { value: 0, error: "ต้องไม่ติดลบ" } : parsed;
}

function debtFreeMonthOf(rows: ForecastRow[]): MonthKey | null {
  return rows.find((r) => r.debtBalance === 0)?.month ?? null;
}

const tone = (s: Satang) => (s < 0 ? "text-danger-text" : "");

export function PlannerView() {
  const { state, currentMonth, forecast } = useFinance();
  const updateSettings = useStore((s) => s.updateSettings);
  const upsertBudgetItem = useStore((s) => s.upsertBudgetItem);
  const toast = useStore((s) => s.toast);

  const [salary, setSalary] = useState("");
  const [rent, setRent] = useState("");
  const [carUsed, setCarUsed] = useState(false);
  const [fuel, setFuel] = useState("");
  const [carFull, setCarFull] = useState(false);
  const [extraIncome, setExtraIncome] = useState("");
  const [payoffIds, setPayoffIds] = useState<string[]>([]);
  const [payoffMonth, setPayoffMonth] = useState<MonthKey>(currentMonth);
  const [emergencyMonth, setEmergencyMonth] = useState<MonthKey>(currentMonth);
  const [emergencyAmount, setEmergencyAmount] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  const salaryP = parseOptional(salary);
  const rentP = parseOptional(rent);
  const fuelP = parseNonNegative(fuel);
  const extraP = parseNonNegative(extraIncome);
  const emergencyP = parseNonNegative(emergencyAmount);
  const hasError = Boolean(salaryP.error || rentP.error || (carUsed && fuelP.error) || extraP.error || emergencyP.error);

  const salaryDelta = salaryP.value;
  const rentDelta = rentP.value;
  const fuelValue = fuelP.value;
  const extraValue = extraP.value;
  const emergencyValue = emergencyP.value;
  const scenario = useMemo<Scenario>(() => ({
    ...EMPTY_SCENARIO(payoffMonth),
    salaryDelta,
    rentDelta,
    fuelMonthly: carUsed ? fuelValue : null,
    carFullPayment: carFull,
    extraIncomeMonthly: extraValue,
    payoffDebtIds: payoffIds,
    emergencyExpense: emergencyValue > 0 ? { month: emergencyMonth, amount: emergencyValue } : null,
  }), [payoffMonth, salaryDelta, rentDelta, carUsed, fuelValue, carFull, extraValue, payoffIds, emergencyValue, emergencyMonth]);
  const active = !isScenarioEmpty(scenario);

  const scenarioRows = useMemo(
    () => buildForecast(applyScenario(state, scenario), { months: FORECAST_MONTHS, currentMonth }),
    [state, currentMonth, scenario],
  );

  const payoffErrors = scenarioErrors(state, scenario);
  const openDebts = state.debts.filter((d) => debtBalance(d, state.payments) > 0);
  const selectedDebts = openDebts.filter((d) => payoffIds.includes(d.id));
  const noData = state.settings.netSalarySatang === 0 && state.debts.length === 0 && state.budgetItems.length === 0;
  const monthOptions = forecast.map((r) => r.month);
  const last = forecast[forecast.length - 1];
  const scenarioLast = scenarioRows[scenarioRows.length - 1];
  const realFree = debtFreeMonthOf(forecast);
  const scenarioFree = debtFreeMonthOf(scenarioRows);
  const freeText = (m: MonthKey | null) => (m ? monthLabel(m) : "เกินช่วงประมาณการ");

  const togglePayoff = (id: string) =>
    setPayoffIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  const resetAll = () => {
    setSalary(""); setRent(""); setCarUsed(false); setFuel(""); setCarFull(false);
    setExtraIncome(""); setPayoffIds([]); setEmergencyAmount("");
  };

  const hasRepresentable = scenario.salaryDelta !== 0 || scenario.rentDelta !== 0 || scenario.fuelMonthly !== null
    || scenario.carFullPayment || scenario.extraIncomeMonthly !== 0;
  const hasNotApplied = payoffIds.length > 0 || scenario.emergencyExpense !== null;

  const applyReal = () => {
    const { settings, budgetItems } = state;
    if (scenario.salaryDelta !== 0 || scenario.extraIncomeMonthly !== 0) {
      updateSettings({
        netSalarySatang: settings.netSalarySatang + scenario.salaryDelta,
        extraIncomeMonthlySatang: settings.extraIncomeMonthlySatang + scenario.extraIncomeMonthly,
      });
    }
    for (const item of budgetItems) {
      if (item.categoryIds.includes("rent") && scenario.rentDelta !== 0) {
        upsertBudgetItem({ ...item, amountSatang: Math.max(0, item.amountSatang + scenario.rentDelta) });
      } else if (item.categoryIds.includes("fuel") && scenario.fuelMonthly !== null) {
        upsertBudgetItem({ ...item, amountSatang: scenario.fuelMonthly });
      } else if (item.categoryIds.includes("car_payment") && scenario.carFullPayment) {
        upsertBudgetItem({ ...item, amountSatang: settings.carFullPaymentSatang });
      }
    }
    toast("success", "นำสถานการณ์ไปใช้กับข้อมูลจริงแล้ว");
    setSalary(""); setRent(""); setCarUsed(false); setFuel(""); setCarFull(false); setExtraIncome("");
  };

  const finalSavingsDelta = scenarioLast.savings - last.savings;

  const cols: { label: string; get: (r: ForecastRow) => Satang; strong?: boolean }[] = [
    { label: "รายรับสุทธิ", get: (r) => r.income },
    { label: "ค่าใช้จ่ายประจำ", get: (r) => r.fixedLiving },
    { label: "PayNext", get: (r) => r.paynext },
    { label: "SPayLater", get: (r) => r.spaylater },
    { label: "โทรศัพท์", get: (r) => r.phone },
    { label: "หูฟัง", get: (r) => r.headphones },
    { label: "ค่าไปเที่ยว", get: (r) => r.trip },
    { label: "หนี้อื่น ๆ", get: (r) => r.otherDebt },
    { label: "ค่าใช้จ่ายรวม", get: (r) => r.totalExpense },
    ...(hasReimbursement(forecast) || hasReimbursement(scenarioRows) ? [{ label: "เงินที่ได้รับโอนคืน", get: (r: ForecastRow) => r.reimbursement }] : []),
    { label: "เงินเหลือ", get: (r) => r.remaining, strong: true },
    { label: "เงินออมสะสม", get: (r) => r.savings },
    { label: "หนี้คงเหลือ", get: (r) => r.debtBalance },
  ];
  const th = "whitespace-nowrap px-3 py-2 text-right font-medium";

  return (
    <div className="space-y-5">
      <h1 className="text-lg font-semibold">Monthly Financial Planner</h1>

      {noData ? <Empty title="ยังไม่มีข้อมูลสำหรับวางแผน" hint="ตั้งเงินเดือนและงบประมาณก่อน แผนรายเดือนจะคำนวณให้อัตโนมัติ" action={<LinkButton href="/settings" variant="primary">ไปที่หน้าตั้งค่า</LinkButton>} /> : null}

      <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
        <Card className="space-y-3">
          <CardTitle right={active ? <Badge tone="warn">กำลังจำลอง</Badge> : <Badge>ค่าจริง</Badge>}>สถานการณ์จำลอง</CardTitle>
          <p className="text-xs text-muted">ตัวเลขที่กรอกเป็นการจำลองเท่านั้น ไม่เปลี่ยนข้อมูลจริงจนกว่าจะกดยืนยัน</p>
          <Field label="เงินเดือนเพิ่ม/ลด ต่อเดือน (บาท, ติดลบได้)" error={salaryP.error}>
            <Input inputMode="decimal" placeholder="0" value={salary} onChange={(e) => setSalary(e.target.value)} />
          </Field>
          <Field label="ค่าเช่าเพิ่ม/ลด ต่อเดือน (บาท, ติดลบได้)" error={rentP.error}>
            <Input inputMode="decimal" placeholder="0" value={rent} onChange={(e) => setRent(e.target.value)} />
          </Field>
          <div className="space-y-2">
            <CheckRow checked={carUsed} onChange={setCarUsed} label="กลับมาใช้รถ" />
            {carUsed ? (
              <Field label="ค่าน้ำมันต่อเดือน (บาท)" error={fuelP.error}>
                <Input inputMode="decimal" placeholder="0" value={fuel} onChange={(e) => setFuel(e.target.value)} />
              </Field>
            ) : null}
            <CheckRow checked={carFull} onChange={setCarFull} label="จ่ายค่างวดรถเต็มจำนวน" amount={formatTHB(state.settings.carFullPaymentSatang)} />
          </div>
          <Field label="รายได้เสริมต่อเดือน (บาท)" error={extraP.error}>
            <Input inputMode="decimal" placeholder="0" value={extraIncome} onChange={(e) => setExtraIncome(e.target.value)} />
          </Field>

          <div className="space-y-2">
            <p className="text-xs text-muted">ปิดหนี้ก่อนกำหนด</p>
            {openDebts.length === 0 ? <p className="text-xs text-muted">ไม่มีหนี้คงค้าง</p> : (
              <>
                <SelectionBar
                  selectedCount={selectedDebts.length}
                  totalCount={openDebts.length}
                  summary={formatTHB(sumSatang(selectedDebts.map((d) => debtBalance(d, state.payments))))}
                  onSelectAll={() => setPayoffIds(openDebts.map((d) => d.id))}
                  onClear={() => setPayoffIds([])}
                />
                <ul className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                  {openDebts.map((d) => (
                    <li key={d.id}>
                      <CheckRow checked={payoffIds.includes(d.id)} onChange={() => togglePayoff(d.id)} label={d.name} hint={d.code} amount={formatTHB(debtBalance(d, state.payments))} />
                    </li>
                  ))}
                </ul>
              </>
            )}
            {payoffErrors.map((m) => <p key={m} role="alert" className="rounded-lg border border-warn/50 bg-warn/10 p-2 text-xs text-warn-text">{m}</p>)}
            <Field label="เดือนที่ปิดหนี้">
              <Select value={payoffMonth} onChange={(e) => setPayoffMonth(e.target.value)}>
                {monthOptions.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
              </Select>
            </Field>
          </div>

          <div className="space-y-2">
            <Field label="ค่าใช้จ่ายฉุกเฉิน (บาท)" error={emergencyP.error}>
              <Input inputMode="decimal" placeholder="0" value={emergencyAmount} onChange={(e) => setEmergencyAmount(e.target.value)} />
            </Field>
            <Field label="เดือนที่เกิดค่าใช้จ่ายฉุกเฉิน">
              <Select value={emergencyMonth} onChange={(e) => setEmergencyMonth(e.target.value)}>
                {monthOptions.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
              </Select>
            </Field>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <Button variant="primary" disabled={!hasRepresentable || hasError} onClick={() => setConfirmOpen(true)}>ยืนยันใช้จริง</Button>
            <Button onClick={resetAll} disabled={!active && emergencyAmount === ""}>ล้างสถานการณ์</Button>
          </div>
          <p className="text-xs text-muted">การปิดหนี้ก่อนกำหนดและค่าใช้จ่ายฉุกเฉินเป็นเหตุการณ์ครั้งเดียว จึงไม่ถูกบันทึกลงข้อมูลจริงอัตโนมัติ ให้บันทึกเองในหน้า หนี้สิน และ รายการ เมื่อเกิดขึ้นจริง</p>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardTitle>เปรียบเทียบผลลัพธ์</CardTitle>
            {active ? (
              <dl className="divide-y divide-border text-sm">
                <Compare label={`เงินออมสะสม ${monthLabel(last.month, "short")}`} real={formatTHB(last.savings)} scenario={formatTHB(scenarioLast.savings)} delta={finalSavingsDelta} />
                <Compare label="เดือนปลดหนี้ระยะสั้น" real={freeText(realFree)} scenario={freeText(scenarioFree)} delta={null} />
                <Compare label={`หนี้คงเหลือ ${monthLabel(last.month, "short")}`} real={formatTHB(last.debtBalance)} scenario={formatTHB(scenarioLast.debtBalance)} delta={last.debtBalance - scenarioLast.debtBalance} />
              </dl>
            ) : <p className="text-sm text-muted">กรอกสถานการณ์ทางซ้ายเพื่อเปรียบเทียบกับแผนจริง</p>}
          </Card>
        </div>
      </div>

      <Card className="p-0">
        <div className="p-4 pb-0"><CardTitle>ตารางแผนรายเดือน ({FORECAST_MONTHS} เดือน)</CardTitle></div>
        <div className="overflow-x-auto md:max-h-[36rem] md:overflow-y-auto">
          <table className="num w-full min-w-max border-collapse text-sm">
            <thead className="sticky top-0 z-20 bg-surface">
              <tr className="border-b border-border text-xs text-muted">
                <th className="sticky left-0 z-10 bg-surface px-3 py-2 text-left font-medium">เดือน</th>
                {cols.map((c) => <th key={c.label} className={th}>{c.label}</th>)}
                {active ? (
                  <>
                    <th className={cn(th, "text-accent-text")}>เงินเหลือ (จำลอง)</th>
                    <th className={cn(th, "text-accent-text")}>ส่วนต่าง</th>
                    <th className={cn(th, "text-accent-text")}>เงินออม (จำลอง)</th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {forecast.map((r, i) => {
                const sc = scenarioRows[i];
                const delta = sc.remaining - r.remaining;
                return (
                  <tr key={r.month} className={cn("border-b border-border last:border-0", r.month === currentMonth && "bg-accent-soft")}>
                    <th scope="row" className={cn("sticky left-0 z-10 whitespace-nowrap px-3 py-2 text-left font-medium", r.month === currentMonth ? "bg-accent-soft" : "bg-surface")}>{monthLabel(r.month, "short")}</th>
                    {cols.map((c) => {
                      const v = c.get(r);
                      return <td key={c.label} className={cn("whitespace-nowrap px-3 py-2 text-right", c.strong && "font-semibold", c.label === "เงินเหลือ" && tone(v))}>{formatTHB(v, { symbol: false })}</td>;
                    })}
                    {active ? (
                      <>
                        <td className={cn("whitespace-nowrap px-3 py-2 text-right font-semibold", tone(sc.remaining))}>{formatTHB(sc.remaining, { symbol: false })}</td>
                        <td className={cn("whitespace-nowrap px-3 py-2 text-right", delta > 0 && "text-accent-text", delta < 0 && "text-danger-text")}>{formatTHB(delta, { sign: true, symbol: false })}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">{formatTHB(sc.savings, { symbol: false })}</td>
                      </>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="p-4 pt-2 text-xs text-muted">หน่วยเป็นบาท เดือนปัจจุบันไฮไลต์ไว้ เดือนที่ผ่านมาใช้ยอดโอนออมที่บันทึกจริง ส่วนเดือนต่อจากนี้สมมติว่าเก็บเงินเหลือทั้งหมด (เป็นการประมาณ) คอลัมน์ “เงินที่ได้รับโอนคืน” คือเงินที่สมมติว่าได้รับคืนเท่าค่างวดของหนี้ที่ติ๊ก “จ่ายแทนคนอื่น” และรวมอยู่ใน “เงินเหลือ” แล้ว</p>
      </Card>

      <ConfirmModal
        open={confirmOpen}
        title="ยืนยันใช้สถานการณ์นี้จริง?"
        confirmLabel="ยืนยันใช้จริง"
        onConfirm={applyReal}
        onClose={() => setConfirmOpen(false)}
        body={
          <ul className="list-disc space-y-1 pl-5">
            {scenario.salaryDelta !== 0 ? <li>เงินเดือนสุทธิ {formatTHB(scenario.salaryDelta, { sign: true })} ต่อเดือน</li> : null}
            {scenario.rentDelta !== 0 ? <li>ค่าเช่า {formatTHB(scenario.rentDelta, { sign: true })} ต่อเดือน</li> : null}
            {scenario.fuelMonthly !== null ? <li>ค่าน้ำมันเป็น {formatTHB(scenario.fuelMonthly)} ต่อเดือน</li> : null}
            {scenario.carFullPayment ? <li>ค่างวดรถเป็น {formatTHB(state.settings.carFullPaymentSatang)} ต่อเดือน</li> : null}
            {scenario.extraIncomeMonthly !== 0 ? <li>รายได้เสริม {formatTHB(scenario.extraIncomeMonthly, { sign: true })} ต่อเดือน</li> : null}
            {hasNotApplied ? <li className="list-none text-warn-text">ปิดหนี้ก่อนกำหนดและค่าใช้จ่ายฉุกเฉินจะไม่ถูกบันทึก</li> : null}
          </ul>
        }
      />
    </div>
  );
}

function Compare({ label, real, scenario, delta }: { label: string; real: string; scenario: string; delta: Satang | null }) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <dt className="text-muted">{label}</dt>
      <dd className="num sm:min-w-40 sm:text-right">เดิม {real}</dd>
      <dd className={cn("num font-medium sm:min-w-52 sm:text-right", delta !== null && delta > 0 && "text-accent-text", delta !== null && delta < 0 && "text-danger-text")}>
        จำลอง {scenario}{delta !== null && delta !== 0 ? ` (${formatTHB(delta, { sign: true })})` : ""}
      </dd>
    </div>
  );
}
