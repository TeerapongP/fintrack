import { applyLineCommand, parseLineMessage } from "@/features/line/commands";
import { linkAttemptBlock, LINK_UNAVAILABLE } from "@/features/line/link-attempts";
import { parseLinkMessage } from "@/features/line/link-code";
import { verifyLineSignature } from "@/features/line/signature";
import {
  CLAIM_STALE_MS, EVENT_CONCURRENCY, groupEventsByUser, readBodyWithLimit, REPLY_TIMEOUT_MS, runBudgeted,
} from "@/features/line/webhook-utils";
import { CHILD_ELSEWHERE, isPermanentCode, loadState, SaveFailedError, saveState } from "@/features/finance/data/repository";
import { createAdminClient } from "@/lib/supabase/admin";


/** Vercel stops the function after this many seconds; the request waits for started events up to 20 s of it. */
export const maxDuration = 30;

const REPLY_URL = "https://api.line.me/v2/bot/message/reply";
const HELP_UNLINKED = "ยังไม่ได้เชื่อมบัญชี FinTrack\nเปิดเว็บ ตั้งค่า > LINE เพื่อรับรหัส แล้วพิมพ์: ผูก <รหัส>";

interface LineTextEvent {
  type: string;
  replyToken?: string;
  source?: { userId?: string };
  message?: { type: string; id: string; text?: string };
}

function bangkokNow(): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Bangkok",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

async function reply(replyToken: string, text: string, accessToken: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REPLY_TIMEOUT_MS);
  try {
    await fetch(REPLY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ replyToken, messages: [{ type: "text", text: text.slice(0, 5000) }] }),
      signal: controller.signal,
    });
  } catch {
    // reply failure or timeout must not fail the webhook; LINE would retry and re-run the event
  } finally {
    clearTimeout(timer);
  }
}

type Admin = ReturnType<typeof createAdminClient>;

const LINK_ALREADY = "LINE นี้เชื่อมกับบัญชี FinTrack แล้ว";

async function handleLink(admin: Admin, lineUserId: string, code: string): Promise<string> {
  // The attempt is counted atomically before the code is checked, so parallel guesses cannot exceed the cap.
  const { data: attemptCount, error: limiterError } = await admin.rpc("register_link_failure", { p_line_user_id: lineUserId });
  if (limiterError || typeof attemptCount !== "number") return LINK_UNAVAILABLE;
  const blocked = linkAttemptBlock(attemptCount);
  if (blocked) return blocked;

  // Conditional update is the single-use guard: only one concurrent caller can match the code and see 1 row.
  const { data: updated, error } = await admin
    .from("user_settings")
    .update({ line_user_id: lineUserId, line_link_code: null, line_link_expires_at: null })
    .eq("line_link_code", code)
    .gte("line_link_expires_at", new Date().toISOString())
    .select("user_id");
  if (error) return "เชื่อมบัญชีไม่สำเร็จ (LINE นี้อาจผูกกับบัญชีอื่นอยู่แล้ว)";
  if (!updated || updated.length !== 1) {
    // Two simultaneous attempts: the loser matches no row although the winner just linked this very LINE user.
    const { data: linked } = await admin.from("user_settings").select("user_id").eq("line_user_id", lineUserId).maybeSingle();
    if (linked) {
      await admin.rpc("release_link_attempt", { p_line_user_id: lineUserId });
      return LINK_ALREADY;
    }
    return "รหัสไม่ถูกต้อง หมดอายุ หรือถูกใช้ไปแล้ว ขอรหัสใหม่จากหน้าตั้งค่าในเว็บ";
  }
  await admin.rpc("release_link_attempt", { p_line_user_id: lineUserId });
  return "เชื่อมบัญชี FinTrack สำเร็จแล้ว";
}

const TABLES_WITH_LINE_MESSAGE = ["debt_payments", "receivable_repayments", "transactions"] as const;

/** What `claimMessage` decided: this request owns the event, the event is finished or in progress elsewhere for good, or LINE must deliver it again. */
type ClaimOutcome = "claimed" | "skip" | "retry" | "uncertain";

/** Postgres 42703 / PostgREST PGRST204: the column does not exist, i.e. migration 20261124000700 is not applied. */
const isMissingColumn = (code: string | undefined): boolean => code === "42703" || code === "PGRST204";

async function anyRowCarriesMessage(admin: Admin, userId: string, messageId: string): Promise<boolean | "error"> {
  for (const table of TABLES_WITH_LINE_MESSAGE) {
    const { data: written, error } = await admin
      .from(table)
      .select("id")
      .eq("user_id", userId)
      .eq("line_message_id", messageId)
      .maybeSingle();
    if (error) return "error";
    if (written) return true;
  }
  return false;
}

