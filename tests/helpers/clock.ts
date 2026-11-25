import { vi } from "vitest";

/** The date every test that depends on "today" injects, so the suite does not change with the real clock. */
export const TODAY = "2026-11-24";
export const MONTH = "2026-11";
export const NOW_ISO = "2026-11-24T10:00:00+07:00";

/** For code that reads `new Date()` itself (route handlers): pin Date only. Undo with `vi.useRealTimers()`. */
export function pinDate(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW_ISO));
}
