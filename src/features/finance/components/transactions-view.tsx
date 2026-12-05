"use client";

import { Pencil, Plus, Repeat, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { z } from "zod";
import { Badge, Button, Card, CardTitle, ConfirmModal, Empty, DateInput, Field, Input, Modal, ProgressBar, Select, TimeInput, MODAL_FOOTER } from "@/components/ui";
import { cn } from "@/lib/utils";
import { describeSelection, retainVisible, selectAllState, selectRange, seriesIdOf, seriesIdsOf, toggleAll } from "@/components/selection";
import { allCategories, categoryName, PAYMENT_METHODS } from "../domain/categories";
import { transactionsInMonth } from "../domain/cashflow";
import { transactionErrorField } from "../domain/commands";
import { formatDateTime, monthLabel } from "../domain/dates";
import { MAX_SATANG } from "../domain/limits";
import { bangkokNowISO } from "../domain/bangkok-time";
import { formatTHB, parseBahtInput, satangToBahtString } from "../domain/money";
import type { Recurrence, Transaction, TxType } from "../domain/types";
import { useStore } from "../store/store";
import { useFinance } from "./hooks";
import { clearErrors, pruneChangedErrors } from "@/components/form-errors";
import { newId } from "@/lib/uuid";

const schema = z.object({
  amount: z.string().refine((v) => { const s = parseBahtInput(v); return s !== null && s > 0; }, `กรอกจำนวนเงินมากกว่า 0 ไม่เกิน ${formatTHB(MAX_SATANG, { symbol: false })} (ทศนิยมไม่เกิน 2 ตำแหน่ง)`),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "กรอกวันที่เป็น dd/MM/yyyy"),
  time: z.string().regex(/^\d{2}:\d{2}$/, "กรอกเวลาเป็น HH:mm (24 ชั่วโมง)"),
  categoryId: z.string().min(1, "เลือกหมวดหมู่"),
});

interface Draft {
  id?: string; type: TxType; amount: string; date: string; time: string; untilInvalid: boolean; categoryId: string;
  paymentMethod: string; note: string; tags: string; recurrence: Recurrence; recurrenceUntil: string;
}
const splitNow = (iso: string) => ({ date: iso.slice(0, 10), time: iso.slice(11, 16) });
const blank = (): Draft => ({ type: "expense", amount: "", ...splitNow(bangkokNowISO()), untilInvalid: false, categoryId: "food", paymentMethod: PAYMENT_METHODS[0], note: "", tags: "", recurrence: "none", recurrenceUntil: "" });

