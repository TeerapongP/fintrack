export const LINK_MAX_FAILURES = 5;
/**
 * Trade-off: this cap is shared by every unlinked LINE account, so one account spending 30 failures
 * locks linking for everyone for the 15 minute window. Accepted because the code space is guessable
 * only by volume, and a global ceiling bounds that volume.
 */
export const LINK_GLOBAL_MAX_FAILURES = 30;
export const LINK_ATTEMPT_WINDOW_SECONDS = 15 * 60;
/** register_link_failure returns this when the cross-account cap is exhausted. */
export const LINK_GLOBAL_LIMIT_HIT = -1;
export const LINK_RATE_LIMITED = "ลองผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่";
export const LINK_GLOBAL_RATE_LIMITED = "มีการลองผูกบัญชีมากเกินไปชั่วคราว กรุณารอ 15 นาทีแล้วลองใหม่";
export const LINK_UNAVAILABLE = "ยังเชื่อมบัญชีไม่ได้ในตอนนี้ ลองใหม่อีกครั้ง";

/** `attemptCount` is what register_link_failure returned: this user's attempts in the window, counting this one. */
export function linkAttemptBlock(attemptCount: number): string | null {
  if (attemptCount === LINK_GLOBAL_LIMIT_HIT) return LINK_GLOBAL_RATE_LIMITED;
  return attemptCount > LINK_MAX_FAILURES ? LINK_RATE_LIMITED : null;
}