/**
 * Decides what to do with an event whose claim already exists.
 * - `skip`: the save began a moment ago (its request answers) or a row already carries the message id, so the command was
 *   applied and answered; applying it again could double a payment. Also used when the marker column is missing, because without it a takeover cannot be proven safe.
 * - `uncertain`: the save began, the claim is older than CLAIM_STALE_MS (the request that began it is long gone) and no
 *   row carries the message id, for example because the marker committed and its response was lost. Nothing is applied
 *   again; the route tells the user that the result is unknown. A fresh claim whose save began stays `skip`, so a save
 *   still running is not answered twice.
 * - `retry`: nobody can be proven finished. The claim is still fresh (another request may be working on it, or it died
 *   and its claim becomes takeable after CLAIM_STALE_MS), or a lookup failed. The route answers 503 so LINE redelivers.
 * - `claimed`: the claim is older than CLAIM_STALE_MS, `save_started_at` is empty (the handler sets it right before
 *   saveState, so nothing was written) and no row of this user carries the message id; this request took it over. Two
 *   redeliveries cannot both take it over: the update matches the old `processed_at`, and only one of them can change it.
 */
async function takeOverStaleClaim(admin: Admin, userId: string, messageId: string): Promise<ClaimOutcome> {
  const { data: claim, error } = await admin
    .from("line_processed_messages")
    .select("processed_at, save_started_at")
    .eq("user_id", userId)
    .eq("message_id", messageId)
    .maybeSingle();
  if (error) return isMissingColumn(error.code) ? "skip" : "retry";
  if (!claim) return "retry";
  const claimedAt = Date.parse(claim.processed_at);
  const stale = Number.isFinite(claimedAt) && Date.now() - claimedAt >= CLAIM_STALE_MS;
  if (claim.save_started_at && !stale) return "skip";
  const carried = await anyRowCarriesMessage(admin, userId, messageId);
  if (carried === "error") return "retry";
  if (carried) return "skip";
  if (claim.save_started_at) return "uncertain";
  if (!stale) return "retry";
  const { data: won, error: takeError } = await admin
    .from("line_processed_messages")
    .update({ processed_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("message_id", messageId)
    .eq("processed_at", claim.processed_at)
    .is("save_started_at", null)
    .select("message_id");
  return !takeError && won?.length === 1 ? "claimed" : "retry";
}

/** First insert wins; a LINE retry of the same message hits the primary key and is decided by `takeOverStaleClaim`. */
async function claimMessage(admin: Admin, userId: string, messageId: string): Promise<ClaimOutcome> {
  const { error } = await admin.from("line_processed_messages").insert({ user_id: userId, message_id: messageId });
  if (!error) return "claimed";
  if (error.code === "23505") return takeOverStaleClaim(admin, userId, messageId);
  throw new Error("claim failed");
}

async function releaseMessage(admin: Admin, userId: string, messageId: string): Promise<void> {
  await admin.from("line_processed_messages").delete().eq("user_id", userId).eq("message_id", messageId);
}

let markerColumnMissingLogged = false;

/**
 * Written right before saveState: from here on the claim is never taken over, because rows may already exist.
 * A failure throws a `MarkerFailure` before anything is saved. A transient one keeps the claim and answers 503 so a
 * redelivery can take it over after CLAIM_STALE_MS; a permanent one (for example 42501) would fail again on every
 * redelivery, so the caller releases the claim and tells the user nothing was written. When the column itself is
 * missing the save proceeds without takeover capability (see `takeOverStaleClaim`).
 */
class MarkerFailure extends Error {
  constructor(readonly permanent: boolean) {
    super("claim marker failed");
  }
}

async function markSaveStarted(admin: Admin, userId: string, messageId: string): Promise<void> {
  const { error } = await admin
    .from("line_processed_messages")
    .update({ save_started_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("message_id", messageId);
  if (!error) return;
  if (isMissingColumn(error.code)) {
    if (!markerColumnMissingLogged) {
      markerColumnMissingLogged = true;
      console.error("line claim marker column missing: apply migration 20261124000700; stale claims are not taken over");
    }
    return;
  }
  console.error("line claim marker failed", error.code ?? "unknown");
  throw new MarkerFailure(isPermanentCode(error.code));
}

/** What the request knows about one running event, so a request that gives up can release a claim that saved nothing. */
interface EventRun {
  userId: string | null;
  messageId: string | null;
  saveStarted: boolean;
  aborted: boolean;
  finished: boolean;
  /** The claim exists but could not be proven finished or taken over: the request must answer 503 so LINE redelivers. */
  retry: boolean;
}

const SAVE_REFUSED = "บันทึกไม่สำเร็จ ข้อมูลบางรายการถูกปฏิเสธ ตรวจสอบในเว็บ";
const SAVE_OVER_PRINCIPAL = "บันทึกไม่สำเร็จ ยอดรับคืนรวมเกินยอดที่ให้ยืม (อาจมีคำสั่งอื่นบันทึกพร้อมกัน) ตรวจสอบในเว็บ";
const DELETE_HELD = "ยังไม่ได้ลบ เพราะมีรายการรับคืนใหม่เข้ามาพร้อมกัน ตรวจสอบยอดแล้วพิมพ์คำสั่งลบอีกครั้ง";
const NOT_SAVED_RESEND = "ยังไม่ได้บันทึก (ระบบขัดข้อง) ไม่มีรายการถูกเพิ่ม กรุณาส่งคำสั่งอีกครั้ง";
const RESULT_UNCERTAIN = "ไม่แน่ใจว่าบันทึกสำเร็จหรือไม่ กรุณาตรวจสอบในเว็บแอปก่อนส่งคำสั่งซ้ำ";

async function handleCommand(admin: Admin, run: EventRun, userId: string, messageId: string, text: string): Promise<string | null> {
  if (run.aborted) return null;
  const outcome = await claimMessage(admin, userId, messageId);
  if (outcome === "retry") {
    run.retry = true;
    return null;
  }
  if (outcome === "skip") return null;
  if (outcome === "uncertain") return RESULT_UNCERTAIN;
  if (run.aborted) {
    // The request gave up while the claim was being written; nobody else knows about it, so free it right here.
    await releaseMessage(admin, userId, messageId).catch(() => undefined);
    return null;
  }
  run.userId = userId;
  run.messageId = messageId;
  try {
    const before = await loadState(admin, userId);
    if (!before) {
      await releaseMessage(admin, userId, messageId);
      return "ยังไม่พบข้อมูลบัญชี กรุณาเปิดเว็บเพื่อตั้งค่าเริ่มต้นก่อน";
    }
    const result = applyLineCommand(before, parseLineMessage(text), bangkokNow());
    if (!result.ok) return result.reply;
    // The request gave up on this event and already released its claim: saving now could apply the command twice.
    if (run.aborted) return null;
    run.saveStarted = true;
    try {
      await markSaveStarted(admin, userId, messageId);
    } catch (markerError) {
      // Nothing was written either way.
      if (markerError instanceof MarkerFailure && markerError.permanent) {
        // Every redelivery would fail the same way and a takeover would reset the claim forever: free it and let the user resend.
        run.saveStarted = false;
        await releaseMessage(admin, userId, messageId).catch(() => undefined);
        return NOT_SAVED_RESEND;
      }
      // Transient: keep the claim (its marker stays empty) and answer 503 so LINE redelivers; once the claim is older
      // than CLAIM_STALE_MS a redelivery takes it over and applies the command exactly once. No reply is sent now,
      // because the redelivery answers and the user would otherwise get an "uncertain" and a "saved" message.
      run.retry = true;
      return null;
    }
    await saveState(admin, userId, before, result.state);
    // line_message_id is unique per user, so only the first created row carries it; the claim table guards retries.
    const firstCreatedId = result.createdIds?.[0];
    if (firstCreatedId && result.createdTable) {
      // The command is already saved, so a failed marker write must not turn the reply into "uncertain". Without the
      // marker a late redelivery cannot prove the save and answers "uncertain" itself; nothing is applied twice.
      try {
        const { error: markerWriteError } = await admin
          .from(result.createdTable)
          .update({ line_message_id: messageId })
          .eq("id", firstCreatedId)
          .eq("user_id", userId);
        if (markerWriteError) console.error("line message marker not written, code", markerWriteError.code ?? "none");
      } catch {
        console.error("line message marker not written, code none");
      }
    }
    return result.reply;
  } catch (error) {
    if (!run.saveStarted) {
      if (!run.aborted) await releaseMessage(admin, userId, messageId);
      throw error;
    }
    if (error instanceof SaveFailedError) {
      // A known permanent refusal. With nothing written the redelivery has nothing to double-apply, so the claim is
      // released; with some rows written the claim stays so a redelivery cannot apply them twice.
      console.error("line command save refused", error.failures.length, error.written);
      if (error.written === 0) await releaseMessage(admin, userId, messageId);
      if (error.failures.some((f) => f.code === CHILD_ELSEWHERE)) return DELETE_HELD;
      return error.failures.some((f) => f.table === "receivable_repayments" && f.code === "23514") ? SAVE_OVER_PRINCIPAL : SAVE_REFUSED;
    }
    // saveState may have partially written; keeping the claim stops a LINE redelivery from double-applying.
    console.error("line command save uncertain", error instanceof Error ? error.name : "unknown");
    return RESULT_UNCERTAIN;
  }
}

async function handleEvent(admin: Admin, run: EventRun, event: LineTextEvent, accessToken: string): Promise<void> {
  if (event.type !== "message" || event.message?.type !== "text" || !event.replyToken) return;
  const lineUserId = event.source?.userId;
  const text = event.message.text ?? "";
  if (!lineUserId) return;

  const { data: settings, error: lookupError } = await admin
    .from("user_settings")
    .select("user_id")
    .eq("line_user_id", lineUserId)
    .maybeSingle();
  // A failed lookup must not make a linked user look unlinked (help text, or a link attempt that burns the limiter).
  if (lookupError) throw new Error("settings lookup failed");
  let answer: string | null;
  if (!settings) {
    const code = parseLinkMessage(text);
    answer = code ? await handleLink(admin, lineUserId, code) : HELP_UNLINKED;
  } else if (parseLinkMessage(text)) {
    // A redelivery of a link message that already succeeded (the code is gone, this LINE user is linked now), or a
    // second code from an already linked LINE user. Nothing to apply, nothing counted against the limiter.
    answer = LINK_ALREADY;
  } else {
    answer = await handleCommand(admin, run, settings.user_id, event.message.id, text);
  }
  if (answer && !run.aborted) await reply(event.replyToken, answer, accessToken);
}

const RELEASE_WAIT_MS = 2_000;

/** The request is giving up on events still running: free the claims of those that have saved nothing. */
async function abandonUnfinished(admin: Admin, runs: EventRun[]): Promise<void> {
  const pendingReleases: Promise<void>[] = [];
  // Every run that has not begun saving is told to stop before anything is awaited, including runs that have no claim
  // yet (still in the settings lookup or the claim insert): they release a claim they insert later by themselves.
  for (const run of runs) {
    if (run.finished || run.saveStarted) continue;
    run.aborted = true;
    if (run.userId !== null && run.messageId !== null) {
      pendingReleases.push(releaseMessage(admin, run.userId, run.messageId).catch(() => undefined));
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(pendingReleases),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RELEASE_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
}

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.LINE_CHANNEL_SECRET;
  const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!secret || !accessToken) return new Response("LINE not configured", { status: 503 });

  const rawBody = await readBodyWithLimit(request);
  if (rawBody === null) return new Response("Payload too large", { status: 413 });
  if (!verifyLineSignature(rawBody, request.headers.get("x-line-signature"), secret)) {
    return new Response("Invalid signature", { status: 401 });
  }

  let events: LineTextEvent[] = [];
  try {
    const parsed = JSON.parse(rawBody) as { events?: LineTextEvent[] };
    events = Array.isArray(parsed.events) ? parsed.events.filter((e) => typeof e === "object" && e !== null) : [];
  } catch {
    return new Response("OK");
  }

  const admin = createAdminClient();
  const runs: EventRun[] = [];
  const outcome = await runBudgeted(groupEventsByUser(events), EVENT_CONCURRENCY, async (event) => {
    const run: EventRun = { userId: null, messageId: null, saveStarted: false, aborted: false, finished: false, retry: false };
    runs.push(run);
    try {
      await handleEvent(admin, run, event, accessToken);
    } catch (error) {
      console.error("line webhook event failed", error instanceof Error ? error.name : "unknown");
      if (event.replyToken && !run.aborted) await reply(event.replyToken, "เกิดข้อผิดพลาด ลองใหม่อีกครั้ง", accessToken);
    } finally {
      run.finished = true;
    }
  });
  if (outcome.unfinished) await abandonUnfinished(admin, runs);
  // Events that were not started are unclaimed, and events that were started have all finished (or, past the hard cap,
  // had their unsaved claim released). A retryable status makes LINE deliver the rest again; the events that did run
  // are skipped by the claim table.
  if (runs.some((run) => run.retry)) return new Response("Message claim not yet settled", { status: 503 });
  return outcome.timedOut ? new Response("Handler time budget exceeded", { status: 503 }) : new Response("OK");
}