export function TransactionsView() {
  const { state, month, summary } = useFinance();
  const upsert = useStore((s) => s.upsertTransaction);
  const remove = useStore((s) => s.deleteTransaction);
  const removeMany = useStore((s) => s.deleteTransactions);
  const toast = useStore((s) => s.toast);
  const [q, setQ] = useState("");
  const [typeF, setTypeF] = useState("all");
  const [catF, setCatF] = useState("all");
  const [scope, setScope] = useState<"month" | "all">("month");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [del, setDel] = useState<Transaction | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [refocusList, setRefocusList] = useState(false);
  const changeDraft = (next: Draft) => {
    if (draft) setErrors((e) => pruneChangedErrors(e, draft, next));
    setDraft(next);
  };

  const cats = allCategories(state).filter((c) => !draft || c.type === "both" || c.type === draft.type);
  const list = useMemo(() => {
    const base = scope === "month" ? transactionsInMonth(state.transactions, month) : [...state.transactions].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
    const needle = q.trim().toLowerCase();
    return base.filter((t) =>
      (typeF === "all" || t.type === typeF) && (catF === "all" || t.categoryId === catF) &&
      (!needle || [t.note, t.paymentMethod, categoryName(state, t.categoryId), ...t.tags].join(" ").toLowerCase().includes(needle)));
  }, [state, month, q, typeF, catF, scope]);

  const visibleIds = list.map((t) => t.id);
  const visibleSelected = retainVisible(selected, visibleIds);
  if (visibleSelected !== selected) setSelected(visibleSelected);
  if (bulkConfirm && visibleSelected.size === 0) setBulkConfirm(false);
  const allState = selectAllState(visibleSelected, visibleIds);
  const chosen = list.filter((t) => visibleSelected.has(t.id));
  const chosenSummary = describeSelection(chosen);
  const chosenSeries = seriesIdsOf(chosen.map((t) => t.id));
  const clearSelection = () => { setSelected(new Set()); setAnchor(null); setBulkConfirm(false); };
  const pick = (id: string, checked: boolean, shift: boolean) => {
    setSelected((prev) => selectRange(prev, visibleIds, shift ? anchor : null, id, checked));
    setAnchor(id);
  };
  const deleteChosen = () => {
    const removed = removeMany(chosenSeries);
    if (removed > 0) toast("success", `ลบ ${removed} รายการแล้ว`);
    clearSelection();
    setRefocusList(true);
  };

  function save() {
    if (!draft) return;
    const parsed = schema.safeParse(draft);
    const untilBad = draft.untilInvalid && draft.recurrence !== "none";
    if (!parsed.success || untilBad) {
      const e = parsed.success ? {} : Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message]));
      if (untilBad) (e as Record<string, string>).recurrenceUntil = "วันที่ไม่ถูกต้อง";
      setErrors(e);
      return;
    }
    const tx: Transaction = {
      id: draft.id ?? newId(), type: draft.type, amountSatang: parseBahtInput(draft.amount)!,
      occurredAt: `${draft.date}T${draft.time}`, categoryId: draft.categoryId, paymentMethod: draft.paymentMethod, note: draft.note.trim(),
      tags: draft.tags.split(",").map((t) => t.trim()).filter(Boolean), recurrence: draft.recurrence,
      recurrenceUntil: draft.recurrence === "none" || !draft.recurrenceUntil ? null : draft.recurrenceUntil, source: "web",
    };
    const err = upsert(tx);
    if (err) { setErrors({ [transactionErrorField(err)]: err }); return; }
    toast("success", draft.id ? "แก้ไขรายการแล้ว" : "เพิ่มรายการแล้ว");
    setDraft(null); setErrors({});
  }

  const edit = (t: Transaction) => {
    const base = state.transactions.find((x) => x.id === t.id.split("@")[0]) ?? t;
    setDraft({ id: base.id, type: base.type, amount: satangToBahtString(base.amountSatang), date: base.occurredAt.slice(0, 10), time: base.occurredAt.slice(11, 16), untilInvalid: false, categoryId: base.categoryId, paymentMethod: base.paymentMethod, note: base.note, tags: base.tags.join(", "), recurrence: base.recurrence, recurrenceUntil: base.recurrenceUntil ?? "" });
    setErrors({});
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">รายรับ-รายจ่าย</h1>
        <Button variant="primary" onClick={() => { setDraft(blank()); setErrors({}); }}><Plus size={16} />เพิ่มรายการ</Button>
      </div>

      <Card>
        <CardTitle>งบประมาณ vs รายจ่ายจริง · {monthLabel(month)}</CardTitle>
        <div className="space-y-3">
          {summary.budgetLines.filter((l) => l.budgetSatang > 0 || l.actualSatang > 0).map((l) => (
            <div key={l.item.id}>
              <div className="mb-1 flex justify-between text-xs">
                <span className="min-w-0 [overflow-wrap:anywhere]">{l.item.name}</span>
                <span className="num shrink-0 text-muted">จริง {formatTHB(l.actualSatang)} / งบ {formatTHB(l.budgetSatang)}</span>
              </div>
              <ProgressBar value={l.budgetSatang ? (l.actualSatang / l.budgetSatang) * 100 : 100} tone={l.overSatang > 0 ? "danger" : "ok"} />
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">งบประมาณคือแผน ไม่ใช่ยอดที่ใช้จริง รายจ่ายจริงนับเฉพาะรายการที่บันทึกไว้ การชำระหนี้บันทึกที่หน้า Debts เท่านั้น เพื่อไม่ให้นับซ้ำ</p>
      </Card>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Input aria-label="ค้นหารายการ" placeholder="ค้นหา หมายเหตุ / แท็ก" value={q} onChange={(e) => setQ(e.target.value)} className="col-span-2 md:col-span-1" />
        <Select aria-label="กรองตามประเภท" value={typeF} onChange={(e) => setTypeF(e.target.value)}><option value="all">ทุกประเภท</option><option value="income">รายรับ</option><option value="expense">รายจ่าย</option></Select>
        <Select aria-label="กรองตามหมวด" value={catF} onChange={(e) => setCatF(e.target.value)}><option value="all">ทุกหมวด</option>{allCategories(state).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <Select aria-label="ช่วงเวลา" value={scope} onChange={(e) => setScope(e.target.value as "month" | "all")}><option value="month">เฉพาะเดือนที่เลือก</option><option value="all">ย้อนหลังทั้งหมด</option></Select>
      </div>

      <fieldset ref={(el) => {
        if (!el || !refocusList) return;
        el.querySelector<HTMLElement>('input[type="checkbox"], button')?.focus();
        setRefocusList(false);
      }} aria-label="รายการรายรับ-รายจ่าย" className={cn("min-w-0 space-y-2", visibleSelected.size > 0 && "pb-24")} onKeyDown={(e) => { if (e.key === "Escape" && visibleSelected.size > 0) { e.stopPropagation(); clearSelection(); } }}>
      {list.length === 0 ? <Empty title="ไม่มีรายการ" hint="เริ่มบันทึกรายรับและรายจ่ายของคุณ" action={<Button variant="primary" onClick={() => { setDraft(blank()); setErrors({}); }}><Plus size={16} />เพิ่มรายการแรก</Button>} /> : (
        <div className="divide-y divide-border rounded-xl border border-border bg-surface">
          <div className="flex items-center gap-2 px-3 py-1">
            <label className="-ml-2 flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-surface-2">
              <input
                type="checkbox"
                aria-label={`เลือกทั้งหมด ${list.length} รายการที่แสดง`}
                checked={allState === "all"}
                ref={(el) => { if (el) el.indeterminate = allState === "some"; }}
                onChange={() => { setSelected((prev) => toggleAll(prev, visibleIds)); setAnchor(null); }}
                className="size-5 cursor-pointer accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
            </label>
            <span className="min-w-0 truncate text-xs text-muted">เลือกทั้งหมด ({list.length} รายการที่แสดง)</span>
          </div>
          <ul className="divide-y divide-border">
          {list.map((t) => (
            <li key={t.id} className="flex items-center gap-3 p-3">
              <label className="-my-2 -ml-2 -mr-1 flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-surface-2">
                <input
                  type="checkbox"
                  aria-label={`เลือกรายการ ${categoryName(state, t.categoryId)}${t.note ? ` ${t.note}` : ""} ${formatDateTime(t.occurredAt)} ${formatTHB(t.amountSatang)}`}
                  checked={visibleSelected.has(t.id)}
                  onChange={(e) => pick(t.id, e.target.checked, "shiftKey" in e.nativeEvent && Boolean(e.nativeEvent.shiftKey))}
                  className="size-5 cursor-pointer accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                />
              </label>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{categoryName(state, t.categoryId)} {t.recurrence !== "none" ? <Repeat size={12} className="inline text-muted" /> : null}</p>
                <p className="truncate text-xs text-muted">{formatDateTime(t.occurredAt)} · {t.paymentMethod}{t.note ? ` · ${t.note}` : ""}</p>
                {t.tags.length ? <div className="mt-1 flex flex-wrap gap-1">{t.tags.map((g) => <Badge key={g} className="min-w-0 max-w-full shrink whitespace-normal [overflow-wrap:anywhere]">{g}</Badge>)}</div> : null}
              </div>
              <span className={`num shrink-0 whitespace-nowrap text-sm font-semibold ${t.type === "income" ? "text-accent-text" : ""}`}>{formatTHB(t.type === "income" ? t.amountSatang : -t.amountSatang, { sign: true })}</span>
              <button type="button" aria-label="แก้ไข" className="rounded-lg p-2 hover:bg-surface-2" onClick={() => edit(t)}><Pencil size={15} /></button>
              <button type="button" aria-label="ลบ" className="rounded-lg p-2 text-danger-text hover:bg-surface-2" onClick={() => setDel(t)}><Trash2 size={15} /></button>
            </li>
          ))}
          </ul>
        </div>
      )}
      <p role="status" aria-live="polite" data-testid="bulk-live" className="sr-only">{chosenSummary.text}</p>
      {visibleSelected.size > 0 ? (
        <div data-bulk-bar className="fixed inset-x-0 bottom-16 z-40 flex justify-center px-4 md:bottom-6 md:left-[232px]">
          <section aria-label="จัดการรายการที่เลือก" className="flex w-full max-w-xl flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3 py-2 shadow-lg">
            <div className="min-w-0">
              <p data-testid="bulk-count" className="text-sm font-medium">{chosenSummary.text}</p>
              <p className="num text-xs text-muted">{chosenSummary.recurringSeries > 0 ? "สุทธิเฉพาะรายการที่แสดง" : "สุทธิ"} {formatTHB(chosenSummary.netSatang, { sign: true })}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button onClick={clearSelection}><X size={16} />ยกเลิกการเลือก</Button>
              <Button variant="danger" onClick={() => setBulkConfirm(true)}><Trash2 size={16} />ลบที่เลือก</Button>
            </div>
          </section>
        </div>
      ) : null}
      </fieldset>

      <Modal open={!!draft} title={draft?.id ? "แก้ไขรายการ" : "เพิ่มรายการ"} onClose={() => setDraft(null)}>
        {draft ? (
          <div className="grid gap-3">
            <div className="grid grid-cols-2 gap-2">
              {(["expense", "income"] as const).map((t) => (
                <Button key={t} variant={draft.type === t ? "primary" : "secondary"} onClick={() => changeDraft({ ...draft, type: t, categoryId: t === "income" ? "salary" : "food" })}>{t === "income" ? "รายรับ" : "รายจ่าย"}</Button>
              ))}
            </div>
            <Field label="จำนวนเงิน (บาท)" error={errors.amount}><Input inputMode="decimal" placeholder="0.00" value={draft.amount} onChange={(e) => changeDraft({ ...draft, amount: e.target.value })} /></Field>
            <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-2">
              <Field label="วันที่ (dd/MM/yyyy)" error={errors.date}><DateInput aria-label="วันที่ (dd/MM/yyyy)" value={draft.date} onChange={(v) => changeDraft({ ...draft, date: v })} /></Field>
              <Field label="เวลา (HH:mm)" error={errors.time}><TimeInput value={draft.time} onChange={(v) => changeDraft({ ...draft, time: v })} /></Field>
            </div>
            <Field label="หมวดหมู่" error={errors.categoryId}><Select value={draft.categoryId} onChange={(e) => changeDraft({ ...draft, categoryId: e.target.value })}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="ช่องทางชำระเงิน"><Select value={draft.paymentMethod} onChange={(e) => changeDraft({ ...draft, paymentMethod: e.target.value })}>{PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}</Select></Field>
            <Field label="หมายเหตุ"><Input value={draft.note} onChange={(e) => changeDraft({ ...draft, note: e.target.value })} /></Field>
            <Field label="แท็ก (คั่นด้วยจุลภาค)"><Input value={draft.tags} onChange={(e) => changeDraft({ ...draft, tags: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="ทำซ้ำ"><Select value={draft.recurrence} onChange={(e) => changeDraft({ ...draft, recurrence: e.target.value as Recurrence })}><option value="none">ไม่ทำซ้ำ</option><option value="weekly">ทุกสัปดาห์</option><option value="monthly">ทุกเดือน</option></Select></Field>
              {draft.recurrence !== "none" ? <Field label="ถึงวันที่ (ไม่บังคับ)" error={errors.recurrenceUntil}><DateInput aria-label="ถึงวันที่" value={draft.recurrenceUntil} onChange={(v) => changeDraft({ ...draft, recurrenceUntil: v })} onInvalidChange={(untilInvalid) => { if (!untilInvalid) setErrors((e) => clearErrors(e, "recurrenceUntil")); setDraft((d) => d && { ...d, untilInvalid }); }} /></Field> : null}
            </div>
            <div className={cn(MODAL_FOOTER, "pt-2")}><Button onClick={() => setDraft(null)}>ยกเลิก</Button><Button variant="primary" onClick={save}>บันทึก</Button></div>
          </div>
        ) : null}
      </Modal>
      <ConfirmModal open={bulkConfirm} danger title={`ลบ ${chosenSeries.length} รายการ`}
        body={<>ลบรายการที่เลือก {chosenSeries.length} รายการ ไม่สามารถกู้คืนได้{chosenSummary.recurringSeries > 0 ? ` รายการที่ทำซ้ำจะถูกลบทุกครั้งที่เกิดขึ้นในทุกเดือน ไม่ใช่เฉพาะครั้งที่เลือก (${chosenSummary.recurringSeries} ชุดที่ทำซ้ำ)` : ""}</>}
        confirmLabel={`ลบ ${chosenSeries.length} รายการ`} onConfirm={deleteChosen} onClose={() => setBulkConfirm(false)} />
      <ConfirmModal open={!!del} danger title="ลบรายการ" body={del && <>ลบรายการ {categoryName(state, del.categoryId)} {formatTHB(del.amountSatang)}? {del.recurrence !== "none" ? "รายการที่ทำซ้ำจะถูกลบทุกครั้งที่เกิดขึ้น" : ""}</>} confirmLabel="ลบ" onConfirm={() => { if (del) { remove(seriesIdOf(del.id)); toast("success", "ลบรายการแล้ว"); } }} onClose={() => setDel(null)} />
    </div>
  );
}
