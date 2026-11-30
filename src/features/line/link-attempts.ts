export const LINK_MAX_FAILURES = 5;
export const LINK_GLOBAL_MAX_FAILURES = 30;
export const LINK_ATTEMPT_WINDOW_SECONDS = 15 * 60;
export const LINK_GLOBAL_LIMIT_HIT = -1;
export const LINK_RATE_LIMITED = "ลองผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่";
export const LINK_GLOBAL_RATE_LIMITED = "มีการลองผูกบัญชีมากเกินไปชั่วคราว กรุณารอ 15 นาทีแล้วลองใหม่";
export const LINK_UNAVAILABLE = "ยังเชื่อมบัญชีไม่ได้ในตอนนี้ ลองใหม่อีกครั้ง";

export function linkAttemptBlock(attemptCount: number): string | null {
  if (attemptCount === LINK_GLOBAL_LIMIT_HIT) return LINK_GLOBAL_RATE_LIMITED;
  return attemptCount > LINK_MAX_FAILURES ? LINK_RATE_LIMITED : null;
}
