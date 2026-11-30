import { vi } from "vitest";

export const TODAY = "2026-11-24";
export const MONTH = "2026-11";
export const NOW_ISO = "2026-11-24T10:00:00+07:00";

export function pinDate(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW_ISO));
}
