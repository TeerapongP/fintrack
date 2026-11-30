export const MAX_BODY_BYTES = 256 * 1024;
export const REPLY_TIMEOUT_MS = 5_000;
export const EVENT_CONCURRENCY = 4;
export const HANDLER_BUDGET_MS = 8_000;
export const HANDLER_HARD_CAP_MS = 20_000;
export const CLAIM_STALE_MS = 2 * 60_000;

export async function readBodyWithLimit(request: Request, maxBytes = MAX_BODY_BYTES): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

export function groupEventsByUser<T extends { source?: { userId?: string } }>(events: T[]): T[][] {
  const groups = new Map<string, T[]>();
  const alone: T[][] = [];
  for (const event of events) {
    const userId = event.source?.userId;
    if (!userId) alone.push([event]);
    else groups.set(userId, [...(groups.get(userId) ?? []), event]);
  }
  return [...groups.values(), ...alone];
}

export async function runGroupsBounded<T>(
  groups: T[][],
  limit: number,
  handle: (item: T) => Promise<void>,
  shouldContinue: () => boolean = () => true,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < groups.length && shouldContinue()) {
      const group = groups[next++];
      for (const item of group) {
        if (!shouldContinue()) return;
        await handle(item);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, groups.length) }, worker));
}

export interface BudgetedRun {
  unstarted: number;
  unfinished: boolean;
  timedOut: boolean;
}

export async function runBudgeted<T>(
  groups: T[][],
  limit: number,
  handle: (item: T) => Promise<void>,
  budgetMs: number = HANDLER_BUDGET_MS,
  hardCapMs: number = HANDLER_HARD_CAP_MS,
): Promise<BudgetedRun> {
  const total = groups.reduce((sum, group) => sum + group.length, 0);
  let open = true;
  let started = 0;
  const stopStarting = setTimeout(() => {
    open = false;
  }, budgetMs);
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<"cap">((resolve) => {
    capTimer = setTimeout(() => resolve("cap"), hardCapMs);
  });
  const work = runGroupsBounded(
    groups,
    limit,
    (item) => {
      started += 1;
      return handle(item);
    },
    () => open,
  ).then(() => "done" as const);
  work.catch(() => undefined);
  try {
    const winner = await Promise.race([work, cap]);
    const unstarted = total - started;
    return { unstarted, unfinished: winner === "cap", timedOut: unstarted > 0 || winner === "cap" };
  } finally {
    open = false;
    clearTimeout(stopStarting);
    clearTimeout(capTimer);
  }
}
