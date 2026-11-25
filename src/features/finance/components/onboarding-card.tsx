"use client";

import { useState } from "react";
import { clearErrors, type FieldErrors } from "@/components/form-errors";
import { Button, Card, CardTitle, Field, Input, LinkButton, MonthInput } from "@/components/ui";
import { parseNonNegativeBahtInput } from "../domain/money";
import { useStore } from "../store/store";

export function NextStepsLinks() {
  return (
    <div className="flex flex-wrap gap-2">
      <LinkButton href="/settings">เพิ่มงบประมาณรายเดือน</LinkButton>
      <LinkButton href="/debts">เพิ่มหนี้</LinkButton>
      <LinkButton href="/transactions">บันทึกรายการแรก</LinkButton>
    </div>
  );
}

/** First-run setup shown on Overview while the account has no data at all. */
export function OnboardingCard({ currentMonth, hasSalary }: { currentMonth: string; hasSalary: boolean }) {
  const updateSettings = useStore((s) => s.updateSettings);
  const toast = useStore((s) => s.toast);
  const [salary, setSalary] = useState("");
  const [savings, setSavings] = useState("");
  const [reserve, setReserve] = useState("");
  const [startMonth, setStartMonth] = useState(currentMonth);
  const [errors, setErrors] = useState<FieldErrors>({});
  const edited = (key: string, set: (value: string) => void) => (value: string) => {
    set(value);
    setErrors((e) => clearErrors(e, key));
  };

  if (hasSalary) {
    return (
      <Card className="space-y-3">
        <CardTitle>ขั้นตอนถัดไป</CardTitle>
        <p className="text-sm text-muted">บันทึกรายได้แล้ว เพิ่มงบประมาณ หนี้ หรือรายการแรกเพื่อให้ภาพรวมแสดงผล</p>
        <NextStepsLinks />
      </Card>
    );
  }

  function save() {
    const e: Record<string, string> = {};
    const net = parseNonNegativeBahtInput(salary);
    if (net === null || net <= 0) e.salary = "กรอกเงินเดือนสุทธิมากกว่า 0";
    const opening = savings.trim() === "" ? 0 : parseNonNegativeBahtInput(savings);
    if (opening === null) e.savings = "จำนวนเงินไม่ถูกต้อง";
    const min = reserve.trim() === "" ? 0 : parseNonNegativeBahtInput(reserve);
    if (min === null) e.reserve = "จำนวนเงินไม่ถูกต้อง";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth)) e.startMonth = "กรอกเดือนเป็น MM/yyyy";
    setErrors(e);
    if (Object.keys(e).length) return;
    updateSettings({ netSalarySatang: net!, openingSavingsSatang: opening!, minReserveSatang: min!, planStartMonth: startMonth });
    toast("success", "บันทึกการตั้งค่าเริ่มต้นแล้ว");
  }

  return (
    <Card className="space-y-4">
      <div>
        <CardTitle>เริ่มต้นใช้งาน</CardTitle>
        <p className="text-sm text-muted">กรอกข้อมูลพื้นฐานของคุณ ข้อมูลทั้งหมดเก็บเป็นของคุณและแก้ไขได้ภายหลังที่หน้าตั้งค่า</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="เงินเดือนสุทธิต่อเดือน (บาท)" error={errors.salary}>
          <Input inputMode="decimal" placeholder="0.00" value={salary} onChange={(ev) => edited("salary", setSalary)(ev.target.value)} />
        </Field>
        <Field label="เงินออมปัจจุบัน (บาท)" error={errors.savings}>
          <Input inputMode="decimal" placeholder="0.00" value={savings} onChange={(ev) => edited("savings", setSavings)(ev.target.value)} />
        </Field>
        <Field label="เงินสำรองขั้นต่ำ (บาท)" error={errors.reserve}>
          <Input inputMode="decimal" placeholder="0.00" value={reserve} onChange={(ev) => edited("reserve", setReserve)(ev.target.value)} />
        </Field>
        <Field label="เดือนเริ่มแผน (MM/yyyy)" error={errors.startMonth}>
          <MonthInput value={startMonth} onChange={edited("startMonth", setStartMonth)} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <NextStepsLinks />
        <Button variant="primary" onClick={save}>บันทึกและเริ่มต้น</Button>
      </div>
    </Card>
  );
}
