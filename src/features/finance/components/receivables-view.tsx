"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, ConfirmModal, Empty, Field, Input, Modal, ProgressBar, DateInput, MODAL_FOOTER } from "@/components/ui";
import { formatDate } from "../domain/dates";
import { bangkokToday } from "../domain/bangkok-time";
import { formatTHB, parseBahtInput, satangToBahtString } from "../domain/money";
import { isSettled, lumpNumber, normalizePersonName, outstanding, receivedAmount, totalOutstanding, updateReceivable } from "../domain/receivables";
import type { Receivable } from "../domain/types";
import { useStore } from "../store/store";
import { useFinance } from "./hooks";
import { clearErrors, pruneChangedErrors } from "@/components/form-errors";
import { newId } from "@/lib/uuid";

export function ReceivablesView() {
  const { state } = useFinance();
  const store = useStore();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ person: "", description: "", amount: "", lentOn: bangkokToday(), dueDate: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dueInvalid, setDueInvalid] = useState(false);
  const [lentInvalid, setLentInvalid] = useState(false);
  const changeForm = (next: typeof form) => {
    setErrors((e) => pruneChangedErrors(e, form, next));
    setForm(next);
  };
  const [recv, setRecv] = useState<Receivable | null>(null);
  const [recvAmount, setRecvAmount] = useState("");
  const [recvOn, setRecvOn] = useState(bangkokToday());
  const [del, setDel] = useState<Receivable | null>(null);
  const [editing, setEditing] = useState<Receivable | null>(null);
  const [editForm, setEditForm] = useState({ description: "", amount: "", lentOn: "", dueDate: "" });
  const [editErrors, setEditErrors] = useState<Record<string, string>>({});
  const [editDueInvalid, setEditDueInvalid] = useState(false);
  const [editLentInvalid, setEditLentInvalid] = useState(false);
  const changeEditForm = (next: typeof editForm) => {
    setEditErrors((e) => pruneChangedErrors(e, editForm, next));
    setEditForm(next);
  };

  function openEdit(r: Receivable) {
    setEditing(r);
    setEditForm({ description: r.description, amount: satangToBahtString(r.principalSatang), lentOn: r.lentOn, dueDate: r.dueDate ?? "" });
    setEditErrors({});
    setEditDueInvalid(false);
    setEditLentInvalid(false);
  }

  function saveEdit() {
    if (!editing) return;
    const amount = parseBahtInput(editForm.amount);
    const e: Record<string, string> = {};
    if (amount === null || amount <= 0) e.amount = "จำนวนเงินไม่ถูกต้อง";
    if (editLentInvalid || !editForm.lentOn) e.lentOn = "กรอกวันที่ให้ยืมให้ถูกต้อง (ไม่เกินวันนี้)";
    if (editDueInvalid) e.dueDate = "วันที่กำหนดคืนไม่ถูกต้อง";
    // The domain re-checks everything; run it here so each message lands on its own field instead of a toast.
    if (!Object.keys(e).length) {
      const res = updateReceivable(state, editing.id, { description: editForm.description, principalSatang: amount!, lentOn: editForm.lentOn, dueDate: editForm.dueDate || null });
      if (!res.ok) {
        if (res.field === "general") {
          // e.g. the receivable was removed elsewhere: the store call shows the same message as a toast.
          store.updateReceivable(editing.id, { description: editForm.description });
          setEditing(null);
          return;
        }
        const key = { principal: "amount", lentOn: "lentOn", dueDate: "dueDate", description: "description" }[res.field];
        e[key] = res.error;
      }
    }
    setEditErrors(e);
    if (Object.keys(e).length) return;
    if (store.updateReceivable(editing.id, { description: editForm.description, principalSatang: amount!, lentOn: editForm.lentOn, dueDate: editForm.dueDate || null })) setEditing(null);
  }

  const lumpLabel = (r: Receivable | null): string => {
    const n = r ? lumpNumber(state, r) : null;
    return n === null ? "" : ` #${n}`;
  };

  function add() {
    const amount = parseBahtInput(form.amount);
    const e: Record<string, string> = {};
    if (!form.person.trim()) e.person = "ใส่ชื่อ";
    if (amount === null || amount <= 0) e.amount = "จำนวนเงินไม่ถูกต้อง";
    if (lentInvalid || !form.lentOn) e.lentOn = "กรอกวันที่ให้ยืมให้ถูกต้อง (ไม่เกินวันนี้)";
    else if (form.lentOn > bangkokToday()) e.lentOn = "วันที่ให้ยืมต้องไม่เกินวันนี้";
    if (dueInvalid) e.dueDate = "วันที่กำหนดคืนไม่ถูกต้อง";
    setErrors(e);
    if (Object.keys(e).length) return;
    const added = store.addReceivable({ id: newId(), person: normalizePersonName(form.person), description: form.description.trim(), principalSatang: amount!, lentOn: form.lentOn, dueDate: form.dueDate || null, createdAt: new Date().toISOString() });
    if (!added) return;
    store.toast("success", "เพิ่มลูกหนี้แล้ว");
    setAdding(false);
    setErrors({});
    setDueInvalid(false);
    setLentInvalid(false);
    setForm({ person: "", description: "", amount: "", lentOn: bangkokToday(), dueDate: "" });
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">ลูกหนี้ (คนที่ติดเงินเรา)</h1>
          <p className="text-xs text-muted">ค้างรับรวม <span className="num font-medium text-foreground">{formatTHB(totalOutstanding(state))}</span> · ไม่นับใน Cash Flow จนกว่าจะได้รับจริง</p>
        </div>
        <Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} />เพิ่ม</Button>
      </div>
      <p className="text-xs text-muted">จดผ่าน LINE ได้ เช่น “เปา จ่ายหนี้ 150” ระบบจะหักยอดค้างให้ · เพิ่มด้วย “ให้ยืม เปา 500” · ลบด้วย “ลบลูกหนี้ เปา” · คนเดียวมีได้หลายก้อน ระบุเลขก้อนด้วย # เช่น “เปา #2 จ่ายหนี้ 150”</p>

      {state.receivables.length === 0 ? <Empty title="ยังไม่มีลูกหนี้" hint="จดคนที่ยืมเงินเราเพื่อติดตามยอดค้างรับ" action={<Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} />เพิ่มลูกหนี้รายแรก</Button>} /> : (
        <div className="grid gap-3 md:grid-cols-2">
          {state.receivables.map((r) => {
            const left = outstanding(r, state.receivableRepayments);
            const got = receivedAmount(r, state.receivableRepayments);
            const reps = state.receivableRepayments.filter((x) => x.receivableId === r.id);
            const lump = lumpNumber(state, r);
            return (
              <Card key={r.id}>
                <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="font-medium [overflow-wrap:anywhere]">{r.person}{lump !== null ? <span className="num ml-1.5 inline-block shrink-0 whitespace-nowrap rounded border border-border bg-surface-2 px-1.5 py-0.5 text-xs font-semibold text-muted">#{lump}</span> : null}</p>
                    <p className="text-xs text-muted [overflow-wrap:anywhere]">{r.description || "-"} · ยืมเมื่อ {formatDate(r.lentOn)}{r.dueDate ? ` · กำหนด ${formatDate(r.dueDate)}` : ""}</p>
                  </div>
                  <Badge tone={isSettled(r, state.receivableRepayments) ? "ok" : "warn"}>{isSettled(r, state.receivableRepayments) ? "จ่ายครบแล้ว" : "ค้างอยู่"}</Badge>
                </div>
                {lump !== null && left > 0 ? <p className="mt-1 text-xs text-muted [overflow-wrap:anywhere]">ใช้ใน LINE: {r.person} #{lump} จ่ายหนี้ 150</p> : null}
                <p className="num mt-2 text-xl font-semibold">{formatTHB(left)}</p>
                <p className="num text-xs text-muted">ให้ยืม {formatTHB(r.principalSatang)} · ได้คืนแล้ว {formatTHB(got)}</p>
                <div className="mt-2"><ProgressBar value={(got / r.principalSatang) * 100} /></div>
                {reps.length ? (
                  <ul className="mt-3 divide-y divide-border text-xs">
                    {reps.map((p) => (
                      <li key={p.id} className="flex items-center justify-between py-1.5">
                        <span className={p.voidedAt ? "line-through opacity-60" : ""}>{formatDate(p.receivedOn)} · {formatTHB(p.amountSatang)}{p.source === "line" ? " · LINE" : ""}</span>
                        {!p.voidedAt ? <button type="button" className="text-danger-text" onClick={() => store.voidRepayment(p.id)}>ยกเลิก</button> : <span className="text-muted">ยกเลิกแล้ว</span>}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-3 flex gap-2">
                  {left > 0 ? <Button size="sm" variant="primary" onClick={() => { setRecv(r); setRecvAmount(""); setRecvOn(bangkokToday()); }}>บันทึกการรับคืน</Button> : null}
                  <Button size="sm" variant="ghost" aria-label="แก้ไขลูกหนี้" onClick={() => openEdit(r)}><Pencil size={14} /></Button>
                  <Button size="sm" variant={left === 0 ? "secondary" : "ghost"} onClick={() => setDel(r)}><Trash2 size={14} />{left === 0 ? "เอาออก" : "ลบ"}</Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal open={adding} title="เพิ่มลูกหนี้" onClose={() => setAdding(false)}>
        <div className="grid gap-3">
          <Field label="ชื่อ" error={errors.person}><Input value={form.person} onChange={(e) => changeForm({ ...form, person: e.target.value })} /></Field>
          <Field label="รายละเอียด"><Input value={form.description} onChange={(e) => changeForm({ ...form, description: e.target.value })} /></Field>
          <Field label="ยอดที่ให้ยืม (บาท)" error={errors.amount}><Input inputMode="decimal" value={form.amount} onChange={(e) => changeForm({ ...form, amount: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="วันที่ให้ยืม" error={errors.lentOn}><DateInput aria-label="วันที่ให้ยืม" value={form.lentOn} max={bangkokToday()} onChange={(v) => changeForm({ ...form, lentOn: v })} onInvalidChange={(invalid) => { if (!invalid) setErrors((e) => clearErrors(e, "lentOn")); setLentInvalid(invalid); }} /></Field>
            <Field label="กำหนดคืน (ถ้ามี)" error={errors.dueDate}><DateInput aria-label="กำหนดคืน" value={form.dueDate} onChange={(v) => changeForm({ ...form, dueDate: v })} onInvalidChange={(invalid) => { if (!invalid) setErrors((e) => clearErrors(e, "dueDate")); setDueInvalid(invalid); }} /></Field>
          </div>
          <div className={MODAL_FOOTER}><Button onClick={() => setAdding(false)}>ยกเลิก</Button><Button variant="primary" onClick={add}>บันทึก</Button></div>
        </div>
      </Modal>

      <Modal open={!!editing} title={`แก้ไขลูกหนี้ ${editing?.person ?? ""}${lumpLabel(editing)}`} onClose={() => setEditing(null)}>
        {editing ? (
          <div className="grid gap-3">
            <p className="text-xs text-muted [overflow-wrap:anywhere]">ชื่อ: {editing.person} · ถ้าต้องการเปลี่ยนชื่อ ให้ลบแล้วเพิ่มใหม่</p>
            <Field label="รายละเอียด" error={editErrors.description}><Input value={editForm.description} onChange={(e) => changeEditForm({ ...editForm, description: e.target.value })} /></Field>
            <Field label="ยอดที่ให้ยืม (บาท)" error={editErrors.amount}><Input inputMode="decimal" value={editForm.amount} onChange={(e) => changeEditForm({ ...editForm, amount: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="วันที่ให้ยืม" error={editErrors.lentOn}><DateInput aria-label="วันที่ให้ยืม" value={editForm.lentOn} max={bangkokToday()} onChange={(v) => changeEditForm({ ...editForm, lentOn: v })} onInvalidChange={(invalid) => { if (!invalid) setEditErrors((e) => clearErrors(e, "lentOn")); setEditLentInvalid(invalid); }} /></Field>
              <Field label="กำหนดคืน (ถ้ามี)" error={editErrors.dueDate}><DateInput aria-label="กำหนดคืน" value={editForm.dueDate} onChange={(v) => changeEditForm({ ...editForm, dueDate: v })} onInvalidChange={(invalid) => { if (!invalid) setEditErrors((e) => clearErrors(e, "dueDate")); setEditDueInvalid(invalid); }} /></Field>
            </div>
            <div className={MODAL_FOOTER}><Button onClick={() => setEditing(null)}>ยกเลิก</Button><Button variant="primary" onClick={saveEdit}>บันทึก</Button></div>
          </div>
        ) : null}
      </Modal>

      <Modal open={!!recv} title={`รับคืนจาก ${recv?.person ?? ""}${lumpLabel(recv)}`} onClose={() => setRecv(null)}>
        {recv ? (
          <div className="grid gap-3">
            <p className="text-sm">ค้างอยู่ {formatTHB(outstanding(recv, state.receivableRepayments))}</p>
            <Field label="จำนวนที่ได้รับ (บาท)"><Input inputMode="decimal" value={recvAmount} onChange={(e) => setRecvAmount(e.target.value)} /></Field>
            <Field label="วันที่ได้รับ"><DateInput aria-label="วันที่ได้รับ" max={bangkokToday()} value={recvOn} onChange={setRecvOn} /></Field>
            <div className={MODAL_FOOTER}><Button onClick={() => setRecv(null)}>ยกเลิก</Button><Button variant="primary" onClick={() => {
              const v = parseBahtInput(recvAmount);
              if (v === null) { store.toast("error", "จำนวนเงินไม่ถูกต้อง"); return; }
              if (!recvOn || recvOn > bangkokToday()) { store.toast("error", "วันที่ไม่ถูกต้อง เลือกวันนี้หรือก่อนหน้า"); return; }
              if (store.receive(recv.id, v, recvOn)) setRecv(null);
            }}>บันทึก</Button></div>
          </div>
        ) : null}
      </Modal>

      <ConfirmModal open={!!del} danger title={del && isSettled(del, state.receivableRepayments) ? "เอารายการออก" : "ลบทั้งที่ยังค้างอยู่"} confirmLabel="ลบ"
        body={del && (isSettled(del, state.receivableRepayments) ? <>{del.person}{lumpLabel(del)} จ่ายครบแล้ว ลบรายการและประวัติการรับคืนออก ไม่สามารถกู้คืนได้</> : <>{del.person}{lumpLabel(del)} ยังค้าง {formatTHB(outstanding(del, state.receivableRepayments))} การลบจะทำให้ยอดนี้หายไป ไม่สามารถกู้คืนได้</>)}
        onConfirm={() => del && store.removeReceivable(del.id, !isSettled(del, state.receivableRepayments))} onClose={() => setDel(null)} />
    </div>
  );
}
