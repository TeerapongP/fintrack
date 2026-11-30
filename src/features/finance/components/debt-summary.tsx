"use client";

import { ChevronDown, CircleHelp, CreditCard, Landmark, ShoppingBag, WalletCards, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { formatTHB } from "../domain/money";
import { summarizeDebt } from "../domain/schedule";
import { providerOf } from "../domain/debt-provider";
import type { AppState, Debt } from "../domain/types";

export const UNCATEGORIZED_LABEL = "ยังไม่ระบุหมวดหมู่";

type Accent = "indigo" | "emerald" | "amber" | "rose" | "sky" | "violet" | "teal" | "orange";

/** Full class names so Tailwind can see them. */
const ACCENT: Record<Accent, { bar: string; tile: string }> = {
  indigo: { bar: "bg-indigo-500", tile: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400" },
  emerald: { bar: "bg-emerald-500", tile: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
  amber: { bar: "bg-amber-500", tile: "bg-amber-500/10 text-amber-600 dark:text-amber-400" },
  rose: { bar: "bg-rose-500", tile: "bg-rose-500/10 text-rose-600 dark:text-rose-400" },
  sky: { bar: "bg-sky-500", tile: "bg-sky-500/10 text-sky-600 dark:text-sky-400" },
  violet: { bar: "bg-violet-500", tile: "bg-violet-500/10 text-violet-600 dark:text-violet-400" },
  teal: { bar: "bg-teal-500", tile: "bg-teal-500/10 text-teal-600 dark:text-teal-400" },
  orange: { bar: "bg-orange-500", tile: "bg-orange-500/10 text-orange-600 dark:text-orange-400" },
};
const TERMS: { id: "short" | "long"; label: string }[] = [
  { id: "short", label: "หนี้ระยะสั้น" },
  { id: "long", label: "หนี้ระยะยาว (รถ, กยศ. ฯลฯ)" },
];
const FALLBACK_ACCENTS: Accent[] = ["sky", "violet", "teal", "orange"];

interface Style { accent: Accent; icon: LucideIcon }

/** Known providers keep a fixed colour; anything else takes a fallback by order. */
function styleFor(key: string, uncategorized: boolean, fallbackIndex: number): Style {
  if (uncategorized) return { accent: "amber", icon: CircleHelp };
  if (key.includes("paynext")) return { accent: "indigo", icon: CreditCard };
  if (/spaylater|installment|ผ่อน/.test(key)) return { accent: "emerald", icon: WalletCards };
  if (/central|the\s*1|เดอะวัน/.test(key)) return { accent: "rose", icon: ShoppingBag };
  return { accent: FALLBACK_ACCENTS[fallbackIndex % FALLBACK_ACCENTS.length], icon: Landmark };
}

export interface DebtItemRow { debt: Debt; balance: number; remainingInstallments: number; totalInstallments: number }
export type DebtTerm = "short" | "long";
export interface DebtGroupRow {
  key: string;
  term: DebtTerm;
  label: string;
  accent: Accent;
  icon: LucideIcon;
  items: DebtItemRow[];
  balance: number;
  monthly: number;
  /** Share of total outstanding debt, 0-100. */
  share: number;
  /** Repayment progress of the group's active debts, 0-100, weighted by monthly amount. */
  progress: number;
}
export interface DebtOverview {
  totalBalance: number; totalMonthly: number; activeCount: number; groups: DebtGroupRow[];
  /** Outstanding balance and monthly installments per term (long = car, student loan and other non-short-term debts). */
  byTerm: Record<DebtTerm, { balance: number; monthly: number; count: number }>;
  /** Active debts that are the user's own burden (not paid on behalf of someone else). DTI uses `mine.monthly`. */
  mine: DebtAggregate;
  /** Active debts the user pays for someone who transfers the money back. Included in the totals above, not in DTI. */
  onBehalf: DebtAggregate;
}
export interface DebtAggregate { balance: number; monthly: number; count: number }

/**
 * Amount-weighted repayment progress (0-100) of a group's active debts, using the same counts as `summarizeDebt`:
 * done = totalInstallments - remainingInstallments, so a single-debt group equals `progressPct` before rounding.
 * A debt without a known total uses its remaining count at load time as the total (as `summarizeDebt` does).
 */
function groupProgress(items: DebtItemRow[]): number {
  let done = 0; let total = 0;
  for (const i of items) {
    done += (i.totalInstallments - i.remainingInstallments) * i.debt.monthlyPaymentSatang;
    total += i.totalInstallments * i.debt.monthlyPaymentSatang;
  }
  return total > 0 ? Math.min(100, Math.max(0, (done / total) * 100)) : 0;
}

/** Active debts (balance > 0) grouped by provider. Everything is derived from the debts and payments passed in. */
export function buildDebtOverview(state: Pick<AppState, "debts" | "payments">): DebtOverview {
  const byKey = new Map<string, { term: DebtTerm; label: string; uncategorized: boolean; items: DebtItemRow[] }>();
  for (const debt of state.debts) {
    const s = summarizeDebt(debt, state.payments);
    if (s.balance <= 0) continue;
    const provider = providerOf(debt);
    const uncategorized = provider === null;
    const term: DebtTerm = debt.shortTerm ? "short" : "long";
    const key = `${term}:${provider === null ? "" : provider.toLowerCase()}`;
    const entry = byKey.get(key) ?? { term, label: provider ?? UNCATEGORIZED_LABEL, uncategorized, items: [] };
    entry.items.push({ debt, balance: s.balance, remainingInstallments: s.remainingInstallments, totalInstallments: s.totalInstallments });
    byKey.set(key, entry);
  }
  const totals = [...byKey.entries()].map(([key, e]) => ({
    key, ...e,
    balance: e.items.reduce((a, i) => a + i.balance, 0),
    monthly: e.items.reduce((a, i) => a + i.debt.monthlyPaymentSatang, 0),
  }));
  totals.sort((x, y) => y.balance - x.balance);
  const totalBalance = totals.reduce((a, g) => a + g.balance, 0);
  const totalMonthly = totals.reduce((a, g) => a + g.monthly, 0);
  const fallbackByProvider = new Map<string, number>();
  const groups: DebtGroupRow[] = totals.map((g) => {
    const provider = g.key.slice(g.key.indexOf(":") + 1);
    if (!fallbackByProvider.has(provider)) fallbackByProvider.set(provider, fallbackByProvider.size);
    const known = styleFor(provider, g.uncategorized, fallbackByProvider.get(provider) ?? 0);
    return {
      key: g.key, term: g.term, label: g.label, accent: known.accent, icon: known.icon,
      items: g.items.sort((a, b) => b.balance - a.balance),
      balance: g.balance, monthly: g.monthly,
      share: totalBalance > 0 ? (g.balance / totalBalance) * 100 : 0,
      progress: groupProgress(g.items),
    };
  });
  const byTerm: DebtOverview["byTerm"] = { short: { balance: 0, monthly: 0, count: 0 }, long: { balance: 0, monthly: 0, count: 0 } };
  for (const g of groups) {
    byTerm[g.term].balance += g.balance; byTerm[g.term].monthly += g.monthly; byTerm[g.term].count += g.items.length;
  }
  const mine: DebtAggregate = { balance: 0, monthly: 0, count: 0 };
  const onBehalf: DebtAggregate = { balance: 0, monthly: 0, count: 0 };
  for (const item of groups.flatMap((g) => g.items)) {
    const bucket = item.debt.paidOnBehalf ? onBehalf : mine;
    bucket.balance += item.balance; bucket.monthly += item.debt.monthlyPaymentSatang; bucket.count += 1;
  }
  return { totalBalance, totalMonthly, activeCount: groups.reduce((a, g) => a + g.items.length, 0), groups, byTerm, mine, onBehalf };
}

function formatShare(share: number): string {
  return `${share >= 10 || share === 0 ? Math.round(share) : share.toFixed(1)}%`;
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted">{label}</p>
      <p className="num mt-0.5 truncate text-lg font-semibold tracking-tight">{value}</p>
      {hint ? <p className="text-[11px] text-muted">{hint}</p> : null}
    </div>
  );
}

export function DebtSummary({ state, monthlyIncome }: { state: Pick<AppState, "debts" | "payments">; monthlyIncome: number }) {
  const overview = buildDebtOverview(state);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  if (overview.groups.length === 0) return null;

  const toggle = (key: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const dti = monthlyIncome > 0 ? (overview.mine.monthly / monthlyIncome) * 100 : null;

  return (
    <section aria-label="สรุปหนี้ที่เหลือ" className="space-y-3">
      <div className="min-w-0 rounded-xl border border-border bg-surface p-4 sm:p-5">
        <p className="text-xs text-muted">หนี้คงเหลือทั้งหมด</p>
        <p className="num mt-1 text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">{formatTHB(overview.totalBalance)}</p>
        <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 border-t border-border pt-4 sm:grid-cols-3">
          <Metric label="ค่างวดรวมต่อเดือน" value={formatTHB(overview.totalMonthly)} />
          <Metric label="รายการที่ยังผ่อนอยู่" value={`${overview.activeCount} รายการ`} />
          <Metric
            label="หนี้ต่อรายได้ (DTI)"
            value={dti === null ? "-" : `${dti.toFixed(1)}%`}
            hint={dti === null ? "ยังไม่มีรายได้เดือนนี้" : `ค่างวดรวม ÷ รายได้เดือนนี้${overview.onBehalf.count > 0 ? " (ไม่รวมที่จ่ายแทน)" : ""}`}
          />
        </div>
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {TERMS.map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
              <div className="min-w-0">
                <p className="text-xs text-muted">{t.label}</p>
                <p className="num text-xs text-muted">{overview.byTerm[t.id].count} รายการ · {formatTHB(overview.byTerm[t.id].monthly)}/เดือน</p>
              </div>
              <p className="num shrink-0 font-semibold">{formatTHB(overview.byTerm[t.id].balance)}</p>
            </div>
          ))}
        </div>
        {overview.onBehalf.count > 0 ? (
          <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
            <div className="min-w-0">
              <p className="text-xs text-muted">จ่ายแทนคนอื่น</p>
              <p className="num text-xs text-muted">{overview.onBehalf.count} รายการ · {formatTHB(overview.onBehalf.monthly)}/เดือน</p>
              <p className="text-[11px] text-muted">ไม่นับใน DTI</p>
            </div>
            <p className="num shrink-0 font-semibold">{formatTHB(overview.onBehalf.balance)}</p>
          </div>
        ) : null}
        <div className="mt-4 flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-surface-2" role="img"
          aria-label={`สัดส่วนหนี้: ${overview.groups.map((g) => `${g.label} ${formatShare(g.share)}`).join(", ")}`}>
          {overview.groups.map((g) => (
            <div key={g.key} className={cn("h-full first:rounded-l-full last:rounded-r-full", ACCENT[g.accent].bar)} style={{ width: `${g.share}%` }} />
          ))}
        </div>
      </div>

      {TERMS.filter((t) => overview.byTerm[t.id].count > 0).map((t) => (
      <div key={t.id} className="space-y-2">
      <h2 className="text-sm font-semibold text-muted">{t.label}</h2>
      <div className="grid items-start gap-3 md:grid-cols-2">
        {overview.groups.filter((g) => g.term === t.id).map((g) => {
          const Icon = g.icon;
          const isOpen = open.has(g.key);
          const panelId = `debt-group-${g.term}-${g.items.map((i) => i.debt.id).join("-")}`;
          return (
            <div key={g.key} className="min-w-0 rounded-xl border border-border bg-surface">
              <button type="button" aria-expanded={isOpen} aria-controls={panelId} onClick={() => toggle(g.key)}
                className="w-full rounded-xl p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent">
                <div className="flex items-start gap-3">
                  <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", ACCENT[g.accent].tile)}><Icon size={18} aria-hidden /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{g.label}</p>
                    <p className="text-xs text-muted">{g.items.length} รายการที่ผ่อนอยู่</p>
                    <p className="text-[11px] text-muted" title={`คิดเป็น ${formatShare(g.share)} ของหนี้ทั้งหมด`}>คิดเป็น {formatShare(g.share)} ของหนี้ทั้งหมด</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="num font-semibold">{formatTHB(g.balance)}</p>
                    <p className="num text-xs text-muted">{formatTHB(g.monthly)}/เดือน</p>
                  </div>
                  <ChevronDown size={16} aria-hidden className={cn("mt-1 shrink-0 text-muted transition-transform", isOpen && "rotate-180")} />
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`ผ่อนแล้ว ${formatShare(g.progress)}`}>
                    <div className={cn("h-full rounded-full", ACCENT[g.accent].bar)} style={{ width: `${g.progress}%` }} />
                  </div>
                  <span className="num shrink-0 text-right text-xs text-muted">ผ่อนแล้ว {formatShare(g.progress)}</span>
                </div>
              </button>
              {isOpen ? (
                <ul id={panelId} className="divide-y divide-border border-t border-border px-4">
                  {g.items.map((i) => (
                    <li key={i.debt.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <div className="min-w-0">
                        <p className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">{i.debt.name}</span>
                          {i.debt.paidOnBehalf ? <span className="shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted">จ่ายแทน</span> : null}
                        </p>
                        <p className="text-xs text-muted">{i.debt.code} · เหลือ {i.remainingInstallments} งวด</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="num font-medium">{formatTHB(i.balance)}</p>
                        <p className="num text-xs text-muted">{formatTHB(i.debt.monthlyPaymentSatang)}/เดือน</p>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>
      </div>
      ))}
    </section>
  );
}
