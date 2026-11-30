import { applyLineCommand, parseLineMessage } from "@/features/line/commands";
import { linkAttemptBlock, LINK_UNAVAILABLE } from "@/features/line/link-attempts";
import { parseLinkMessage } from "@/features/line/link-code";
import { verifyLineSignature } from "@/features/line/signature";
import {
  CLAIM_STALE_MS, EVENT_CONCURRENCY, groupEventsByUser, readBodyWithLimit, REPLY_TIMEOUT_MS, runBudgeted,
} from "@/features/line/webhook-utils";
import { CHILD_ELSEWHERE, isPermanentCode, loadState, SaveFailedError, saveState } from "@/features/finance/data/repository";
import { createAdminClient } from "@/lib/supabase/admin";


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
  } finally {
    clearTimeout(timer);
  }
}

type Admin = ReturnType<typeof createAdminClient>;

const LINK_ALREADY = "LINE นี้เชื่อมกับบัญชี FinTrack แล้ว";

async function handleLink(admin: Admin, lineUserId: string, code: string): Promise<string> {
  const { data: attemptCount, error: limiterError } = await admin.rpc("register_link_failure", { p_line_user_id: lineUserId });
  if (limiterError || typeof attemptCount !== "number") return LINK_UNAVAILABLE;
  const blocked = linkAttemptBlock(attemptCount);
  if (blocked) return blocked;

  const { data: updated, error } = await admin
    .from("user_settings")
    .update({ line_user_id: lineUserId, line_link_code: null, line_link_expires_at: null })
    .eq("line_link_code", code)
    .gte("line_link_expires_at", new Date().toISOString())
    .select("user_id");
  if (error) return "เชื่อมบัญชีไม่สำเร็จ (LINE นี้อาจผูกกับบัญชีอื่นอยู่แล้ว)";
  if (updated?.length !== 1) {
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

type ClaimOutcome = "claimed" | "skip" | "retry" | "uncertain";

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

interface EventRun {
  userId: string | null;
  messageId: string | null;
  saveStarted: boolean;
  aborted: boolean;
  finished: boolean;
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
    if (run.aborted) return null;
    run.saveStarted = true;
    try {
      await markSaveStarted(admin, userId, messageId);
    } catch (markerError) {
      if (markerError instanceof MarkerFailure && markerError.permanent) {
        run.saveStarted = false;
        await releaseMessage(admin, userId, messageId).catch(() => undefined);
        return NOT_SAVED_RESEND;
      }
      run.retry = true;
      return null;
    }
    await saveState(admin, userId, before, result.state);
    const firstCreatedId = result.createdIds?.[0];
    if (firstCreatedId && result.createdTable) {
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
      console.error("line command save refused", error.failures.length, error.written);
      if (error.written === 0) await releaseMessage(admin, userId, messageId);
      if (error.failures.some((f) => f.code === CHILD_ELSEWHERE)) return DELETE_HELD;
      return error.failures.some((f) => f.table === "receivable_repayments" && f.code === "23514") ? SAVE_OVER_PRINCIPAL : SAVE_REFUSED;
    }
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
  if (lookupError) throw new Error("settings lookup failed");
  let answer: string | null;
  if (!settings) {
    const code = parseLinkMessage(text);
    answer = code ? await handleLink(admin, lineUserId, code) : HELP_UNLINKED;
  } else if (parseLinkMessage(text)) {
    answer = LINK_ALREADY;
  } else {
    answer = await handleCommand(admin, run, settings.user_id, event.message.id, text);
  }
  if (answer && !run.aborted) await reply(event.replyToken, answer, accessToken);
}

const RELEASE_WAIT_MS = 2_000;

async function abandonUnfinished(admin: Admin, runs: EventRun[]): Promise<void> {
  const pendingReleases: Promise<void>[] = [];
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
  if (runs.some((run) => run.retry)) return new Response("Message claim not yet settled", { status: 503 });
  return outcome.timedOut ? new Response("Handler time budget exceeded", { status: 503 }) : new Response("OK");
}
