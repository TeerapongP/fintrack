import { addMonths, type MonthKey } from "./dates";
import { formatTHB, sumSatang, type Satang } from "./money";
import { applyScenario, buildForecast, EMPTY_SCENARIO, type ForecastRow } from "./forecast";
import { debtBalance, debtBalanceAfter, debtSlots, paymentsByDebt } from "./schedule";
import type { AppState, Debt, DebtPayment } from "./types";

export type Strategy = "snowball" | "avalanche" | "cashflow" | "custom";

export interface SimInput {
  strategy: Strategy;
  lumpSumSatang: Satang;
  extraMonthlySatang: Satang;
  reserveSatang: Satang;
  /** Debts the simulator may close. */
  candidateIds: string[];
  /** For the "custom" strategy. */
  customIds: string[];
  /** Early-payoff discounts the user has CONFIRMED with the lender. */
  discounts: Record<string, Satang>;
  currentMonth: MonthKey;
  horizonMonths?: number;
  /** Cap on cash flow search nodes; defaults to DEFAULT_NODE_BUDGET. */
  nodeBudget?: number;
}

export interface SimItem {
  debt: Debt;
  balanceSatang: Satang;
  discountSatang: Satang;
  costSatang: Satang;
  /** Installment that disappears from next month's burden. 0 for debts paid on behalf of someone else (the owner's real relief is nil: it is reimbursed). */
  reliefSatang: Satang;
}

/** Branch-and-bound gives up after this many nodes and returns the best set found so far. */
export const DEFAULT_NODE_BUDGET = 200_000;

/** The strategies the simulator offers, with the one-line hint shown under the picker. */
export const STRATEGIES: { id: Strategy; label: string; hint: string }[] = [
  { id: "snowball", label: "Debt Snowball", hint: "ปิดยอดน้อยก่อน" },
  { id: "avalanche", label: "Debt Avalanche", hint: "ปิดดอกเบี้ยสูงก่อน (ต้องกรอก APR)" },
  {
    id: "cashflow",
    label: "Cash Flow Optimization",
    hint: `ลดค่างวดต่อเดือนให้มากที่สุดภายใต้งบ (แม่นยำเต็มที่ภายในงบการค้นหา ${DEFAULT_NODE_BUDGET.toLocaleString("en-US")} โหนด ถ้าเกินจะแสดงคำเตือนว่าผลอาจไม่ใช่ชุดที่ดีที่สุด)`,
  },
  { id: "custom", label: "Custom", hint: "เลือกเอง" },
];

export interface SimResult {
  strategy: Strategy;
  error: string | null;
  /** Inputs that were rejected (e.g. a discount that equals or exceeds the balance). Those debts are left out. */
  errors: string[];
  /** True when the cash flow search hit its node cap, so the chosen set may not be the optimum. */
  approximate: boolean;
  warnings: string[];
  budgetSatang: Satang;
  items: SimItem[];
  costSatang: Satang;
  closedCount: number;
  monthlyReliefSatang: Satang;
  cashLeftSatang: Satang;
  debtFreeMonth: MonthKey | null;
  baselineDebtFreeMonth: MonthKey | null;
  projectedSavingsSatang: Satang;
  baselineSavingsSatang: Satang;
  /** Only the discounts the user confirmed. null = no confirmed data → never assume savings. */
  interestSavedSatang: Satang | null;
  rows: ForecastRow[];
  baselineRows: ForecastRow[];
}

/** A discount must leave something to pay: discount >= balance would make the debt free to close. */
function toItem(
  state: AppState,
  debt: Debt,
  discounts: Record<string, Satang>,
  currentMonth: MonthKey,
): { item: SimItem } | { error: string } {
  const balance = debtBalance(debt, state.payments);
  const discount = Math.max(0, discounts[debt.id] ?? 0);
  if (discount >= balance && discount > 0) {
    return {
      error: `ส่วนลดของ ${debt.name} (${formatTHB(discount)}) เท่ากับหรือมากกว่ายอดคงเหลือ (${formatTHB(balance)}) จึงไม่นำรายการนี้มาคำนวณ`,
    };
  }
  const next = addMonths(currentMonth, 1);
  const relief = debt.paidOnBehalf ? 0 : debtSlots(debt, state.payments).find((sl) => sl.month === next && sl.status === "unpaid")?.amountSatang ?? 0;
  return { item: { debt, balanceSatang: balance, discountSatang: discount, costSatang: balance - discount, reliefSatang: relief } };
}

