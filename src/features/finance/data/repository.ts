import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, TableName, TableRow } from "@/lib/supabase/database.types";
import type { AppState } from "../domain/types";
import { rowsToState, stateToRows, type Rows } from "./mappers";

export type Client = SupabaseClient<Database>;
export type ChildTable = Exclude<TableName, "user_settings" | "line_processed_messages" | "line_link_attempts">;

const CHUNK = 200;
const DELETE_CHUNK = 100;
const PAGE = 1000;
const MAX_PAGES = 100_000;
const UPSERT_ORDER: ChildTable[] = [
  "budget_items", "debts", "receivables", "goals", "assets", "transactions", "debt_payments", "receivable_repayments",
];
const DELETE_ORDER: ChildTable[] = [...UPSERT_ORDER].reverse();
const SERVER_OWNED = ["line_user_id", "line_link_code", "line_link_expires_at", "line_message_id"];

type DbError = { message: string; code?: string };
type WriteResult = { error: DbError | null; status?: number };
type PageResult = { data: Record<string, unknown>[] | null; error: DbError | null; status?: number };
type PageQuery = { order: (col: string) => PageQuery; in: (col: string, v: string[]) => PageQuery; range: (from: number, to: number) => PromiseLike<PageResult> };
type LooseTable = {
  upsert: (rows: unknown[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => PromiseLike<WriteResult> & {
    select: (cols: string) => PromiseLike<{ data: unknown[] | null; error: DbError | null }>;
  };
  delete: () => {
    eq: (col: string, v: string) => PromiseLike<WriteResult> & {
      in: (col: string, v: string[]) => PromiseLike<WriteResult>;
    };
  };
  select: (cols: string) => { eq: (col: string, v: string) => PageQuery };
  update: (values: Record<string, unknown>) => { eq: (col: string, v: string) => PromiseLike<WriteResult> };
};

const loose = (client: Client, table: TableName) => client.from(table) as unknown as LooseTable;

const LOAD_MESSAGE = "โหลดข้อมูลจากบัญชีไม่สำเร็จ";
export const LOAD_SESSION_EXPIRED_MESSAGE = `${LOAD_MESSAGE} เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่`;
const SAVE_MESSAGE = "บันทึกข้อมูลไม่สำเร็จ ระบบจะลองใหม่อัตโนมัติ";
export const SESSION_EXPIRED_MESSAGE =
  "เซสชันหมดอายุ ข้อมูลที่แก้ไขล่าสุดยังไม่ได้บันทึกขึ้นบัญชี การรีโหลดหรือเข้าสู่ระบบใหม่จะทำให้การแก้ไขที่ยังไม่บันทึกหายไป — เปิดหน้า ตั้งค่า > ส่งออก JSON เพื่อเก็บสำเนาข้อมูลบนหน้านี้ไว้ก่อน แล้วค่อยเข้าสู่ระบบใหม่";

export class RepositoryError extends Error {
  constructor(
    readonly action: string,
    readonly detail: string,
    readonly userMessage: string,
    readonly code?: string,
  ) {
    super(`${action}: ${detail}`);
    this.name = "RepositoryError";
  }
}

export function loadFailureMessage(error: unknown): string {
  if (error instanceof RepositoryError && error.code === HTTP_AUTH) return LOAD_SESSION_EXPIRED_MESSAGE;
  return userMessageOf(error, LOAD_MESSAGE);
}

export function userMessageOf(error: unknown, fallback: string): string {
  return error instanceof RepositoryError ? error.userMessage : fallback;
}

function check(error: DbError | null, action: string): void {
  if (error) {
    const userMessage = error.code === HTTP_AUTH ? SESSION_EXPIRED_MESSAGE : /^(load|read)\b/.test(action) ? LOAD_MESSAGE : SAVE_MESSAGE;
    throw new RepositoryError(action, error.message, userMessage, error.code);
  }
}

export type Disposition = "transient" | "row" | "table";

export const PARENT_REFUSED = "FT_PARENT_REFUSED";
export const HTTP_REFUSED = "FT_HTTP_4XX";
export const HTTP_AUTH = "FT_HTTP_AUTH";
export const CHILD_ELSEWHERE = "FT_CHILD_ELSEWHERE";

const HTTP_REFUSED_STATUS = new Set([400, 413, 414, 431]);
const HTTP_REFUSED_TEXT = /payload too large|request entity too large|uri too long|request header fields too large|bad request/i;

function withHttpCode(res: WriteResult): WriteResult {
  const { error, status } = res;
  if (!error || error.code) return res;
  if (status === 401 || status === 403) return { ...res, error: { ...error, code: HTTP_AUTH } };
  const refused = typeof status === "number" ? HTTP_REFUSED_STATUS.has(status) : HTTP_REFUSED_TEXT.test(error.message);
  return refused ? { ...res, error: { ...error, code: HTTP_REFUSED } } : res;
}

const PRIVILEGE_FOR_WHOLE_TABLE = /column|permission denied for (table|relation|schema|function)/i;

export function dispositionOf(error: DbError): Disposition {
  const code = error.code ?? "";
  if (code === PARENT_REFUSED || code === HTTP_REFUSED || code === CHILD_ELSEWHERE) return "row";
  if (code === "42501") return PRIVILEGE_FOR_WHOLE_TABLE.test(error.message) ? "table" : "row";
  if (/^(21|22|23|P0)/.test(code)) return "row";
  if (/^42/.test(code) || /^PGRST[12]\d\d$/.test(code)) return "table";
  return "transient";
}

export const isPermanentCode = (code: string | undefined): boolean => dispositionOf({ message: "", code }) !== "transient";

const STRUCTURE_REASON = "โครงสร้างฐานข้อมูลไม่ตรงกับแอป (ยังไม่ได้อัปเดตฐานข้อมูล) กรุณาแจ้งผู้ดูแลระบบ";

function reasonText(error: DbError): string {
  const { code } = error;
  if (code === PARENT_REFUSED) return "ข้ามรายการ เพราะรายการหลักถูกปฏิเสธ";
  if (code === HTTP_REFUSED) return "ข้อมูลใหญ่เกินไปหรือรูปแบบไม่ถูกต้อง";
  if (code === CHILD_ELSEWHERE) return "มีรายการที่ไม่ได้มาจากหน้านี้ผูกอยู่ (เช่น LINE หรืออุปกรณ์อื่น)";
  if (dispositionOf(error) === "table") return STRUCTURE_REASON;
  if (code === "42501") return "ไม่มีสิทธิ์บันทึกรายการนี้ (รหัสรายการอาจเป็นของบัญชีอื่น)";
  if (code === "23505") return "ซ้ำกับรายการที่มีอยู่แล้ว (เช่น รหัสหนี้หรือเดือนที่ชำระซ้ำ)";
  if (code === "23503") return "อ้างอิงรายการที่ไม่มีอยู่ (เช่น หนี้ที่ถูกลบหรือไม่ถูกบันทึก)";
  if (code === "23514") return "ไม่ผ่านเงื่อนไขของฐานข้อมูล (เช่น ยอดรับคืนรวมเกินยอดที่ให้ยืม)";
  if (code === "21000") return "มีรายการซ้ำกันในชุดที่บันทึก";
  if (code?.startsWith("22")) return "ตัวเลขหรือค่าที่กรอกอยู่นอกช่วงที่ฐานข้อมูลรับได้";
  return "ข้อมูลไม่ครบหรือไม่ผ่านเงื่อนไขของฐานข้อมูล";
}

function stripServerOwned(row: object): Record<string, unknown> {
  const copy = { ...row } as Record<string, unknown>;
  for (const col of SERVER_OWNED) delete copy[col];
  return copy;
}

async function fetchAll<T extends ChildTable>(
  client: Client, table: T, userId: string, orderBy: string[] = [],
): Promise<TableRow<T>[]> {
  const rows: Record<string, unknown>[] = [];
  let from = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    let query = loose(client, table).select("*").eq("user_id", userId);
    for (const column of [...orderBy, "id"]) query = query.order(column);
    const res = await query.range(from, from + PAGE - 1);
    check(withHttpCode(res).error, `read ${table}`);
    const got = res.data ?? [];
    if (got.length === 0) return rows as unknown as TableRow<T>[];
    rows.push(...got);
    from += got.length;
  }
  throw new RepositoryError(`read ${table}`, "paging did not terminate", LOAD_MESSAGE);
}

const MISSING_TABLE_CODES = new Set(["PGRST205", "42P01"]);

async function fetchAllIfPresent<T extends ChildTable>(
  client: Client, table: T, userId: string, orderBy: string[] = [],
): Promise<TableRow<T>[]> {
  try {
    return await fetchAll(client, table, userId, orderBy);
  } catch (e) {
    if (e instanceof RepositoryError && MISSING_TABLE_CODES.has(e.code ?? "")) {
      console.error(`fintrack: ${table} table is missing, loading it as empty`);
      return [];
    }
    throw e;
  }
}

const TEMP_CODE_SUFFIX = /~[0-9a-f-]{36}$/i;

const isTempCode = (row: { id: string; code: string }): boolean =>
  TEMP_CODE_SUFFIX.test(row.code) && row.code.endsWith(`~${row.id}`);

async function healTempCodes(client: Client, debts: TableRow<"debts">[], notes: string[]): Promise<TableRow<"debts">[]> {
  const dirty = debts.filter(isTempCode);
  if (dirty.length === 0) return debts;
  const taken = new Set(debts.filter((d) => !isTempCode(d)).map((d) => d.code));
  const healed = new Map<string, TableRow<"debts">>();
  for (const row of dirty) {
    const finalCode = row.code.slice(0, row.code.length - row.id.length - 1);
    if (finalCode === "" || taken.has(finalCode)) {
      notes.push(`รหัสหนี้ "${finalCode}" ถูกใช้โดยรายการอื่นแล้ว หนี้ "${row.name}" จึงยังมีรหัสชั่วคราว กรุณาแก้รหัสหนี้ด้วยตนเอง`);
      continue;
    }
    const res = await loose(client, "debts").update({ code: finalCode }).eq("id", row.id);
    if (res.error) {
      console.error("fintrack: temp debt code repair failed", res.error.code ?? "unknown");
      notes.push(`ยังคืนรหัสหนี้ "${finalCode}" ไม่สำเร็จ ระบบจะลองใหม่เมื่อเปิดหน้าครั้งถัดไป`);
      continue;
    }
    taken.add(finalCode);
    healed.set(row.id, { ...row, code: finalCode });
  }
  return debts.map((d) => healed.get(d.id) ?? d);
}

export async function loadState(client: Client, userId: string, notes: string[] = []): Promise<AppState | null> {
  const [settings, budget, debtRows, payments, transactions, goals, receivables, repayments, assets] = await Promise.all([
    client.from("user_settings").select("*").eq("user_id", userId).maybeSingle(),
    fetchAll(client, "budget_items", userId),
    fetchAll(client, "debts", userId, ["created_at", "code"]),
    fetchAll(client, "debt_payments", userId, ["paid_at"]),
    fetchAll(client, "transactions", userId, ["occurred_at"]),
    fetchAll(client, "goals", userId, ["sort_order"]),
    fetchAll(client, "receivables", userId, ["created_at"]),
    fetchAll(client, "receivable_repayments", userId, ["received_on"]),
    fetchAllIfPresent(client, "assets", userId, ["created_at"]),
  ]);
  check(withHttpCode(settings).error, "load user_settings");
  const debts = await healTempCodes(client, debtRows, notes);

  const rows: Rows = {
    settings: settings.data,
    budget_items: budget,
    debts,
    debt_payments: payments,
    transactions,
    goals,
    receivables,
    receivable_repayments: repayments,
    assets,
  };
  return rowsToState(rows);
}

export async function createSettingsIfMissing(client: Client, userId: string, state: AppState): Promise<boolean> {
  const row = stateToRows(state, userId).settings;
  if (!row) return false;
  const res = await loose(client, "user_settings")
    .upsert([stripServerOwned(row)], { onConflict: "user_id", ignoreDuplicates: true })
    .select("user_id");
  check(res.error, "create user_settings");
  return (res.data?.length ?? 0) > 0;
}

type SavedTable = ChildTable | "user_settings";

export interface SaveFailure {
  table: SavedTable;
  op: "upsert" | "delete";
  id: string | null;
  label: string;
  detail: string;
  code?: string;
  parent?: { table: "debts" | "receivables"; id: string };
}

const STATE_KEY = {
  budget_items: "budgetItems",
  debts: "debts",
  receivables: "receivables",
  goals: "goals",
  transactions: "transactions",
  debt_payments: "payments",
  receivable_repayments: "receivableRepayments",
  assets: "assets",
} as const satisfies Record<ChildTable, keyof AppState>;

function describeRow(table: SavedTable, row: Record<string, unknown> | undefined, id: string | null): string {
  const text = (key: string) => String(row?.[key] ?? "");
  switch (table) {
    case "user_settings": return "การตั้งค่าหลัก";
    case "debts": return `หนี้ "${text("code") || id}"`;
    case "debt_payments": return `การชำระหนี้เดือน ${text("month")}`;
    case "transactions": return `รายการรายรับ-รายจ่ายวันที่ ${text("occurred_at").slice(0, 10)}`;
    case "budget_items": return `งบประมาณ "${text("name")}"`;
    case "goals": return `เป้าหมาย "${text("name")}"`;
    case "receivables": return `ลูกหนี้ "${text("person")}"`;
    case "receivable_repayments": return `การรับคืนวันที่ ${text("received_on")}`;
    case "assets": return `สินทรัพย์ "${text("name")}"`;
  }
}

export function stateAfterPartialSave(before: AppState, after: AppState, failures: SaveFailure[]): AppState {
  let result: AppState = after;
  for (const failure of failures) {
    if (failure.table === "user_settings") {
      result = { ...result, settings: before.settings };
      continue;
    }
    if (failure.id === null) continue;
    const key = STATE_KEY[failure.table];
    const current = result[key] as { id: string }[];
    const previous = (before[key] as { id: string }[]).find((row) => row.id === failure.id);
    const without = current.filter((row) => row.id !== failure.id);
    result = { ...result, [key]: previous ? [...without, previous] : without };
  }
  return result;
}

export function describeSaveFailures(failures: SaveFailure[]): string {
  const errorOf = (f: SaveFailure): DbError => ({ message: f.detail, code: f.code });
  const describe = (list: SaveFailure[]) => {
    const shown = list.slice(0, 3).map((f) => f.label).join(", ");
    const more = list.length > 3 ? ` และอีก ${list.length - 3} รายการ` : "";
    const reasons = [...new Set(list.map((f) => reasonText(errorOf(f))))].join(" / ");
    return { shown: `${shown}${more}`, reasons };
  };
  const kept = failures.filter((f) => f.code === CHILD_ELSEWHERE);
  const deletes = failures.filter((f) => f.op === "delete" && f.code !== CHILD_ELSEWHERE);
  const others = failures.filter((f) => f.op !== "delete");
  const parts: string[] = [];
  if (kept.length > 0) {
    const shown = kept.slice(0, 3).map((f) => f.label).join(", ");
    const more = kept.length > 3 ? ` และอีก ${kept.length - 3} รายการ` : "";
    const what = kept.every((f) => f.table === "receivables") ? "รายการรับคืน" : kept.every((f) => f.table === "debts") ? "รายการชำระ" : "รายการชำระหรือรับคืน";
    parts.push(`ข้ามการลบ ${shown}${more} เพราะมี${what}ที่ไม่ได้มาจากหน้านี้ผูกอยู่ (เช่น LINE หรืออุปกรณ์อื่น) หรือบันทึกก่อนหน้ายังไม่ยืนยัน — โหลดหน้าใหม่แล้วลองอีกครั้ง รายการนี้ยังอยู่บนบัญชี กด "กู้คืนรายการ" เพื่อแสดงรายการนี้อีกครั้ง`);
  }
  if (others.length > 0) {
    const { shown, reasons } = describe(others);
    const fixable = others.every((f) => dispositionOf(errorOf(f)) !== "table");
    parts.push(`บันทึกไม่สำเร็จ: ${shown} ${reasons}${fixable ? " กรุณาแก้ไขหรือลบรายการนี้" : ""}`);
  }
  if (deletes.length > 0) {
    const { shown, reasons } = describe(deletes);
    parts.push(`ลบไม่สำเร็จ: ${shown} ${reasons} รายการนี้ยังอยู่บนบัญชีและจะกลับมาเมื่อโหลดหน้าใหม่ กด "กู้คืนรายการ" เพื่อแสดงรายการนี้อีกครั้ง`);
  }
  return `${parts.join(" ")} ข้อมูลส่วนอื่นบันทึกแล้ว`;
}

export function restoreRefusedRow(current: AppState, cloud: AppState, failure: SaveFailure): AppState {
  if (failure.op !== "delete" || failure.table === "user_settings" || failure.id === null) return current;
  const key = STATE_KEY[failure.table];
  const rows = current[key] as { id: string }[];
  if (rows.some((row) => row.id === failure.id)) return current;
  const original = (cloud[key] as { id: string }[]).find((row) => row.id === failure.id);
  if (!original) return current;
  const parentId =
    failure.table === "debt_payments" ? (original as { debtId?: string }).debtId
    : failure.table === "receivable_repayments" ? (original as { receivableId?: string }).receivableId
    : undefined;
  if (parentId !== undefined) {
    const parents = (failure.table === "debt_payments" ? current.debts : current.receivables) as { id: string }[];
    if (!parents.some((parent) => parent.id === parentId)) return current;
  }
  return { ...current, [key]: [...rows, original] };
}

export function failureRowJson(state: AppState, failure: SaveFailure): string | null {
  if (failure.table === "user_settings") return JSON.stringify(state.settings);
  if (failure.id === null) return null;
  const row = (state[STATE_KEY[failure.table]] as { id: string }[]).find((r) => r.id === failure.id);
  return row ? JSON.stringify(row) : null;
}

export class SaveFailedError extends RepositoryError {
  constructor(readonly failures: SaveFailure[], readonly saved: AppState | null, readonly written: number) {
    super("save", `${failures.length} rows refused (${[...new Set(failures.map((f) => f.code ?? "none"))].join(",")})`, describeSaveFailures(failures));
    this.name = "SaveFailedError";
  }
}

const chunksOf = <T,>(items: T[], size = CHUNK): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

const MAX_UNBLOCK_ROUNDS = 2;

async function writeTable<T>(
  items: T[],
  write: (batch: T[]) => PromiseLike<WriteResult>,
  onRefused: (item: T, error: DbError) => void,
  action: string,
  onStuck?: (blocked: T[]) => Promise<boolean>,
  chunkSize = CHUNK,
): Promise<number> {
  const send = async (batch: T[]) => withHttpCode(await write(batch));
  let written = 0;
  let queue = items;
  let unblockRounds = 0;
  for (;;) {
    const blocked: { item: T; error: DbError }[] = [];
    let progressed = false;
    const settle = (item: T, error: DbError) => {
      if (dispositionOf(error) === "transient") check(error, action);
      else if (error.code === "23505") blocked.push({ item, error });
      else onRefused(item, error);
    };
    for (const chunk of chunksOf(queue, chunkSize)) {
      const res = await send(chunk);
      if (!res.error) {
        written += chunk.length;
        progressed = true;
        continue;
      }
      if (chunk.length === 1 || dispositionOf(res.error) === "table") {
        for (const item of chunk) settle(item, res.error);
        continue;
      }
      if (dispositionOf(res.error) === "transient") check(res.error, action);
      for (const item of chunk) {
        const one = await send([item]);
        if (one.error) {
          settle(item, one.error);
        } else {
          written += 1;
          progressed = true;
        }
      }
    }
    if (blocked.length === 0) return written;
    queue = blocked.map((b) => b.item);
    if (progressed) continue;
    if (onStuck && unblockRounds < MAX_UNBLOCK_ROUNDS && (await onStuck(queue))) {
      unblockRounds += 1;
      continue;
    }
    for (const b of blocked) onRefused(b.item, b.error);
    return written;
  }
}

export type KnownIds = Record<ChildTable, Set<string>>;

export const emptyKnownIds = (): KnownIds => ({
  budget_items: new Set(), debts: new Set(), receivables: new Set(), goals: new Set(),
  transactions: new Set(), debt_payments: new Set(), receivable_repayments: new Set(), assets: new Set(),
});

export function withIdsOf(known: KnownIds, state: AppState): KnownIds {
  const result = emptyKnownIds();
  for (const table of UPSERT_ORDER) {
    for (const id of known[table]) result[table].add(id);
    for (const row of state[STATE_KEY[table]] as { id: string }[]) result[table].add(row.id);
  }
  return result;
}

export const knownIdsOf = (state: AppState): KnownIds => withIdsOf(emptyKnownIds(), state);

async function parentsWithUnseenChildren(
  client: Client, userId: string, child: ChildTable, column: string, parentIds: string[], seen: Set<string>,
): Promise<Set<string>> {
  const seenLower = new Set([...seen].map((id) => id.toLowerCase()));
  const held = new Set<string>();
  for (const chunk of chunksOf(parentIds, DELETE_CHUNK)) {
    let from = 0;
    let finished = false;
    for (let page = 0; page < MAX_PAGES && !finished; page += 1) {
      const res = await loose(client, child).select(`id,${column}`).eq("user_id", userId).in(column, chunk).order("id").range(from, from + PAGE - 1);
      check(withHttpCode(res).error, `check ${child}`);
      const got = res.data ?? [];
      for (const row of got) if (!seenLower.has(String(row.id).toLowerCase())) held.add(String(row[column]).toLowerCase());
      from += got.length;
      finished = got.length === 0;
    }
    if (!finished) throw new RepositoryError(`check ${child}`, "paging did not terminate", SAVE_MESSAGE);
  }
  return held;
}

const dedupeById = (rows: Record<string, unknown>[]): Record<string, unknown>[] => [
  ...new Map(rows.map((row) => [String(row.id), row])).values(),
];

function mergeAgainstCloud(cloud: AppState, confirmed: AppState | null, target: AppState, known: KnownIds, userId: string): AppState {
  const mine = stateToRows(target, userId);
  const last = confirmed ? stateToRows(confirmed, userId) : null;
  const jsonById = (rows: unknown[] | undefined) => new Map((rows as { id: string }[] | undefined ?? []).map((r) => [r.id, JSON.stringify(r)]));
  const merged: Record<string, unknown> = { ...target };
  for (const table of UPSERT_ORDER) {
    const key = STATE_KEY[table];
    const confirmedJson = jsonById(last?.[table]);
    const targetJson = jsonById(mine[table]);
    const cloudById = new Map((cloud[key] as { id: string }[]).map((r) => [r.id, r]));
    const targetRows = target[key] as { id: string }[];
    const targetIds = new Set(targetRows.map((r) => r.id));
    const rows: { id: string }[] = [];
    for (const row of targetRows) {
      if (confirmedJson.get(row.id) === targetJson.get(row.id)) rows.push(row);
      else {
        const theirs = cloudById.get(row.id);
        if (theirs) rows.push(theirs);
      }
    }
    for (const id of known[table]) {
      const theirs = cloudById.get(id);
      if (!targetIds.has(id) && theirs) rows.push(theirs);
    }
    merged[key] = rows;
  }
  const blank = (settings: object) => JSON.stringify({ ...settings, updated_at: "" });
  const settingsChanged = !last?.settings || !mine.settings || blank(last.settings) !== blank(mine.settings);
  merged.settings = settingsChanged ? cloud.settings : target.settings;
  return merged as unknown as AppState;
}

export async function saveState(
  client: Client,
  userId: string,
  before: AppState | null,
  after: AppState,
  known?: KnownIds,
  confirmed?: AppState | null,
): Promise<void> {
  if (before === null && known && confirmed !== undefined) {
    const cloud = await loadState(client, userId);
    if (cloud) return saveState(client, userId, mergeAgainstCloud(cloud, confirmed, after, known, userId), after);
  }
  const next = stateToRows(after, userId);
  const prev = before ? stateToRows(before, userId) : null;
  const failures: SaveFailure[] = [];
  let written = 0;
  const refusal = (table: SavedTable, op: SaveFailure["op"], id: string | null, row: Record<string, unknown> | undefined) =>
    (_item: unknown, error: DbError) =>
      failures.push({ table, op, id, label: describeRow(table, row, id), detail: error.message, code: error.code });

  const settingsChanged =
    !prev?.settings ||
    !next.settings ||
    JSON.stringify({ ...prev.settings, updated_at: "" }) !== JSON.stringify({ ...next.settings, updated_at: "" });
  if (settingsChanged && next.settings) {
    written += await writeTable(
      [next.settings],
      (batch) => loose(client, "user_settings").upsert(batch.map(stripServerOwned), { onConflict: "user_id" }),
      refusal("user_settings", "upsert", null, undefined),
      "save user_settings",
    );
  }

  const changedRows = new Map<ChildTable, Record<string, unknown>[]>();
  const removedIds = new Map<ChildTable, string[]>();
  for (const table of UPSERT_ORDER) {
    const nextRows = next[table] as { id: string }[];
    const nextIds = new Set(nextRows.map((r) => r.id));
    if (prev) {
      const prevById = new Map((prev[table] as { id: string }[]).map((r) => [r.id, JSON.stringify(r)]));
      changedRows.set(
        table,
        dedupeById(nextRows.filter((r) => prevById.get(r.id) !== JSON.stringify(r)).map(stripServerOwned)),
      );
      removedIds.set(table, [...prevById.keys()].filter((id) => !nextIds.has(id)));
    } else {
      changedRows.set(table, dedupeById(nextRows.map(stripServerOwned)));
      removedIds.set(table, known ? [...known[table]].filter((id) => !nextIds.has(id)) : []);
    }
  }

  const labelSource = (table: ChildTable, id: string): Record<string, unknown> | undefined =>
    ((next[table] as { id: string }[]).find((r) => r.id === id) ??
      (prev?.[table] as { id: string }[] | undefined)?.find((r) => r.id === id)) as Record<string, unknown> | undefined;

  const childFilters = [
    { parent: "debts", child: "debt_payments", column: "debt_id" },
    { parent: "receivables", child: "receivable_repayments", column: "receivable_id" },
  ] as const;
  for (const { parent, child, column } of childFilters) {
    const doomed = removedIds.get(parent) ?? [];
    if (doomed.length === 0) continue;
    const seen = new Set<string>([
      ...(prev ? (prev[child] as { id: string }[]).map((r) => r.id) : known ? [...known[child]] : []),
      ...(next[child] as { id: string }[]).map((r) => r.id),
    ]);
    const held = await parentsWithUnseenChildren(client, userId, child, column, doomed, seen);
    if (held.size === 0) continue;
    removedIds.set(parent, doomed.filter((id) => !held.has(id.toLowerCase())));
    const heldChildren = new Set(
      (prev?.[child] as Record<string, unknown>[] | undefined)
        ?.filter((row) => held.has(String(row[column]).toLowerCase()))
        .map((row) => String(row.id)),
    );
    removedIds.set(child, (removedIds.get(child) ?? []).filter((id) => !heldChildren.has(id)));
    for (const id of doomed.filter((doomedId) => held.has(doomedId.toLowerCase()))) {
      failures.push({
        table: parent, op: "delete", id, label: describeRow(parent, labelSource(parent, id), id),
        detail: "rows created elsewhere hang on this row", code: CHILD_ELSEWHERE,
      });
    }
  }

  for (const table of DELETE_ORDER) {
    written += await writeTable(
      removedIds.get(table) ?? [],
      (ids) => loose(client, table).delete().eq("user_id", userId).in("id", ids),
      (id, error) => refusal(table, "delete", id, labelSource(table, id))(id, error),
      `delete ${table}`,
      undefined,
      DELETE_CHUNK,
    );
  }

  const missingParents = (parent: "debts" | "receivables"): Set<string> =>
    new Set(
      failures
        .filter((f) => f.table === parent && f.op === "upsert" && f.id !== null)
        .map((f) => f.id as string)
        .filter((id) => !(prev?.[parent] as { id: string }[] | undefined)?.some((r) => r.id === id)),
    );
  const PARENT_COLUMN = { debt_payments: ["debts", "debt_id"], receivable_repayments: ["receivables", "receivable_id"] } as const;

  for (const table of UPSERT_ORDER) {
    let rows = changedRows.get(table) ?? [];
    if (table === "debts") {
      written += await upsertDebts(client, userId, prev?.debts ?? null, rows, failures);
      continue;
    }
    if (table === "debt_payments" || table === "receivable_repayments") {
      const [parent, column] = PARENT_COLUMN[table];
      const missing = missingParents(parent);
      if (missing.size > 0) {
        const skipped = rows.filter((row) => missing.has(String(row[column])));
        for (const row of skipped) {
          failures.push({
            table, op: "upsert", id: String(row.id), label: describeRow(table, row, String(row.id)),
            detail: "parent row was refused in this save", code: PARENT_REFUSED,
            parent: { table: parent, id: String(row[column]) },
          });
        }
        rows = rows.filter((row) => !missing.has(String(row[column])));
      }
      rows = [...rows].sort((a, b) => Number(!!b.voided_at) - Number(!!a.voided_at));
    }
    written += await writeTable(
      rows,
      (batch) => loose(client, table).upsert(batch, { onConflict: "id" }),
      (row, error) => refusal(table, "upsert", String(row.id), row)(row, error),
      `save ${table}`,
    );
  }

  if (failures.length > 0) {
    throw new SaveFailedError(failures, before ? stateAfterPartialSave(before, after, failures) : null, written);
  }
}

async function upsertDebts(
  client: Client,
  userId: string,
  prevDebts: Record<string, unknown>[] | null,
  rows: Record<string, unknown>[],
  failures: SaveFailure[],
): Promise<number> {
  const write = async (batch: Record<string, unknown>[]) => withHttpCode(await loose(client, "debts").upsert(batch, { onConflict: "id" }));
  const writeFinal = async (batch: Record<string, unknown>[]) => {
    const res = await write(batch);
    if (!res.error) for (const row of batch) pendingTemp.delete(String(row.id));
    return res;
  };
  const pendingTemp = new Map<string, Record<string, unknown>>();
  const everTemp = new Set<string>();

  const onStuck = async (blocked: Record<string, unknown>[]): Promise<boolean> => {
    const previous = prevDebts
      ? prevDebts.map(stripServerOwned)
      : ((await fetchAll(client, "debts", userId)) as unknown as Record<string, unknown>[]).map(stripServerOwned);
    const previousById = new Map(previous.map((r) => [String(r.id), r]));
    const previousByCode = new Map(previous.map((r) => [String(r.code), r]));
    const blockedById = new Map(blocked.map((r) => [String(r.id), r]));
    const inCycle = (row: Record<string, unknown>): boolean => {
      let current = row;
      for (let step = 0; step <= blocked.length; step += 1) {
        const holder = previousByCode.get(String(current.code));
        if (!holder || String(holder.id) === String(current.id)) return false;
        const next = blockedById.get(String(holder.id));
        if (!next) return false;
        if (next === row) return true;
        current = next;
      }
      return false;
    };
    const cycle = blocked.filter((r) => inCycle(r) && previousById.has(String(r.id)) && !everTemp.has(String(r.id)));
    if (cycle.length === 0) return false;
    for (const chunk of chunksOf(cycle)) {
      for (const row of chunk) {
        pendingTemp.set(String(row.id), previousById.get(String(row.id))!);
        everTemp.add(String(row.id));
      }
      const res = await write(chunk.map((r) => ({ ...r, code: `${String(r.code)}~${String(r.id)}` })));
      if (res.error) {
        if (dispositionOf(res.error) === "transient") check(res.error, "save debts");
        return false;
      }
    }
    return true;
  };

  const restoreTemps = async (strict: boolean): Promise<void> => {
    for (const original of [...pendingTemp.values()]) {
      const res = await write([original]);
      if (!res.error) pendingTemp.delete(String(original.id));
      else if (strict && dispositionOf(res.error) === "transient") check(res.error, "save debts");
      else console.error("fintrack: restoring a debt code failed", res.error.code ?? "unknown");
    }
  };

  let finished = false;
  try {
    const written = await writeTable(
      rows,
      writeFinal,
      (row, error) => {
        const id = String(row.id);
        failures.push({ table: "debts", op: "upsert", id, label: describeRow("debts", row, id), detail: error.message, code: error.code });
      },
      "save debts",
      onStuck,
    );
    await restoreTemps(true);
    finished = true;
    return written;
  } finally {
    if (!finished) {
      try {
        await restoreTemps(false);
      } catch (e) {
        console.error("fintrack: restoring a debt code failed", e instanceof Error ? e.name : "unknown");
      }
    }
  }
}
