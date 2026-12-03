"use client";

import { Building2, Gem, Pencil, Plus, Trash2, Wallet, type LucideIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Badge, Button, Card, CardTitle, ConfirmModal, Empty, Field, Input, Modal, Select, MODAL_FOOTER } from "@/components/ui";
import { cn } from "@/lib/utils";
import {
  ASSET_CATEGORIES, ASSET_GROUPS, assetHistorySeries, categoryInfo, financialRatios, groupAssets, ownMonthlyOutflow, sharePct, summarizeNetWorth,
  type AssetField, type AssetGroup, type AssetInput, type FinancialRatio, type RatioStatus,
} from "../domain/assets";
import { tryToBangkokWallClock } from "../domain/bangkok-time";
import { computeKpis, monthSummary } from "../domain/cashflow";
import { formatDate, monthLabel } from "../domain/dates";
import { formatTHB, parseNonNegativeBahtInput, satangToBahtString } from "../domain/money";
import { totalOutstanding } from "../domain/receivables";
import type { Asset, AssetCategory } from "../domain/types";
import { useStore, type AssetSaveOutcome } from "../store/store";
import { CHART, PIE_COLORS, tooltipStyle } from "./chart-theme";
import { buildDebtOverview } from "./debt-summary";
import { useFinance } from "./hooks";
import { pruneChangedErrors } from "@/components/form-errors";

const GROUP_STYLE: Record<AssetGroup, { bar: string; tile: string; icon: LucideIcon }> = {
  liquid: { bar: "bg-emerald-500", tile: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400", icon: Wallet },
  investment: { bar: "bg-sky-500", tile: "bg-sky-500/10 text-sky-600 dark:text-sky-400", icon: Gem },
  personal: { bar: "bg-amber-500", tile: "bg-amber-500/10 text-amber-600 dark:text-amber-400", icon: Building2 },
};

const STATUS_BADGE: Record<RatioStatus, { label: string; tone: "ok" | "warn" | "muted" }> = {
  good: { label: "ดี", tone: "ok" },
  ok: { label: "พอใช้", tone: "muted" },
  warn: { label: "ควรปรับปรุง", tone: "warn" },
  na: { label: "ยังไม่มีข้อมูล", tone: "muted" },
};

const categoryColor = (category: AssetCategory) =>
  PIE_COLORS[ASSET_CATEGORIES.findIndex((c) => c.id === category) % PIE_COLORS.length];

const axisFmt = (satang: number) => {
  const baht = Math.trunc(satang / 100);
  return Math.abs(baht) >= 1_000_000 ? `${Math.round(baht / 1_000_000)}M` : Math.abs(baht) >= 1000 ? `${Math.round(baht / 1000)}k` : String(baht);
};

const formatShare = (share: number) => `${share >= 10 || share === 0 ? Math.round(share) : share.toFixed(1)}%`;

const updatedOn = (asset: Asset) => {
  const wall = tryToBangkokWallClock(asset.updatedAt);
  return wall ? formatDate(wall.slice(0, 10)) : "-";
};

interface Draft { id?: string; name: string; category: AssetCategory; value: string; note: string }

export function assetFormErrors(outcome: AssetSaveOutcome): Partial<Record<AssetField, string>> {
  return outcome.ok ? {} : { [outcome.field]: outcome.error };
}

const blankDraft = (): Draft => ({ name: "", category: "deposit", value: "", note: "" });

function Metric({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "danger" }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted">{label}</p>
      <p className={cn("num mt-0.5 truncate text-lg font-semibold tracking-tight", tone === "danger" && "text-danger-text")}>{value}</p>
      {hint ? <p className="text-[11px] text-muted">{hint}</p> : null}
    </div>
  );
}

