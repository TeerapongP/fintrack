"use client";

import { Download, Plus, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { clearErrors, pruneChangedErrors } from "@/components/form-errors";
import { Badge, Button, Card, CardTitle, CheckRow, ConfirmModal, Empty, Field, Input, Modal, MonthInput, Select, MODAL_FOOTER } from "@/components/ui";
import { allCategories, DEBT_CATEGORY_ID } from "../domain/categories";
import { shouldWarnUnpersisted, useSyncBackend } from "../data/sync";
import { bangkokToday } from "../domain/bangkok-time";
import { formatTHB, parseBahtInput, satangToBahtString, type Satang } from "../domain/money";
import { exportJson, parseImport, transactionsToCsv } from "../domain/serialization";
import type { AppState, BudgetItem, BudgetKind, Category, Settings } from "../domain/types";
import { linkCodeRequestError } from "@/features/line/link-code-errors";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { useStore } from "../store/store";
import { downloadFile } from "@/lib/download";
import { newId } from "@/lib/uuid";

function parseDay(input: string): number | null | undefined {
  const t = input.trim();
  if (t === "") return null;
  if (!/^\d{1,2}$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 1 && n <= 31 ? n : undefined;
}

const MONEY_FIELDS: { key: keyof Settings & string; label: string }[] = [
  { key: "netSalarySatang", label: "เงินเดือนสุทธิ (บาท)" },
  { key: "grossSalarySatang", label: "เงินเดือนก่อนหัก (บาท)" },
  { key: "openingSavingsSatang", label: "เงินออมตั้งต้น (บาท)" },
  { key: "minReserveSatang", label: "เงินสำรองขั้นต่ำ (บาท)" },
  { key: "extraIncomeMonthlySatang", label: "รายได้เสริมต่อเดือน (บาท)" },
  { key: "carFullPaymentSatang", label: "ยอดปิดรถเต็มจำนวน (บาท)" },
];

function SettingsForm({ settings }: { settings: Settings }) {
  const store = useStore();
  const [money, setMoney] = useState<Record<string, string>>(() =>
    Object.fromEntries(MONEY_FIELDS.map((f) => [f.key, satangToBahtString(settings[f.key as keyof Settings] as Satang)])),
  );
  const [salaryDay, setSalaryDay] = useState(settings.salaryDay?.toString() ?? "");
  const [savingsPlanDay, setSavingsPlanDay] = useState(settings.savingsPlanDay?.toString() ?? "");
  const [planStartMonth, setPlanStartMonth] = useState(settings.planStartMonth);
  const [errors, setErrors] = useState<Record<string, string>>({});

  function save() {
    const e: Record<string, string> = {};
    const patch: Partial<Settings> = {};
    for (const f of MONEY_FIELDS) {
      const v = parseBahtInput(money[f.key]);
      if (v === null || v < 0) e[f.key] = "จำนวนเงินไม่ถูกต้อง";
      else (patch as Record<string, unknown>)[f.key] = v;
    }
    const sd = parseDay(salaryDay);
    const sp = parseDay(savingsPlanDay);
    if (sd === undefined) e.salaryDay = "วันที่ต้องเป็น 1-31";
    else patch.salaryDay = sd;
    if (sp === undefined) e.savingsPlanDay = "วันที่ต้องเป็น 1-31";
    else patch.savingsPlanDay = sp;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(planStartMonth)) e.planStartMonth = "กรอกเดือนเป็น MM/yyyy";
    else patch.planStartMonth = planStartMonth;
    setErrors(e);
    if (Object.keys(e).length) {
      store.toast("error", "กรุณาตรวจสอบข้อมูลที่กรอก");
      return;
    }
    store.updateSettings(patch);
    store.toast("success", "บันทึกการตั้งค่าแล้ว");
  }

  return (
    <Card>
      <CardTitle>การตั้งค่าหลัก</CardTitle>
      <div className="grid gap-3 sm:grid-cols-2">
        {MONEY_FIELDS.map((f) => (
          <Field key={f.key} label={f.label} error={errors[f.key]}>
            <Input inputMode="decimal" value={money[f.key]} onChange={(ev) => { setMoney({ ...money, [f.key]: ev.target.value }); setErrors((e) => clearErrors(e, f.key)); }} />
          </Field>
        ))}
        <Field label="PVD ต่อเดือน (ข้อมูลเท่านั้น)">
          <Input readOnly disabled value={formatTHB(settings.pvdMonthlySatang)} />
          <span className="text-muted">หักจากเงินเหลือแล้ว ไม่หักซ้ำ</span>
        </Field>
        <Field label="วันเงินเดือนออก (1-31)" error={errors.salaryDay}>
          <Input inputMode="numeric" value={salaryDay} onChange={(ev) => { setSalaryDay(ev.target.value); setErrors((e) => clearErrors(e, "salaryDay")); }} />
        </Field>
        <Field label="วันโอนเงินออม (1-31)" error={errors.savingsPlanDay}>
          <Input inputMode="numeric" value={savingsPlanDay} onChange={(ev) => { setSavingsPlanDay(ev.target.value); setErrors((e) => clearErrors(e, "savingsPlanDay")); }} />
        </Field>
        <Field label="เดือนเริ่มแผน (MM/yyyy)" error={errors.planStartMonth}>
          <MonthInput value={planStartMonth} onChange={(v) => { setPlanStartMonth(v); setErrors((e) => clearErrors(e, "planStartMonth")); }} />
        </Field>
      </div>
      <div className="mt-4 flex justify-end"><Button variant="primary" onClick={save}>บันทึกการตั้งค่า</Button></div>
    </Card>
  );
}

interface NewBudgetDraft { name: string; kind: BudgetKind; amount: string; dueDay: string; categoryIds: string[] }
const blankBudget = (): NewBudgetDraft => ({ name: "", kind: "fixed", amount: "", dueDay: "", categoryIds: [] });

function AddBudgetModal({ open, state, onClose }: { open: boolean; state: AppState; onClose: () => void }) {
  const store = useStore();
  const [draft, setDraft] = useState<NewBudgetDraft>(blankBudget);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const categories = allCategories(state).filter((c) => c.type !== "income" && c.id !== DEBT_CATEGORY_ID);
  const changeDraft = (next: NewBudgetDraft) => {
    setErrors((e) => pruneChangedErrors(e, draft, next));
    setDraft(next);
  };

  function close() {
    setDraft(blankBudget());
    setErrors({});
    onClose();
  }

  function save() {
    const e: Record<string, string> = {};
    const name = draft.name.trim();
    const amount = parseBahtInput(draft.amount);
    const dueDay = parseDay(draft.dueDay);
    if (!name) e.name = "ใส่ชื่อรายการ";
    else if (state.budgetItems.some((b) => b.name.trim() === name)) e.name = "มีรายการชื่อนี้แล้ว";
    if (amount === null || amount < 0) e.amount = "จำนวนเงินไม่ถูกต้อง";
    if (dueDay === undefined) e.dueDay = "วันที่ต้องเป็น 1-31";
    if (draft.kind === "living" && draft.categoryIds.length === 0) e.categoryIds = "เลือกอย่างน้อย 1 หมวดหมู่";
    setErrors(e);
    if (Object.keys(e).length) return;
    store.upsertBudgetItem({ id: newId(), name, kind: draft.kind, amountSatang: amount!, dueDay: dueDay ?? null, categoryIds: draft.categoryIds });
    store.toast("success", "เพิ่มรายการงบประมาณแล้ว");
    close();
  }

  const toggleCategory = (id: string, on: boolean) =>
    changeDraft({ ...draft, categoryIds: on ? [...draft.categoryIds, id] : draft.categoryIds.filter((x) => x !== id) });

  return (
    <Modal open={open} title="เพิ่มรายการงบประมาณ" onClose={close}>
      <div className="grid gap-3">
        <Field label="ชื่อรายการ" error={errors.name}><Input value={draft.name} onChange={(ev) => changeDraft({ ...draft, name: ev.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="ประเภท">
            <Select value={draft.kind} onChange={(ev) => changeDraft({ ...draft, kind: ev.target.value as BudgetKind })}>
              <option value="fixed">คงที่</option>
              <option value="living">ใช้จ่าย</option>
            </Select>
          </Field>
          <Field label="จำนวนเงินต่อเดือน (บาท)" error={errors.amount}><Input inputMode="decimal" value={draft.amount} onChange={(ev) => changeDraft({ ...draft, amount: ev.target.value })} /></Field>
        </div>
        <Field label="วันครบกำหนด (1-31, ไม่บังคับ)" error={errors.dueDay}><Input inputMode="numeric" value={draft.dueDay} onChange={(ev) => changeDraft({ ...draft, dueDay: ev.target.value })} /></Field>
        <div className="space-y-1.5">
          <p className="text-xs text-muted">หมวดหมู่ที่นับเป็นรายจ่ายจริงของรายการนี้</p>
          <ul className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
            {categories.map((c) => (
              <li key={c.id}><CheckRow checked={draft.categoryIds.includes(c.id)} onChange={(on) => toggleCategory(c.id, on)} label={c.name} /></li>
            ))}
          </ul>
          {errors.categoryIds ? <p className="text-xs text-danger-text">{errors.categoryIds}</p> : null}
        </div>
        <div className={MODAL_FOOTER}><Button onClick={close}>ยกเลิก</Button><Button variant="primary" onClick={save}>เพิ่ม</Button></div>
      </div>
    </Modal>
  );
}

function BudgetEditor({ state }: { state: AppState }) {
  const store = useStore();
  const items = state.budgetItems;
  const [drafts, setDrafts] = useState<Record<string, { amount: string; dueDay: string }>>(() =>
    Object.fromEntries(items.map((b) => [b.id, { amount: satangToBahtString(b.amountSatang), dueDay: b.dueDay?.toString() ?? "" }])),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<BudgetItem | null>(null);

  const draftOf = (b: BudgetItem) =>
    drafts[b.id] ?? { amount: satangToBahtString(b.amountSatang), dueDay: b.dueDay?.toString() ?? "" };

  function save() {
    const e: Record<string, string> = {};
    const next: BudgetItem[] = [];
    for (const b of items) {
      const d = draftOf(b);
      const amount = parseBahtInput(d.amount);
      const dueDay = parseDay(d.dueDay);
      if (amount === null || amount < 0) e[b.id] = "จำนวนเงินไม่ถูกต้อง";
      else if (dueDay === undefined) e[b.id] = "วันที่ต้องเป็น 1-31";
      else if (amount !== b.amountSatang || dueDay !== b.dueDay) next.push({ ...b, amountSatang: amount, dueDay });
    }
    setErrors(e);
    if (Object.keys(e).length) {
      store.toast("error", "กรุณาตรวจสอบงบประมาณที่กรอก");
      return;
    }
    next.forEach((b) => {
      store.upsertBudgetItem(b);
    });
    store.toast("success", next.length ? "บันทึกงบประมาณแล้ว" : "ไม่มีการเปลี่ยนแปลง");
  }

  return (
    <Card>
      <CardTitle right={<Button size="sm" onClick={() => setAdding(true)}><Plus size={14} />เพิ่มรายการ</Button>}>งบประมาณรายเดือน</CardTitle>
      {items.length === 0 ? (
        <Empty title="ยังไม่มีรายการงบประมาณ" hint="เพิ่มค่าใช้จ่ายประจำ เช่น ค่าเช่า ค่าอาหาร เพื่อให้แผนรายเดือนคำนวณได้" action={<Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} />เพิ่มรายการแรก</Button>} />
      ) : (
        <>
          <div className="grid gap-3">
            {items.map((b) => (
              <div key={b.id} className="grid grid-cols-2 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_5rem_auto]">
                <div className="col-span-2 min-w-0 break-words pt-2.5 text-sm sm:col-span-1">{b.name}<span className="ml-1 text-xs text-muted">{b.kind === "fixed" ? "(คงที่)" : "(ใช้จ่าย)"}</span></div>
                <Field label="บาท" error={errors[b.id]}>
                  <Input inputMode="decimal" value={draftOf(b).amount} onChange={(ev) => { setDrafts({ ...drafts, [b.id]: { ...draftOf(b), amount: ev.target.value } }); setErrors((e) => clearErrors(e, b.id)); }} />
                </Field>
                <Field label="วันครบกำหนด">
                  <Input inputMode="numeric" value={draftOf(b).dueDay} onChange={(ev) => { setDrafts({ ...drafts, [b.id]: { ...draftOf(b), dueDay: ev.target.value } }); setErrors((e) => clearErrors(e, b.id)); }} />
                </Field>
                <Button size="sm" variant="ghost" className="col-span-2 justify-self-end sm:col-span-1 sm:mt-5" aria-label={`ลบ ${b.name}`} onClick={() => setRemoving(b)}><Trash2 size={14} className="text-danger-text" /></Button>
              </div>
            ))}
          </div>
          <div className="mt-4 flex justify-end"><Button variant="primary" onClick={save}>บันทึกงบประมาณ</Button></div>
        </>
      )}
      <AddBudgetModal open={adding} state={state} onClose={() => setAdding(false)} />
      <ConfirmModal
        open={!!removing}
        danger
        title="ลบรายการงบประมาณ"
        confirmLabel="ลบ"
        body={removing && <>ลบ <b>{removing.name}</b> ออกจากงบประมาณรายเดือน รายการที่บันทึกไว้จะไม่ถูกลบ</>}
        onConfirm={() => {
          if (!removing) return;
          const id = removing.id;
          store.run((s) => ({ ok: true, state: { ...s, budgetItems: s.budgetItems.filter((b) => b.id !== id) } }), "ลบรายการงบประมาณแล้ว");
        }}
        onClose={() => setRemoving(null)}
      />
    </Card>
  );
}

function CategoryEditor({ categories }: { categories: Category[] }) {
  const store = useStore();
  const [name, setName] = useState("");
  const [type, setType] = useState<Category["type"]>("expense");

  function add() {
    const trimmed = name.trim();
    if (!trimmed) {
      store.toast("error", "ใส่ชื่อหมวดหมู่");
      return;
    }
    if (categories.some((c) => c.name === trimmed)) {
      store.toast("error", "มีหมวดหมู่นี้แล้ว");
      return;
    }
    store.updateSettings({ customCategories: [...categories, { id: `custom_${newId()}`, name: trimmed, type, custom: true }] });
    setName("");
    store.toast("success", "เพิ่มหมวดหมู่แล้ว");
  }

  return (
    <Card>
      <CardTitle>หมวดหมู่ของฉัน</CardTitle>
      {categories.length === 0 ? <p className="mb-3 text-xs text-muted">ยังไม่มีหมวดหมู่เพิ่มเอง</p> : (
        <ul className="mb-3 divide-y divide-border text-sm">
          {categories.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2 py-1.5">
              <span className="min-w-0 [overflow-wrap:anywhere]">{c.name} <span className="text-xs text-muted">{c.type === "income" ? "รายรับ" : c.type === "expense" ? "รายจ่าย" : "ทั้งสอง"}</span></span>
              <Button size="sm" variant="ghost" aria-label={`ลบ ${c.name}`} onClick={() => store.updateSettings({ customCategories: categories.filter((x) => x.id !== c.id) })}><Trash2 size={14} /></Button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)_7rem_auto] items-end gap-2">
        <Field label="ชื่อหมวดหมู่ใหม่"><Input value={name} onChange={(ev) => setName(ev.target.value)} /></Field>
        <Field label="ประเภท">
          <Select value={type} onChange={(ev) => setType(ev.target.value as Category["type"])}>
            <option value="expense">รายจ่าย</option>
            <option value="income">รายรับ</option>
            <option value="both">ทั้งสอง</option>
          </Select>
        </Field>
        <Button variant="primary" onClick={add}>เพิ่ม</Button>
      </div>
    </Card>
  );
}

function DataSection({ state }: { state: AppState }) {
  const store = useStore();
  const importRef = useRef<HTMLInputElement>(null);
  const restoreRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<AppState | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

  const backend = useSyncBackend((s) => s.backend);
  const cloud = backend === "cloud";
  const migrationStatus = useStore((s) => s.migration);
  const localCopyOffered = useStore((s) => s.migrationOffered);
  const canUploadLocal =
    cloud && localCopyOffered && (migrationStatus === "none" || migrationStatus === "declined" || migrationStatus === "later");
  const uploadable = useStore((s) => s.localCopyUploadable());
  const unpersisted = shouldWarnUnpersisted(backend, store.persistenceOk);
  const stamp = bangkokToday();
  const exportJsonFile = (prefix: string) => downloadFile(`${prefix}-${stamp}.json`, exportJson(state), "application/json");

  /** Success is announced only once the first save finished (in cloud mode: the database accepted it); the store toasts a failure itself. */
  async function applyImport(next: AppState) {
    if (await store.replaceState(next)) store.toast("success", "นำเข้าข้อมูลแล้ว");
  }

  async function pickFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const result = parseImport(await file.text());
    if (!result.ok) {
      store.toast("error", result.error);
      return;
    }
    setPending(result.state);
  }

  return (
    <Card>
      <CardTitle right={cloud ? <Badge tone="ok">บันทึกบนคลาวด์</Badge> : !unpersisted ? <Badge tone="ok">บันทึกในเครื่องปกติ</Badge> : <Badge tone="danger">บันทึกถาวรไม่ได้</Badge>}>ข้อมูลและการสำรอง</CardTitle>
      {unpersisted ? (
        <p role="alert" className="mb-3 rounded-lg border border-danger/40 bg-danger/10 p-3 text-xs text-danger-text">
          เบราว์เซอร์นี้ไม่อนุญาตให้บันทึกข้อมูลในเครื่อง (เช่น โหมดส่วนตัว) ข้อมูลจะหายเมื่อปิดหน้านี้ กรุณาส่งออกหรือสำรองข้อมูลเป็นระยะ
        </p>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button onClick={() => exportJsonFile("fintrack-export")}><Download size={16} />ส่งออก JSON</Button>
        <Button onClick={() => importRef.current?.click()}><Upload size={16} />นำเข้า JSON</Button>
        <Button onClick={() => exportJsonFile("fintrack-backup")}><Download size={16} />สำรองข้อมูล</Button>
        <Button onClick={() => restoreRef.current?.click()}><Upload size={16} />กู้คืนข้อมูล</Button>
        <Button onClick={() => downloadFile(`fintrack-transactions-${stamp}.csv`, transactionsToCsv(state), "text/csv;charset=utf-8")}><Download size={16} />ส่งออกรายการ CSV</Button>
        <Button variant="danger" onClick={() => setResetOpen(true)}><Trash2 size={16} />รีเซ็ตข้อมูล</Button>
        {canUploadLocal ? (
          <Button onClick={store.reopenMigration}>
            <Upload size={16} />{uploadable ? "นำข้อมูลในเครื่องขึ้นบัญชี" : "ดูทางเลือกสำหรับข้อมูลในเครื่อง"}
          </Button>
        ) : null}
      </div>
      {cloud ? (
        <p className="mt-2 text-xs text-muted">
          &quot;ส่งออก JSON&quot; และ &quot;สำรองข้อมูล&quot; บันทึกข้อมูลที่แสดงอยู่บนหน้าจอนี้ (ข้อมูลของบัญชีบนคลาวด์) ไม่ใช่ข้อมูลที่เก็บไว้ในเครื่องนี้
          {canUploadLocal ? " ส่วนข้อมูลในเครื่องส่งออกได้ที่ปุ่ม \"ส่งออกข้อมูลในเครื่อง\" ในหน้าต่างที่เปิดจากปุ่มด้านบน" : ""}
        </p>
      ) : null}
      {canUploadLocal ? (
        <p className="mt-2 text-xs text-muted">
          {uploadable
            ? "เบราว์เซอร์นี้ยังมีข้อมูลที่บันทึกไว้ในเครื่อง และบัญชียังว่างจึงนำขึ้นได้ (มีหน้าต่างให้ยืนยันก่อน และข้อมูลในเครื่องจะถูกลบหลังอัปโหลดสำเร็จเท่านั้น)"
            : "เบราว์เซอร์นี้ยังมีข้อมูลที่บันทึกไว้ในเครื่อง แต่บัญชีมีข้อมูลอยู่แล้ว ระบบจึงไม่นำขึ้นหรือรวมให้อัตโนมัติ ปุ่มนี้แสดงวิธีส่งออกข้อมูลในเครื่องและข้อควรรู้ก่อนนำเข้า"}
        </p>
      ) : null}
      <input ref={importRef} type="file" accept="application/json,.json" className="hidden" onChange={(ev) => void pickFile(ev.target)} />
      <input ref={restoreRef} type="file" accept="application/json,.json" className="hidden" onChange={(ev) => void pickFile(ev.target)} />

      <ConfirmModal
        open={!!pending}
        danger
        title={cloud ? "นำเข้าข้อมูลจากไฟล์" : "แทนที่ข้อมูลทั้งหมด"}
        confirmLabel="นำเข้า"
        body={
          pending && (cloud ? (
            <>
              หน้าจอจะเป็นข้อมูลตามไฟล์ที่เลือก ({pending.transactions.length} รายการ, {pending.debts.length} หนี้) รายการที่คุณเห็นอยู่แต่ไม่มีในไฟล์จะถูกลบ
              ส่วนรายการที่มีอยู่เฉพาะบนคลาวด์ (เช่นที่จดผ่าน LINE หรือจากอุปกรณ์อื่นหลังเปิดหน้านี้) <b>จะถูกเก็บไว้</b> และปรากฏหลังโหลดหน้าใหม่
              ถ้าปิดหน้าก่อนบันทึกเสร็จ บัญชีอาจมีข้อมูลเก่าปนข้อมูลใหม่ ให้นำเข้าไฟล์เดิมอีกครั้ง ควรสำรองข้อมูลก่อน
            </>
          ) : (
            <>ข้อมูลปัจจุบันจะถูกแทนที่ด้วยไฟล์ที่เลือก ({pending.transactions.length} รายการ, {pending.debts.length} หนี้) ไม่สามารถย้อนกลับได้ ควรสำรองข้อมูลก่อน</>
          ))
        }
        onConfirm={() => {
          if (pending) void applyImport(pending);
        }}
        onClose={() => setPending(null)}
      />
      <ConfirmModal
        open={resetOpen}
        danger
        title="รีเซ็ตข้อมูล"
        confirmLabel="รีเซ็ต"
        body={
          cloud ? (
            <>ข้อมูลที่คุณเห็นบนหน้าจอนี้ทั้งหมดจะถูกลบและกลับเป็นค่าเริ่มต้น ไม่สามารถย้อนกลับได้ รายการที่เกิดขึ้นบนคลาวด์โดยหน้านี้ยังไม่เคยเห็น (เช่นที่จดผ่าน LINE) จะไม่ถูกลบและปรากฏหลังโหลดหน้าใหม่ ถ้าปิดหน้าก่อนบันทึกเสร็จ ให้กดรีเซ็ตอีกครั้ง</>
          ) : (
            <>ข้อมูลทั้งหมดจะถูกแทนที่ด้วยค่าเริ่มต้น ไม่สามารถย้อนกลับได้</>
          )
        }
        onConfirm={() => void store.resetAll()}
        onClose={() => setResetOpen(false)}
      />
    </Card>
  );
}

interface LinkCode {
  code: string;
  expiresAt: string;
}

function LineLinkCard() {
  const store = useStore();
  const [link, setLink] = useState<LinkCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function requestCode() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/line/link-code", { method: "POST" });
      if (!res.ok) throw new Error(linkCodeRequestError(res.status));
      const body = (await res.json()) as Partial<LinkCode>;
      if (typeof body.code !== "string" || typeof body.expiresAt !== "string") throw new Error("สร้างรหัสไม่สำเร็จ");
      setLink({ code: body.code, expiresAt: body.expiresAt });
      store.toast("success", "สร้างรหัสเชื่อม LINE แล้ว");
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "สร้างรหัสไม่สำเร็จ";
      setError(message);
      store.toast("error", message);
    } finally {
      setBusy(false);
    }
  }

  if (!isSupabaseConfigured()) {
    return (
      <Card>
        <CardTitle>ผูกบัญชี LINE</CardTitle>
        <p className="text-sm text-muted">ใช้งานได้หลังเข้าสู่ระบบด้วย Supabase</p>
      </Card>
    );
  }
  return (
    <Card>
      <CardTitle>ผูกบัญชี LINE</CardTitle>
      <p className="mb-3 text-sm text-muted">สร้างรหัสแล้วส่งข้อความหาบอท LINE เพื่อเชื่อมบัญชีนี้</p>
      <Button variant="primary" onClick={() => void requestCode()} disabled={busy}>
        {link ? "สร้างรหัสใหม่" : "สร้างรหัสเชื่อม LINE"}
      </Button>
      {error && <p role="alert" className="mt-3 text-sm text-danger-text">{error}</p>}
      {link && (
        <div role="status" className="mt-3 space-y-1 text-sm">
          <p className="font-mono text-2xl font-semibold tracking-widest">{link.code}</p>
          <p className="text-muted">หมดอายุเวลา {new Date(link.expiresAt).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} น.</p>
          <p>ส่งข้อความ <span className="font-mono">ผูก {link.code}</span> ไปที่บอท LINE</p>
        </div>
      )}
    </Card>
  );
}

export function SettingsView() {
  const state = useStore((s) => s.state);
  const replaceEpoch = useStore((s) => s.replaceEpoch);

  return (
    <div className="space-y-5">
      <h1 className="text-lg font-semibold">ตั้งค่า</h1>
      <SettingsForm key={`settings-${replaceEpoch}`} settings={state.settings} />
      <BudgetEditor key={`budget-${replaceEpoch}`} state={state} />
      <CategoryEditor categories={state.settings.customCategories} />
      <DataSection state={state} />
      <LineLinkCard />
    </div>
  );
}
