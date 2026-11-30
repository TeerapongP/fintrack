"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, ConfirmModal, Empty, Field, Input, Modal, ProgressBar, MODAL_FOOTER } from "@/components/ui";
import { actualSavings } from "../domain/cashflow";
import { monthLabel } from "../domain/dates";
import { debtFreeMonth } from "../domain/forecast";
import { debtFreeProgress } from "../domain/goals";
import { formatTHB, parseBahtInput } from "../domain/money";
import { totalDebtBalance } from "../domain/schedule";
import type { Goal } from "../domain/types";
import { useStore } from "../store/store";
import { useFinance } from "./hooks";
import { newId } from "@/lib/uuid";

export function GoalsView() {
  const { state, month, currentMonth, summary, forecast } = useFinance();
  const store = useStore();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [del, setDel] = useState<Goal | null>(null);

  const savings = actualSavings(state, currentMonth);
  const shortDebt = totalDebtBalance(state, { shortTermOnly: true });
  const baseline = state.settings.baselineDebtSatang;
  const goals = [...state.goals].sort((a, b) => a.sortOrder - b.sortOrder);
  const contribution = Math.max(0, forecast.find((r) => r.month >= currentMonth)?.remaining ?? summary.availableSatang);

  function completion(g: Goal): string {
    if (g.kind === "debt_free") { const m = debtFreeMonth(state); return m ? monthLabel(m) : "ปลดหนี้แล้ว"; }
    if (savings >= g.targetSatang) return "สำเร็จแล้ว";
    const hit = forecast.find((r) => r.month >= currentMonth && r.savings >= g.targetSatang);
    return hit ? monthLabel(hit.month) : "เกินช่วงประมาณการ";
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div><h1 className="text-lg font-semibold">เป้าหมายเงินออม</h1><p className="text-xs text-muted">เงินออมจริงตอนนี้ {formatTHB(savings)} · Emergency Fund ทุกระดับคือ milestone ของเงินก้อนเดียวกัน ไม่นับซ้ำ</p></div>
        <Button variant="primary" className="shrink-0" onClick={() => setAdding(true)}><Plus size={16} />เพิ่มเป้าหมาย</Button>
      </div>
      {goals.length === 0 ? <Empty title="ยังไม่มีเป้าหมาย" hint="ตั้งเป้าหมายเงินออม เช่น กองทุนฉุกเฉินหรือเงินดาวน์" action={<Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} />เพิ่มเป้าหมายแรก</Button>} /> : (
        <div className="grid gap-3 md:grid-cols-2">
          {goals.map((g) => {
            const isDebt = g.kind === "debt_free";
            const debtFree = isDebt ? debtFreeProgress(baseline, shortDebt) : null;
            const current = debtFree ? debtFree.paidOffSatang : savings;
            const goalTarget = isDebt ? baseline : g.targetSatang;
            const pct = debtFree ? debtFree.pct : goalTarget === 0 ? 100 : Math.min(100, (current / goalTarget) * 100);
            const done = debtFree ? debtFree.status === "done" : pct >= 100;
            return (
              <Card key={g.id}>
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 font-medium [overflow-wrap:anywhere]">{g.name}</p>
                  <div className="flex items-center gap-1">{done ? <Badge tone="ok">สำเร็จ</Badge> : debtFree?.status === "empty" ? <Badge tone="muted">ยังไม่เริ่ม</Badge> : null}{g.kind === "custom" ? <button type="button" aria-label="ลบเป้าหมาย" onClick={() => setDel(g)} className="rounded p-1 text-danger-text hover:bg-surface-2"><Trash2 size={14} /></button> : null}</div>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-y-1 text-xs text-muted">
                  <dt>{isDebt ? "ปลดหนี้แล้ว" : "ปัจจุบัน"}</dt><dd className="num text-right text-foreground">{formatTHB(current)}</dd>
                  <dt>{isDebt ? "หนี้ตั้งต้น" : "เป้าหมาย"}</dt><dd className="num text-right text-foreground">{formatTHB(goalTarget)}</dd>
                  <dt>{isDebt ? "คงเหลือ" : "สะสมต่อเดือน (ประมาณการ)"}</dt><dd className="num text-right text-foreground">{formatTHB(isDebt ? shortDebt : contribution)}</dd>
                  <dt>คาดว่าสำเร็จ</dt><dd className="text-right text-foreground">{debtFree?.status === "empty" ? "ยังไม่มีหนี้ระยะสั้น" : completion(g)}</dd>
                </dl>
                <div className="mt-3"><ProgressBar value={pct} /><p className="mt-1 text-right text-xs text-muted">{pct.toFixed(1)}%</p></div>
              </Card>
            );
          })}
        </div>
      )}
      <p className="text-xs text-muted">เดือน {monthLabel(month)} · ตัวเลขสะสมต่อเดือนและวันที่คาดว่าสำเร็จเป็นการประมาณการจากเงินเหลือของแผนรายเดือน ส่วนเงินออมปัจจุบันนับจากยอดตั้งต้นและรายการ Savings / Emergency Fund ที่บันทึกจริง</p>

      <Modal open={adding} title="เพิ่มเป้าหมาย" onClose={() => setAdding(false)}>
        <div className="grid gap-3">
          <Field label="ชื่อเป้าหมาย"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="จำนวนเงินเป้าหมาย (บาท)"><Input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} /></Field>
          <div className={MODAL_FOOTER}><Button onClick={() => setAdding(false)}>ยกเลิก</Button><Button variant="primary" onClick={() => {
            const t = parseBahtInput(target);
            if (!name.trim() || t === null || t <= 0) { store.toast("error", "กรอกชื่อและจำนวนเงินให้ถูกต้อง"); return; }
            store.upsertGoal({ id: newId(), name: name.trim(), kind: "custom", targetSatang: t, sortOrder: state.goals.length });
            store.toast("success", "เพิ่มเป้าหมายแล้ว"); setAdding(false); setName(""); setTarget("");
          }}>บันทึก</Button></div>
        </div>
      </Modal>
      <ConfirmModal open={!!del} danger title="ลบเป้าหมาย" body={del && <>ลบ {del.name}?</>} confirmLabel="ลบ" onConfirm={() => del && store.deleteGoal(del.id)} onClose={() => setDel(null)} />
    </div>
  );
}