function RatioCard({ ratio }: { ratio: FinancialRatio }) {
  const badge = STATUS_BADGE[ratio.status];
  return (
    <div className="min-w-0 rounded-xl border border-border bg-surface p-4" data-testid={`ratio-${ratio.id}`}>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-sm font-medium">{ratio.label}</p>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <p className="num mt-1 text-xl font-semibold tracking-tight">{ratio.display}</p>
      <p className="mt-2 text-xs text-muted">{ratio.explanation}</p>
      <p className="mt-1 text-[11px] text-muted">เกณฑ์: {ratio.benchmark}</p>
    </div>
  );
}

export function NetWorthView() {
  const { state, currentMonth, today } = useFinance();
  const store = useStore();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<Asset | null>(null);

  const debtOverview = useMemo(() => buildDebtOverview(state), [state]);
  const summary = useMemo(
    () => summarizeNetWorth({ assets: state.assets, debtSatang: debtOverview.totalBalance, receivablesSatang: totalOutstanding(state) }),
    [state, debtOverview.totalBalance],
  );
  const groups = useMemo(() => groupAssets(state.assets), [state.assets]);
  const history = useMemo(() => assetHistorySeries(state.assets, currentMonth, 12), [state.assets, currentMonth]);
  const ratios = useMemo(() => {
    const month = monthSummary(state, currentMonth);
    const kpis = computeKpis(state, currentMonth);
    return financialRatios({
      liquidAssetsSatang: summary.liquidAssetsSatang,
      totalAssetsSatang: summary.totalAssetsSatang,
      debtSatang: summary.debtSatang,
      netWorthSatang: summary.netWorthSatang,
      monthlyOutflowSatang: ownMonthlyOutflow(month),
      savingsRatePct: kpis.income > 0 ? kpis.savingsRatePct : null,
    });
  }, [state, currentMonth, summary]);

  const focusFirstField = useCallback((form: HTMLFormElement | null) => form?.querySelector("input")?.focus(), []);
  const changeDraft = (next: Draft) => {
    if (draft) setErrors((e) => pruneChangedErrors(e, draft, next));
    setDraft(next);
  };
  const openNew = () => { setErrors({}); setDraft(blankDraft()); };
  const openEdit = (a: Asset) => {
    setErrors({});
    setDraft({ id: a.id, name: a.name, category: a.category, value: satangToBahtString(a.valueSatang), note: a.note });
  };
  const close = () => setDraft(null);

  function save() {
    if (!draft) return;
    const valueSatang = parseNonNegativeBahtInput(draft.value);
    if (valueSatang === null) {
      setErrors({ ...(draft.name.trim() ? {} : { name: "ใส่ชื่อสินทรัพย์" }), value: "กรอกมูลค่าเป็นตัวเลข (บาท) ตั้งแต่ 0 ขึ้นไป" });
      return;
    }
    const input: AssetInput = { name: draft.name, category: draft.category, valueSatang, note: draft.note };
    const res = store.saveAsset(input, draft.id);
    if (res.ok) setDraft(null);
    else setErrors(assetFormErrors(res));
  }

  const comparisonMax = Math.max(summary.totalAssetsSatang, summary.debtSatang);
  const donut = groups.flatMap((g) => g.categories.map((c) => ({ id: c.category.id, name: c.category.label, value: c.totalSatang })));
  const chartData = history.map((p) => ({ name: monthLabel(p.month, "short"), สินทรัพย์รวม: p.totalSatang }));
  const negative = summary.netWorthSatang < 0;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">ความมั่งคั่งสุทธิ</h1>
          <p className="text-xs text-muted">ณ เดือนปัจจุบัน · วันที่ <span className="num">{formatDate(today)}</span></p>
          <p className="text-xs text-muted">ไม่ขึ้นกับเดือนที่เลือกด้านบน</p>
        </div>
        <Button variant="primary" className="shrink-0" onClick={openNew}><Plus size={16} aria-hidden /><span className="max-[359px]:sr-only">เพิ่มสินทรัพย์</span></Button>
      </div>

      <section aria-label="สรุปความมั่งคั่งสุทธิ" className="min-w-0 rounded-xl border border-border bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="text-xs text-muted">ความมั่งคั่งสุทธิ</p>
          <Badge tone={negative ? "danger" : summary.netWorthSatang > 0 ? "ok" : "muted"}>{negative ? "หนี้มากกว่าสินทรัพย์" : summary.netWorthSatang > 0 ? "เป็นบวก" : "เท่ากับศูนย์"}</Badge>
        </div>
        <p data-testid="net-worth-value" className={cn("num mt-1 text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]", negative && "text-danger-text")}>{formatTHB(summary.netWorthSatang)}</p>
        <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 border-t border-border pt-4 sm:grid-cols-3">
          <Metric label="สินทรัพย์รวม" value={formatTHB(summary.totalAssetsSatang)} hint={`${state.assets.length} รายการ`} />
          <Metric label="หนี้สินคงเหลือ" value={formatTHB(summary.debtSatang)} hint={`${debtOverview.activeCount} รายการที่ยังผ่อนอยู่`} />
          <Metric label="สินทรัพย์สภาพคล่อง" value={formatTHB(summary.liquidAssetsSatang)} hint="เงินสด เงินฝาก กองทุนตลาดเงิน" />
        </div>
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
            <div className="min-w-0">
              <p className="text-xs text-muted">ลูกหนี้ค้างรับ</p>
              <p className="text-[11px] text-muted">ไม่นับรวมในสินทรัพย์</p>
            </div>
            <p className="num shrink-0 font-semibold">{formatTHB(summary.receivablesSatang)}</p>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
            <div className="min-w-0">
              <p className="text-xs text-muted">ถ้ารวมลูกหนี้ค้างรับ</p>
              <p className="text-[11px] text-muted">กรณีได้รับคืนครบทุกราย</p>
            </div>
            <p className={cn("num shrink-0 font-semibold", summary.netWorthWithReceivablesSatang < 0 && "text-danger-text")}>{formatTHB(summary.netWorthWithReceivablesSatang)}</p>
          </div>
        </div>
        {groups.length > 0 ? (
          <div className="mt-4 flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-surface-2" role="img"
            aria-label={`สัดส่วนสินทรัพย์: ${groups.map((g) => `${g.label} ${formatShare(g.sharePct)}`).join(", ")}`}>
            {groups.map((g) => <div key={g.id} className={cn("h-full first:rounded-l-full last:rounded-r-full", GROUP_STYLE[g.id].bar)} style={{ width: `${g.sharePct}%` }} />)}
          </div>
        ) : null}
      </section>

      {state.assets.length === 0 ? (
        <Empty
          title="ยังไม่มีสินทรัพย์"
          hint="เพิ่มเงินฝาก กองทุน ทองคำ บ้าน หรือรถ เพื่อดูความมั่งคั่งสุทธิและอัตราส่วนทางการเงิน"
          action={<Button variant="primary" onClick={openNew}><Plus size={16} />เพิ่มสินทรัพย์รายการแรก</Button>}
        />
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardTitle>สัดส่วนสินทรัพย์ตามหมวด</CardTitle>
              <div className="grid items-center gap-4 sm:grid-cols-2">
                <div className="h-[200px] min-w-0">
                  <ResponsiveContainer width="100%" height={200}>
                    <PieChart>
                      <Pie data={donut} dataKey="value" nameKey="name" innerRadius={55} outerRadius={85} paddingAngle={donut.length > 1 ? 1 : 0}>
                        {donut.map((d) => <Cell key={d.id} fill={categoryColor(d.id)} />)}
                      </Pie>
                      <Tooltip {...tooltipStyle} formatter={(v) => formatTHB(Number(v))} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <ul className="min-w-0 space-y-1.5 text-xs">
                  {donut.map((d) => (
                    <li key={d.id} className="flex items-center gap-2">
                      <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: categoryColor(d.id) }} />
                      <span className="min-w-0 flex-1 truncate" title={d.name}>{d.name}</span>
                      <span className="num shrink-0 text-muted">{formatShare(sharePct(d.value, summary.totalAssetsSatang))}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </Card>
            <Card>
              <CardTitle>มูลค่าสินทรัพย์รวมย้อนหลัง</CardTitle>
              {chartData.length >= 2 ? (
                <div className="h-[200px] min-w-0">
                  <ResponsiveContainer width="100%" height={200}>
                    <LineChart data={chartData}>
                      <CartesianGrid stroke={CHART.grid} vertical={false} />
                      <XAxis dataKey="name" tick={{ fontSize: 11, fill: CHART.axis }} />
                      <YAxis tickFormatter={axisFmt} tick={{ fontSize: 11, fill: CHART.axis }} width={44} />
                      <Tooltip {...tooltipStyle} formatter={(v) => formatTHB(Number(v))} />
                      <Line dataKey="สินทรัพย์รวม" stroke={CHART.income} strokeWidth={2} dot={{ r: 2 }} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="flex h-[200px] items-center justify-center rounded-lg border border-dashed border-border px-4 text-center text-xs text-muted">
                  ระบบจะเก็บมูลค่าเดือนละ 1 ครั้งเมื่อคุณอัปเดตมูลค่า กราฟจะแสดงเมื่อมีข้อมูลตั้งแต่ 2 เดือนขึ้นไป
                </div>
              )}
              <p className="mt-2 text-xs text-muted">นับจากมูลค่าล่าสุดที่บันทึกในแต่ละเดือน ไม่รวมหนี้สิน</p>
            </Card>
          </div>

          <Card>
            <CardTitle>สินทรัพย์เทียบหนี้สิน</CardTitle>
            <div className="space-y-3">
              {[
                { label: "สินทรัพย์รวม", value: summary.totalAssetsSatang, bar: "bg-emerald-500" },
                { label: "หนี้สินคงเหลือ", value: summary.debtSatang, bar: "bg-rose-500" },
              ].map((row) => (
                <div key={row.label}>
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span>{row.label}</span>
                    <span className="num font-semibold">{formatTHB(row.value)}</span>
                  </div>
                  <div className="mt-1 h-2.5 w-full overflow-hidden rounded-full bg-surface-2">
                    <div className={cn("h-full rounded-full", row.bar)} style={{ width: `${comparisonMax > 0 ? (row.value / comparisonMax) * 100 : 0}%` }} />
                  </div>
                </div>
              ))}
              <div className="grid grid-cols-1 gap-2 border-t border-border pt-3 text-xs sm:grid-cols-2">
                <p className="flex justify-between gap-2"><span className="text-muted">หนี้ระยะสั้น</span><span className="num">{formatTHB(debtOverview.byTerm.short.balance)}</span></p>
                <p className="flex justify-between gap-2"><span className="text-muted">หนี้ระยะยาว</span><span className="num">{formatTHB(debtOverview.byTerm.long.balance)}</span></p>
              </div>
            </div>
          </Card>

          <section aria-label="อัตราส่วนทางการเงิน" className="space-y-2">
            <h2 className="text-sm font-semibold text-muted">อัตราส่วนทางการเงิน</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {ratios.map((r) => <RatioCard key={r.id} ratio={r} />)}
            </div>
          </section>

          {groups.map((g) => {
            const style = GROUP_STYLE[g.id];
            const Icon = style.icon;
            return (
              <section key={g.id} aria-label={g.label} className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-muted">
                    <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg", style.tile)}><Icon size={15} aria-hidden /></span>
                    <span className="truncate">{g.label}</span>
                  </h2>
                  <p className="num shrink-0 text-sm font-semibold">{formatTHB(g.totalSatang)} <span className="text-xs font-normal text-muted">({formatShare(g.sharePct)})</span></p>
                </div>
                <div className="grid items-start gap-3 md:grid-cols-2">
                  {g.categories.flatMap((c) => c.assets).map((a) => (
                    <Card key={a.id}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-medium [overflow-wrap:anywhere]">{a.name}</p>
                          <p className="text-xs text-muted">{categoryInfo(a.category).label}</p>
                        </div>
                        <p className="num shrink-0 text-right font-semibold">{formatTHB(a.valueSatang)}</p>
                      </div>
                      {a.note ? <p className="mt-2 text-xs text-muted [overflow-wrap:anywhere]">{a.note}</p> : null}
                      <div className="mt-3 flex items-center justify-between gap-2">
                        <p className="text-[11px] text-muted">อัปเดต <span className="num">{updatedOn(a)}</span></p>
                        <div className="flex gap-1.5">
                          <Button size="sm" variant="ghost" aria-label={`แก้ไขสินทรัพย์ ${a.name}`} onClick={() => openEdit(a)}><Pencil size={14} /></Button>
                          <Button size="sm" variant="ghost" aria-label={`ลบสินทรัพย์ ${a.name}`} onClick={() => setRemoving(a)}><Trash2 size={14} className="text-danger-text" /></Button>
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>
              </section>
            );
          })}
        </>
      )}

      <Modal open={!!draft} title={draft?.id ? "แก้ไขสินทรัพย์" : "เพิ่มสินทรัพย์"} onClose={close}>
        {draft ? (
          <form ref={focusFirstField} className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <Field label="ชื่อสินทรัพย์" error={errors.name}>
              <Input value={draft.name} maxLength={200} placeholder="เช่น บัญชีออมทรัพย์ KBank" onChange={(e) => changeDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="หมวดหมู่" error={errors.category}>
              <Select value={draft.category} onChange={(e) => changeDraft({ ...draft, category: e.target.value as AssetCategory })}>
                {ASSET_GROUPS.map((g) => (
                  <optgroup key={g.id} label={g.label}>
                    {ASSET_CATEGORIES.filter((c) => c.group === g.id).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </optgroup>
                ))}
              </Select>
            </Field>
            <Field label="มูลค่าปัจจุบัน (บาท)" error={errors.value}>
              <Input inputMode="decimal" placeholder="0.00" value={draft.value} onChange={(e) => changeDraft({ ...draft, value: e.target.value })} />
            </Field>
            <Field label="หมายเหตุ (ถ้ามี)" error={errors.note}>
              <Input value={draft.note} maxLength={1000} onChange={(e) => changeDraft({ ...draft, note: e.target.value })} />
            </Field>
            <p className="text-xs text-muted">
              {categoryInfo(draft.category).liquid ? "นับเป็นสินทรัพย์สภาพคล่อง ใช้คำนวณอัตราส่วนสภาพคล่อง" : "ไม่นับเป็นสินทรัพย์สภาพคล่อง"} · เปลี่ยนมูลค่าแล้วระบบจะเก็บประวัติของเดือน {monthLabel(currentMonth)}
            </p>
            {errors.general ? <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger-text">{errors.general}</p> : null}
            <div className={cn(MODAL_FOOTER, "pt-1")}>
              <Button type="button" onClick={close}>ยกเลิก</Button>
              <Button type="submit" variant="primary">บันทึก</Button>
            </div>
          </form>
        ) : null}
      </Modal>

      <ConfirmModal open={!!removing} danger title="ลบสินทรัพย์" confirmLabel="ลบ"
        body={removing ? <>ลบ <b>{removing.name}</b> มูลค่า {formatTHB(removing.valueSatang)} และประวัติมูลค่าทั้งหมด ไม่สามารถกู้คืนได้</> : null}
        onConfirm={() => { if (removing) store.deleteAsset(removing.id); }} onClose={() => setRemoving(null)} />
    </div>
  );
}