function greedyByOrder(sorted: SimItem[], budget: Satang): SimItem[] {
  const picked: SimItem[] = [];
  let left = budget;
  for (const it of sorted) {
    if (it.costSatang > left) break; // strategy order is strict: stop at the first debt that no longer fits
    picked.push(it);
    left -= it.costSatang;
  }
  return picked;
}

interface Score { relief: number; cost: number; n: number }
/** More relief wins, then lower cost, then more debts closed. */
const better = (a: Score, b: Score): boolean =>
  a.relief !== b.relief ? a.relief > b.relief : a.cost !== b.cost ? a.cost < b.cost : a.n > b.n;

export interface CashFlowSolution { items: SimItem[]; approximate: boolean }

const EXHAUSTIVE_MAX = 20;
let lastExhaustive: { key: string; picked: number[] } | null = null;

/** Depth-first over every subset that fits the budget. Independent of the branch-and-bound bound logic. */
function exhaustiveCashFlow(usable: SimItem[], budget: Satang): SimItem[] {
  const key = `${budget}|${usable.map((u) => `${u.costSatang}:${u.reliefSatang}`).join(",")}`;
  if (lastExhaustive?.key === key) return lastExhaustive.picked.map((i) => usable[i]);

  let best = { relief: 0, cost: 0, n: 0 };
  let bestPick: number[] = [];
  const chosen: number[] = [];
  const visit = (i: number, relief: number, cost: number) => {
    if (better({ relief, cost, n: chosen.length }, best)) {
      best = { relief, cost, n: chosen.length };
      bestPick = [...chosen];
    }
    for (let k = i; k < usable.length; k++) {
      if (cost + usable[k].costSatang > budget) continue;
      chosen.push(k);
      visit(k + 1, relief + usable[k].reliefSatang, cost + usable[k].costSatang);
      chosen.pop();
    }
  };
  visit(0, 0, 0);
  lastExhaustive = { key, picked: bestPick };
  return bestPick.map((i) => usable[i]);
}

/** Maximise monthly relief within the budget. Exhaustive for up to 20 items, exact branch-and-bound otherwise. */
export function solveCashFlow(items: SimItem[], budget: Satang, nodeBudget = DEFAULT_NODE_BUDGET): CashFlowSolution {
  const usable = items.filter((i) => i.costSatang > 0 && i.costSatang <= budget);
  if (usable.length <= EXHAUSTIVE_MAX) return { items: exhaustiveCashFlow(usable, budget), approximate: false };
  return solveBranchAndBound(usable, budget, nodeBudget);
}

export function optimizeCashFlow(items: SimItem[], budget: Satang): SimItem[] {
  return solveCashFlow(items, budget).items;
}

/** floor(a * b / c) without float error, for integer a, b >= 0 and c > 0. */
function mulDivFloor(a: number, b: number, c: number): number {
  return Number((BigInt(a) * BigInt(b)) / BigInt(c));
}

/** Best relief per cost first, compared by integer cross-multiplication (no division, no float). */
function byDensityDesc(a: SimItem, b: SimItem): number {
  const diff = BigInt(b.reliefSatang) * BigInt(a.costSatang) - BigInt(a.reliefSatang) * BigInt(b.costSatang);
  return diff > BigInt(0) ? 1 : diff < BigInt(0) ? -1 : 0;
}

