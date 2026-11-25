const BANGKOK_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Bangkok",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function bangkokParts(now: Date): Record<string, string> {
  return Object.fromEntries(BANGKOK_PARTS.formatToParts(now).map((p) => [p.type, p.value]));
}

/** Bangkok wall-clock "YYYY-MM-DDTHH:mm", independent of the device time zone. */
export function bangkokNowISO(now: Date = new Date()): string {
  const p = bangkokParts(now);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Bangkok calendar date "YYYY-MM-DD". */
export function bangkokToday(now: Date = new Date()): string {
  return bangkokNowISO(now).slice(0, 10);
}

/** Bangkok calendar month "YYYY-MM". */
export function bangkokMonth(now: Date = new Date()): string {
  return bangkokNowISO(now).slice(0, 7);
}

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
/** ISO offsets always carry a colon ("+07:00"); "+0700" is not accepted. */
const HAS_OFFSET = /(Z|[+-]\d{2}:\d{2})$/i;
const COLONLESS_OFFSET = /T.*[+-]\d{4}$/;

/**
 * Canonical Bangkok wall-clock minute "YYYY-MM-DDTHH:mm" for any instant, or null when the text is not a usable
 * instant (unparseable, or an offset without a colon). Values without an offset are already wall-clock and are only
 * truncated; a bare date becomes midnight.
 */
export function tryToBangkokWallClock(value: string): string | null {
  if (COLONLESS_OFFSET.test(value) && !HAS_OFFSET.test(value)) return null;
  if (!HAS_OFFSET.test(value)) return value.length <= 10 ? `${value}T00:00` : value.slice(0, 16);
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  const shifted = new Date(ms + BANGKOK_OFFSET_MS);
  return Number.isNaN(shifted.getTime()) ? null : shifted.toISOString().slice(0, 16);
}

/** Like `tryToBangkokWallClock` but throws, for values that came from the database. */
export function toBangkokWallClock(value: string): string {
  const result = tryToBangkokWallClock(value);
  if (result === null) throw new Error(`Not a usable instant: ${value}`);
  return result;
}

/** The Bangkok month "YYYY-MM" of a Bangkok date "YYYY-MM-DD". */
export function currentMonthOf(today: string): string {
  return today.slice(0, 7);
}
