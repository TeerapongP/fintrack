export type SelectAllState = "none" | "some" | "all";

export function retainVisible(selected: ReadonlySet<string>, visibleIds: readonly string[]): ReadonlySet<string> {
  const visible = new Set(visibleIds);
  for (const id of selected) {
    if (!visible.has(id)) return new Set([...selected].filter((x) => visible.has(x)));
  }
  return selected;
}

export function selectAllState(selected: ReadonlySet<string>, visibleIds: readonly string[]): SelectAllState {
  const count = visibleIds.filter((id) => selected.has(id)).length;
  if (count === 0) return "none";
  return count === visibleIds.length ? "all" : "some";
}

export function toggleAll(selected: ReadonlySet<string>, visibleIds: readonly string[]): ReadonlySet<string> {
  return selectAllState(selected, visibleIds) === "all" ? new Set() : new Set(visibleIds);
}

export function toggleOne(selected: ReadonlySet<string>, id: string, checked: boolean): ReadonlySet<string> {
  const next = new Set(selected);
  if (checked) next.add(id);
  else next.delete(id);
  return next;
}

export function selectRange(
  selected: ReadonlySet<string>, visibleIds: readonly string[], anchorId: string | null, id: string, checked: boolean,
): ReadonlySet<string> {
  const to = visibleIds.indexOf(id);
  const from = anchorId === null ? -1 : visibleIds.indexOf(anchorId);
  if (to === -1) return selected;
  if (from === -1) return toggleOne(selected, id, checked);
  const next = new Set(selected);
  for (const rangeId of visibleIds.slice(Math.min(from, to), Math.max(from, to) + 1)) {
    if (checked) next.add(rangeId);
    else next.delete(rangeId);
  }
  return next;
}

export const seriesIdOf = (rowId: string): string => rowId.split("@")[0];

export function seriesIdsOf(rowIds: Iterable<string>): string[] {
  return [...new Set([...rowIds].map(seriesIdOf))];
}

export interface SelectionSummary {
  rows: number;
  series: number;
  recurringSeries: number;
  netSatang: number;
  text: string;
}

export function describeSelection(
  rows: readonly { id: string; type: "income" | "expense"; amountSatang: number; recurrence: string }[],
): SelectionSummary {
  const recurringSeries = seriesIdsOf(rows.filter((r) => r.recurrence !== "none").map((r) => r.id)).length;
  const netSatang = rows.reduce((sum, r) => sum + (r.type === "income" ? r.amountSatang : -r.amountSatang), 0);
  const base = rows.length === 0 ? "" : `เลือกแล้ว ${rows.length} รายการ`;
  return {
    rows: rows.length,
    series: seriesIdsOf(rows.map((r) => r.id)).length,
    recurringSeries,
    netSatang,
    text: recurringSeries > 0 ? `${base} (${recurringSeries} ชุดที่ทำซ้ำ)` : base,
  };
}