/** Exact 0/1 knapsack in satang: depth-first with a fractional relief upper bound and a node cap. */
export function solveBranchAndBound(usable: SimItem[], budget: Satang, nodeBudget = DEFAULT_NODE_BUDGET): CashFlowSolution {
  const items = [...usable].sort(byDensityDesc);
  let best = { relief: 0, cost: 0, n: 0 };
  let bestPick: boolean[] = items.map(() => false);
  const pick: boolean[] = items.map(() => false);
  let nodes = 0;
  let approximate = false;

  const upperBound = (from: number, relief: number, room: Satang): number => {
    let bound = relief;
    let left = room;
    for (let i = from; i < items.length; i++) {
      if (items[i].costSatang <= left) {
        bound += items[i].reliefSatang;
        left -= items[i].costSatang;
      } else {
        return bound + mulDivFloor(left, items[i].reliefSatang, items[i].costSatang);
      }
    }
    return bound;
  };

  const visit = (i: number, relief: number, cost: number, n: number) => {
    if (approximate) return;
    if (++nodes > nodeBudget) {
      approximate = true;
      return;
    }
    if (better({ relief, cost, n }, best)) {
      best = { relief, cost, n };
      bestPick = [...pick];
    }
    if (i >= items.length || upperBound(i, relief, budget - cost) < best.relief) return;
    const it = items[i];
    if (cost + it.costSatang <= budget) {
      pick[i] = true;
      visit(i + 1, relief + it.reliefSatang, cost + it.costSatang, n + 1);
      pick[i] = false;
    }
    visit(i + 1, relief, cost, n);
  };
  visit(0, 0, 0, 0);
  return { items: items.filter((_, i) => bestPick[i]), approximate };
}

export function branchAndBoundCashFlow(usable: SimItem[], budget: Satang): SimItem[] {
  return solveBranchAndBound(usable, budget).items;
}

export interface Selection { items: SimItem[]; error: string | null; errors: string[]; approximate: boolean }

export function selectDebts(state: AppState, input: SimInput, budget: Satang): Selection {
  const errors: string[] = [];
  const candidates: SimItem[] = [];
  for (const d of state.debts) {
    if (!input.candidateIds.includes(d.id) || debtBalance(d, state.payments) <= 0) continue;
    const r = toItem(state, d, input.discounts, input.currentMonth);
    if ("error" in r) errors.push(r.error);
    else candidates.push(r.item);
  }
  const done = (items: SimItem[], approximate = false): Selection => ({ items, error: null, errors, approximate });

  switch (input.strategy) {
    case "snowball":
      return done(greedyByOrder([...candidates].sort((a, b) => a.costSatang - b.costSatang), budget));
    case "avalanche": {
      if (!candidates.some((c) => c.debt.aprPercent !== null)) {
        return {
          items: [],
          error: "Avalanche ต้องมี APR ของหนี้ — กรอก APR ในหน้า 'หนี้สิน' (ระบบไม่สมมติอัตราดอกเบี้ยให้)",
          errors,
          approximate: false,
        };
      }
      const sorted = [...candidates].sort(
        (a, b) => (b.debt.aprPercent ?? -1) - (a.debt.aprPercent ?? -1) || a.costSatang - b.costSatang,
      );
      return done(greedyByOrder(sorted, budget));
    }
    case "cashflow": {
      // Debts paid on behalf are reimbursed, so closing one relieves the owner of nothing: never pick them as "best relief".
      const solved = solveCashFlow(candidates.filter((c) => !c.debt.paidOnBehalf), budget, input.nodeBudget);
      return done(solved.items, solved.approximate);
    }
    case "custom":
      return done(candidates.filter((c) => input.customIds.includes(c.debt.id)));
  }
}

/** Larger monthlyPayment / balance first, by integer cross-multiplication. */
function byPaymentShareDesc(paymentA: number, balanceA: number, paymentB: number, balanceB: number): number {
  const diff = BigInt(paymentB) * BigInt(balanceA) - BigInt(paymentA) * BigInt(balanceB);
  return diff > BigInt(0) ? 1 : diff < BigInt(0) ? -1 : 0;
}

