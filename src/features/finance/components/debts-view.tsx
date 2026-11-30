"use client";

import { CheckCircle2, History, Pencil, Plus, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { Badge, Button, Card, CheckRow, ConfirmModal, Empty, Field, Input, Modal, MonthInput, ProgressBar, Select, MODAL_FOOTER } from "@/components/ui";
import { cn } from "@/lib/utils";
import { markInstallmentPaid, partialPay, payOffDebt, undoInstallment, undoPayment } from "../domain/commands";
import { formatDateTime, monthLabel } from "../domain/dates";
import { INT4_MAX, MAX_REMAINING_INSTALLMENTS } from "../domain/limits";
import { bangkokNowISO } from "../domain/bangkok-time";
import { formatTHB, parseBahtInput, satangToBahtString } from "../domain/money";
import { activePayments, debtSlots, debtStatus, summarizeDebt, totalDebtBalance, type DebtStatus } from "../domain/schedule";
import type { Debt, DebtGroup } from "../domain/types";
import { useStore } from "../store/store";
import { useFinance } from "./hooks";
import { pruneChangedErrors } from "@/components/form-errors";
import { newId } from "@/lib/uuid";

const STATUS: Record<DebtStatus, { label: string; tone: "ok" | "warn" | "danger" | "muted" }> = {
  paid_off: { label: "ปิดหนี้แล้ว", tone: "ok" },
  paid: { label: "ชำระเดือนนี้แล้ว", tone: "ok" },
  due: { label: "รอชำระเดือนนี้", tone: "warn" },
  overdue: { label: "ค้างชำระ", tone: "danger" },
  upcoming: { label: "ยังไม่ถึงกำหนด", tone: "muted" },
};
const GROUPS: { id: DebtGroup; label: string }[] = [
  { id: "paynext", label: "PayNext" }, { id: "spaylater", label: "SPayLater" }, { id: "phone", label: "โทรศัพท์" },
  { id: "headphones", label: "หูฟัง" }, { id: "trip", label: "ค่าไปเที่ยว" }, { id: "other", label: "อื่น ๆ" },
];

type Action = { kind: "pay" | "payoff" | "undo" | "partial" | "delete" | "history"; debt: Debt } | null;
interface Draft { id?: string; code: string; name: string; provider: string; group: DebtGroup; monthly: string; remaining: string; total: string; firstDueMonth: string; dueDay: string; apr: string; allowPartial: boolean; shortTerm: boolean }

const debtSchema = z.object({
  code: z.string().trim().min(1, "ใส่รหัส"), name: z.string().trim().min(1, "ใส่ชื่อรายการ"),
  monthly: z.string().refine((v) => { const s = parseBahtInput(v); return s !== null && s >= 0; }, "จำนวนเงินไม่ถูกต้อง"),
  remaining: z.string().regex(/^\d+$/, "ใส่จำนวนงวดเป็นจำนวนเต็ม")
    .refine((v) => +v <= MAX_REMAINING_INSTALLMENTS, `งวดที่เหลือต้องไม่เกิน ${MAX_REMAINING_INSTALLMENTS.toLocaleString("en-US")} งวด`),
  firstDueMonth: z.string().regex(/^\d{4}-\d{2}$/, "กรอกเดือนเป็น MM/yyyy"),
  dueDay: z.string().refine((v) => v === "" || (/^\d+$/.test(v) && +v >= 1 && +v <= 31), "วันที่ 1-31"),
  apr: z.string().refine((v) => v === "" || (/^\d{1,3}(\.\d{1,3})?$/.test(v) && +v <= 999.999), "APR ต้องอยู่ระหว่าง 0-999.999"),
  total: z.string().regex(/^\d*$/, "ใส่จำนวนงวดเป็นจำนวนเต็ม")
    .refine((v) => v === "" || +v <= INT4_MAX, `งวดทั้งหมดต้องไม่เกิน ${INT4_MAX.toLocaleString("en-US")} งวด`),
}).refine((v) => v.total === "" || +v.total >= +v.remaining, { path: ["total"], message: "งวดทั้งหมดต้องไม่น้อยกว่างวดที่เหลือ" });

export function DebtsView() {
  const { state, month } = useFinance();
  const store = useStore();
  const [action, setAction] = useState<Action>(null);
  const [amount, setAmount] = useState("");
  const [discount, setDiscount] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const changeDraft = (next: Draft) => {
    if (draft) setErrors((e) => pruneChangedErrors(e, draft, next, { remaining: ["total"] }));
    setDraft(next);
  };
  const now = () => bangkokNowISO();

  const targetMonth = (d: Debt) => {
    const slots = debtSlots(d, state.payments);
    return slots.find((s) => s.month === month && s.status === "unpaid")?.month ?? slots.find((s) => s.status === "unpaid")?.month ?? month;
  };

  function openEdit(d?: Debt) {
    setErrors({});
    setDraft(d ? { id: d.id, code: d.code, name: d.name, provider: d.provider, group: d.group, monthly: satangToBahtString(d.monthlyPaymentSatang), remaining: String(d.remainingInstallments), total: d.totalInstallments?.toString() ?? "", firstDueMonth: d.firstDueMonth, dueDay: d.dueDay?.toString() ?? "", apr: d.aprPercent?.toString() ?? "", allowPartial: d.allowPartial, shortTerm: d.shortTerm }
      : { code: "", name: "", provider: "", group: "other", monthly: "", remaining: "1", total: "", firstDueMonth: month, dueDay: "", apr: "", allowPartial: false, shortTerm: true });
  }
  function saveDebt() {
    if (!draft) return;
    const p = debtSchema.safeParse(draft);
    const dup = state.debts.some((d) => d.code.trim().toUpperCase() === draft.code.trim().toUpperCase() && d.id !== draft.id);
    if (!p.success || dup) {
      const e = p.success ? {} : Object.fromEntries(p.error.issues.map((i) => [String(i.path[0]), i.message]));
      if (dup) e.code = "รหัสนี้ถูกใช้แล้ว";
      setErrors(e);
      return;
    }
    store.upsertDebt({
      id: draft.id ?? newId(), code: draft.code.trim().toUpperCase(), name: draft.name.trim(), provider: draft.provider.trim() || "-",
      group: draft.group, monthlyPaymentSatang: parseBahtInput(draft.monthly)!, remainingInstallments: +draft.remaining,
      totalInstallments: draft.total ? +draft.total : null, firstDueMonth: draft.firstDueMonth, dueDay: draft.dueDay ? +draft.dueDay : null,
      aprPercent: draft.apr ? +draft.apr : null, allowPartial: draft.allowPartial, shortTerm: draft.shortTerm,
      createdAt: state.debts.find((d) => d.id === draft.id)?.createdAt ?? new Date().toISOString(),
    });
    store.toast("success", draft.id ? "แก้ไขหนี้แล้ว" : "เพิ่มหนี้แล้ว");
    setDraft(null);
  }

  const close = () => { setAction(null); setAmount(""); setDiscount(""); };
  const a = action;
  const sum = a ? summarizeDebt(a.debt, state.payments) : null;
  const history = a?.kind === "history" ? state.payments.filter((p) => p.debtId === a.debt.id).sort((x, y) => y.paidAt.localeCompare(x.paidAt)) : [];
  const groups = GROUPS.filter((g) => state.debts.some((d) => d.group === g.id));
  const owedByProvider = new Map<string, { label: string; items: number; balance: number; monthly: number }>();
  for (const d of state.debts) {
    const balance = summarizeDebt(d, state.payments).balance;
    if (balance <= 0) continue;
    const label = d.provider.trim() || "ไม่ระบุผู้ให้บริการ";
    const key = label.toLowerCase();
    const row = owedByProvider.get(key) ?? { label, items: 0, balance: 0, monthly: 0 };
    row.items += 1; row.balance += balance; row.monthly += d.monthlyPaymentSatang;
    owedByProvider.set(key, row);
  }
  const owedRows = [...owedByProvider.values()].sort((x, y) => y.balance - x.balance);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">หนี้สิน</h1>
          <p className="text-xs text-muted">หนี้ระยะสั้นคงเหลือ <span className="num font-medium text-foreground">{formatTHB(totalDebtBalance(state, { shortTermOnly: true }))}</span></p>
        </div>
        <Button variant="primary" onClick={() => openEdit()}><Plus size={16} />เพิ่มหนี้</Button>
      </div>

      {owedRows.length > 0 ? (
        <Card>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">สรุปหนี้ที่เหลือ</h2>
            <p className="num text-lg font-semibold">{formatTHB(totalDebtBalance(state))}</p>
          </div>
          <ul className="mt-2 divide-y divide-border">
            {owedRows.map((r) => (
              <li key={r.label} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium">{r.label}</p>
                  <p className="text-xs text-muted">{r.items} รายการ · ผ่อนรวม {formatTHB(r.monthly)}/เดือน</p>
                </div>
                <p className="num shrink-0 font-semibold">{formatTHB(r.balance)}</p>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {state.debts.length === 0 ? <Empty title="ยังไม่มีรายการหนี้" hint="เพิ่มหนี้ผ่อนชำระของคุณเพื่อติดตามยอดคงเหลือและกำหนดชำระ" action={<Button variant="primary" onClick={() => openEdit()}><Plus size={16} />เพิ่มหนี้รายการแรก</Button>} /> : groups.map((g) => (
        <section key={g.id} className="space-y-2">
          <h2 className="text-sm font-semibold text-muted">{g.label}</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {state.debts.filter((d) => d.group === g.id).map((d) => {
              const s = summarizeDebt(d, state.payments);
              const st = STATUS[debtStatus(d, state.payments, month)];
              const slot = debtSlots(d, state.payments).find((x) => x.month === month);
              const canPay = s.balance > 0 && !!debtSlots(d, state.payments).find((x) => x.status === "unpaid");
              return (
                <Card key={d.id} className={s.balance === 0 ? "opacity-70" : ""}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0"><p className="truncate font-medium">{d.name}</p><p className="text-xs text-muted">{d.code} · {d.provider}</p></div>
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </div>
                  <p className="num mt-2 text-xl font-semibold">{formatTHB(s.balance)}</p>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted">
                    <dt>ค่างวด/เดือน</dt><dd className="num text-right text-foreground">{formatTHB(d.monthlyPaymentSatang)}</dd>
                    <dt>ชำระแล้ว / เหลือ</dt><dd className="text-right text-foreground">{s.paidInstallments} / {s.remainingInstallments} งวด</dd>
                    <dt>วันครบกำหนด</dt><dd className="text-right text-foreground">{d.dueDay ? `ทุกวันที่ ${d.dueDay}` : "ยังไม่ระบุ"}</dd>
                    <dt>คาดว่าผ่อนหมด</dt><dd className="text-right text-foreground">{s.payoffMonth ? monthLabel(s.payoffMonth) : "-"}</dd>
                  </dl>
                  <div className="mt-3"><ProgressBar value={s.progressPct} /><p className="mt-1 text-right text-xs text-muted">{s.progressPct}%</p></div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {canPay ? <Button size="sm" variant="primary" onClick={() => setAction({ kind: "pay", debt: d })}><CheckCircle2 size={14} />Mark as Paid</Button> : null}
                    {slot?.status === "paid" ? <Button size="sm" onClick={() => setAction({ kind: "undo", debt: d })}><Undo2 size={14} />Undo</Button> : null}
                    {canPay ? <Button size="sm" onClick={() => setAction({ kind: "payoff", debt: d })}>Pay Off</Button> : null}
                    {canPay && d.allowPartial ? <Button size="sm" onClick={() => setAction({ kind: "partial", debt: d })}>ชำระบางส่วน</Button> : null}
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => setAction({ kind: "history", debt: d })}><History size={14} />ประวัติ</Button>
                      <Button size="sm" variant="ghost" aria-label="แก้ไขหนี้" onClick={() => openEdit(d)}><Pencil size={14} /></Button>
                      <Button size="sm" variant="ghost" aria-label="ลบหนี้" onClick={() => setAction({ kind: "delete", debt: d })}><Trash2 size={14} className="text-danger-text" /></Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        </section>
      ))}

      <ConfirmModal open={a?.kind === "pay"} title="ยืนยันการชำระ" confirmLabel="ยืนยันชำระ"
        body={a && sum && <>ทำเครื่องหมายว่าชำระงวด {monthLabel(targetMonth(a.debt))} ของ <b>{a.debt.name}</b> จำนวน {formatTHB(debtSlots(a.debt, state.payments).find((s) => s.month === targetMonth(a.debt))?.amountSatang ?? 0)} หนี้คงเหลือจะเป็น {formatTHB(sum.balance - (debtSlots(a.debt, state.payments).find((s) => s.month === targetMonth(a.debt))?.amountSatang ?? 0))}</>}
        onConfirm={() => a && store.run((s) => markInstallmentPaid(s, a.debt.id, targetMonth(a.debt), now()), "บันทึกการชำระแล้ว")} onClose={close} />
      <ConfirmModal open={a?.kind === "undo"} title="ยกเลิกการชำระ" confirmLabel="ยกเลิกการชำระ" danger body={a && <>ยกเลิกการชำระงวด {monthLabel(month)} ของ <b>{a.debt.name}</b> ยอดหนี้จะกลับมาเพิ่มขึ้น</>}
        onConfirm={() => a && store.run((s) => undoInstallment(s, a.debt.id, month, now()), "ยกเลิกการชำระแล้ว")} onClose={close} />
      <ConfirmModal open={a?.kind === "delete"} title="ลบรายการหนี้" confirmLabel="ลบ" danger body={a && <>ลบ <b>{a.debt.name}</b> และประวัติการชำระทั้งหมด ไม่สามารถกู้คืนได้</>}
        onConfirm={() => { if (a) { store.deleteDebt(a.debt.id); store.toast("success", "ลบหนี้แล้ว"); } }} onClose={close} />

      <Modal open={a?.kind === "payoff"} title="ปิดหนี้ก่อนกำหนด" onClose={close}>
        {a && sum ? (() => {
          const disc = discount ? parseBahtInput(discount) : 0;
          const invalid = disc === null || disc < 0 || disc >= sum.balance;
          return (
            <div className="grid gap-3 text-sm">
              <p>ปิด <b>{a.debt.name}</b> ยอดคงเหลือ {formatTHB(sum.balance)}</p>
              <Field label="ส่วนลดที่ผู้ให้บริการยืนยันแล้ว (ถ้ามี)" error={invalid ? "ส่วนลดไม่ถูกต้อง" : null}><Input inputMode="decimal" placeholder="0.00" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
              <p className="text-xs text-muted">ยอดที่ระบุรวมดอกเบี้ยแล้ว ระบบไม่สมมติว่าการปิดก่อนกำหนดจะประหยัดดอกเบี้ย ใส่ส่วนลดเฉพาะเมื่อยืนยันกับผู้ให้บริการแล้ว</p>
              <p>ต้องชำระ <b className="num">{formatTHB(invalid ? 0 : sum.balance - (disc ?? 0))}</b></p>
              <div className={MODAL_FOOTER}><Button onClick={close}>ยกเลิก</Button><Button variant="primary" disabled={invalid} onClick={() => { store.run((s) => payOffDebt(s, a.debt.id, month, now(), disc ?? 0), "ปิดหนี้แล้ว"); close(); }}>ยืนยันปิดหนี้</Button></div>
            </div>
          );
        })() : null}
      </Modal>

      <Modal open={a?.kind === "partial"} title="ชำระบางส่วน" onClose={close}>
        {a && sum ? (
          <div className="grid gap-3 text-sm">
            <p>{a.debt.name} คงเหลือ {formatTHB(sum.balance)}</p>
            <Field label="จำนวนเงิน (บาท)"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            <div className={MODAL_FOOTER}><Button onClick={close}>ยกเลิก</Button><Button variant="primary" onClick={() => {
              const v = parseBahtInput(amount);
              if (v === null) { store.toast("error", "จำนวนเงินไม่ถูกต้อง"); return; }
              if (store.run((s) => partialPay(s, a.debt.id, month, v, now()), "บันทึกการชำระบางส่วนแล้ว")) close();
            }}>บันทึก</Button></div>
          </div>
        ) : null}
      </Modal>

      <Modal open={a?.kind === "history"} title={`ประวัติการชำระ ${a?.debt.name ?? ""}`} onClose={close}>
        {history.length === 0 ? <Empty title="ยังไม่มีประวัติการชำระ" /> : (
          <ul className="divide-y divide-border text-sm">
            {history.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 py-2">
                <div><p className={p.voidedAt ? "line-through opacity-60" : ""}>{p.kind === "installment" ? `งวด ${monthLabel(p.month)}` : p.kind === "payoff" ? "ปิดหนี้" : "ชำระบางส่วน"} · {formatTHB(p.amountSatang)}</p>
                  <p className="text-xs text-muted">{formatDateTime(p.paidAt)} · {p.source === "line" ? "LINE" : "เว็บ"}{p.voidedAt ? " · ยกเลิกแล้ว" : ""}</p></div>
                {!p.voidedAt ? <Button size="sm" onClick={() => store.run((s) => undoPayment(s, p.id, now()), "ยกเลิกรายการชำระแล้ว")}>ยกเลิก</Button> : null}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted">รายการที่ใช้งานอยู่ {a ? activePayments(state.payments, a.debt.id).length : 0} รายการ</p>
      </Modal>

      <Modal open={!!draft} title={draft?.id ? "แก้ไขหนี้" : "เพิ่มหนี้"} onClose={() => setDraft(null)}>
        {draft ? (
          <div className="grid gap-3">
            <div className="grid grid-cols-2 gap-2">
              <Field label="รหัส" error={errors.code}><Input value={draft.code} onChange={(e) => changeDraft({ ...draft, code: e.target.value })} /></Field>
              <Field label="ประเภท"><Select value={draft.group} onChange={(e) => changeDraft({ ...draft, group: e.target.value as DebtGroup })}>{GROUPS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</Select></Field>
            </div>
            <Field label="ชื่อรายการ" error={errors.name}><Input value={draft.name} onChange={(e) => changeDraft({ ...draft, name: e.target.value })} /></Field>
            <Field label="ผู้ให้บริการ"><Input value={draft.provider} onChange={(e) => changeDraft({ ...draft, provider: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="ค่างวด/เดือน (บาท)" error={errors.monthly}><Input inputMode="decimal" value={draft.monthly} onChange={(e) => changeDraft({ ...draft, monthly: e.target.value })} /></Field>
              <Field label="งวดที่เหลือ" error={errors.remaining}><Input inputMode="numeric" value={draft.remaining} onChange={(e) => changeDraft({ ...draft, remaining: e.target.value })} /></Field>
              <Field label="งวดทั้งหมด (ถ้ามี)" error={errors.total}><Input inputMode="numeric" value={draft.total} onChange={(e) => changeDraft({ ...draft, total: e.target.value })} /></Field>
              <Field label="งวดแรกที่ยังค้าง" error={errors.firstDueMonth}><MonthInput value={draft.firstDueMonth} onChange={(v) => changeDraft({ ...draft, firstDueMonth: v })} /></Field>
              <Field label="วันครบกำหนด (1-31)" error={errors.dueDay}><Input inputMode="numeric" value={draft.dueDay} onChange={(e) => changeDraft({ ...draft, dueDay: e.target.value })} /></Field>
              <Field label="APR % (ถ้าทราบ)" error={errors.apr}><Input inputMode="decimal" value={draft.apr} onChange={(e) => changeDraft({ ...draft, apr: e.target.value })} /></Field>
            </div>
            <CheckRow checked={draft.allowPartial} onChange={(v) => changeDraft({ ...draft, allowPartial: v })} label="รองรับชำระบางส่วน" />
            <CheckRow checked={draft.shortTerm} onChange={(v) => changeDraft({ ...draft, shortTerm: v })} label="นับเป็นหนี้ระยะสั้น" />
            <div className={cn(MODAL_FOOTER, "pt-1")}><Button onClick={() => setDraft(null)}>ยกเลิก</Button><Button variant="primary" onClick={saveDebt}>บันทึก</Button></div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