/** Spreads the monthly extra over remaining debts (largest relief per baht first). */
function withExtraPayments(state: AppState, extra: Satang, from: MonthKey, months: number): AppState {
  if (extra <= 0) return state;
  const payments: DebtPayment[] = [...state.payments];
  const byDebt = paymentsByDebt(payments);
  for (let k = 0; k < months; k++) {
    const month = addMonths(from, k);
    let left = extra;
    const order = state.debts
      .filter((d) => d.shortTerm && d.allowPartial && !d.paidOnBehalf)
      .map((d) => ({ d, bal: debtBalanceAfter(d, byDebt.get(d.id) ?? [], month) }))
      .filter((x) => x.bal > 0)
      .sort((a, b) => byPaymentShareDesc(a.d.monthlyPaymentSatang, a.bal, b.d.monthlyPaymentSatang, b.bal));
    for (const { d, bal } of order) {
      if (left <= 0) break;
      const amt = Math.min(left, bal);
      const extraPayment: DebtPayment = {
        id: `extra-${d.id}-${month}`,
        debtId: d.id,
        month,
        kind: "partial",
        amountSatang: amt,
        discountSatang: 0,
        paidAt: `${month}-01T00:00`,
        note: "simulator extra",
        voidedAt: null,
        source: "web",
      };
      payments.push(extraPayment);
      byDebt.set(d.id, [...(byDebt.get(d.id) ?? []), extraPayment]);
      left -= amt;
    }
    if (left === extra) break; // nothing left to pay
  }
  return { ...state, payments };
}

function debtFreeFrom(rows: ForecastRow[]): MonthKey | null {
  return rows.find((r) => r.debtBalance === 0)?.month ?? null;
}

export function runSimulation(state: AppState, input: SimInput): SimResult {
  const horizon = input.horizonMonths ?? 36;
  const lumpSum = Math.max(0, input.lumpSumSatang);
  const reserve = Math.max(0, input.reserveSatang);
  const extraMonthly = Math.max(0, input.extraMonthlySatang);
  const budget = Math.max(0, lumpSum - reserve);
  const { items, error, errors, approximate } = selectDebts(state, input, budget);
  const warnings: string[] = [];
  const cost = sumSatang(items.map((i) => i.costSatang));

  const forecastOpts = { startMonth: input.currentMonth, months: horizon, currentMonth: input.currentMonth };
  const baselineRows = buildForecast(state, forecastOpts);

  if (cost > budget) warnings.push("ยอดปิดหนี้เกินเงินก้อนหลังหักเงินสำรองขั้นต่ำ");
  if (lumpSum - cost < reserve) {
    warnings.push("การปิดหนี้ทำให้เงินสดคงเหลือต่ำกว่าเงินสำรองขั้นต่ำที่ตั้งไว้");
  }
  if (approximate) warnings.push("ตัวเลือกมากเกินไป ระบบหยุดค้นหาก่อนครบ ผลลัพธ์อาจไม่ใช่ชุดที่ดีที่สุด");
  if (input.strategy === "cashflow" && items.length === 0 && !error && errors.length === 0) {
    warnings.push("ไม่มีชุดหนี้ที่ปิดได้ภายใต้งบนี้");
  }

  const scenario = {
    ...EMPTY_SCENARIO(input.currentMonth),
    payoffDebtIds: items.map((i) => i.debt.id),
    payoffDiscounts: Object.fromEntries(items.map((i) => [i.debt.id, i.discountSatang])),
  };
  const afterPayoff = applyScenario(state, scenario);
  const finalState = withExtraPayments(afterPayoff, extraMonthly, input.currentMonth, horizon);
  const rows = buildForecast(finalState, forecastOpts);

  const last = rows[rows.length - 1];
  const baseLast = baselineRows[baselineRows.length - 1];
  // A discount on a debt paid on behalf benefits whoever reimburses it, not the owner.
  const discounts = sumSatang(items.filter((i) => !i.debt.paidOnBehalf).map((i) => i.discountSatang));
  // A payoff of a debt paid on behalf is reimbursed in the same month, so it never touched the owner's savings: nothing to add back.
  const ownCost = sumSatang(items.filter((i) => !i.debt.paidOnBehalf).map((i) => i.costSatang));

  return {
    strategy: input.strategy,
    error,
    errors,
    approximate,
    warnings,
    budgetSatang: budget,
    items,
    costSatang: cost,
    closedCount: items.length,
    monthlyReliefSatang: sumSatang(items.map((i) => i.reliefSatang)),
    cashLeftSatang: lumpSum - cost,
    debtFreeMonth: debtFreeFrom(rows),
    baselineDebtFreeMonth: debtFreeFrom(baselineRows),
    // The lump sum is separate cash, so its payoff outflow is added back to the savings projection.
    projectedSavingsSatang: last.savings + ownCost,
    baselineSavingsSatang: baseLast.savings,
    interestSavedSatang: discounts > 0 ? discounts : null,
    rows,
    baselineRows,
  };
}
