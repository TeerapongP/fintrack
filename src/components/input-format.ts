/** Pure text-mask helpers for the DateInput / TimeInput / MonthInput fields. */

function maskSegments(raw: string, previous: string, limits: number[], separator: string): string {
  const allowed = new RegExp(`[^\\d${separator}]`, "g");
  const cleaned = raw.replace(allowed, "");
  if (raw.length < previous.length) return cleaned;

  let parts: string[];
  if (cleaned.includes(separator)) {
    parts = cleaned.split(separator).slice(0, limits.length).map((p, i) => p.slice(0, limits[i]));
  } else {
    parts = [];
    let rest = cleaned;
    for (const limit of limits) {
      if (rest === "") break;
      parts.push(rest.slice(0, limit));
      rest = rest.slice(limit);
    }
  }
  const last = parts.length - 1;
  const out = parts.join(separator);
  return last >= 0 && parts[last].length === limits[last] && parts.length < limits.length ? out + separator : out;
}

/** Auto-inserts "/" while typing dd/MM/yyyy. */
export const maskDate = (raw: string, previous: string) => maskSegments(raw, previous, [2, 2, 4], "/");
/** Auto-inserts "/" while typing MM/yyyy. */
export const maskMonth = (raw: string, previous: string) => maskSegments(raw, previous, [2, 4], "/");
/** Auto-inserts ":" while typing HH:mm. */
export const maskTime = (raw: string, previous: string) => maskSegments(raw, previous, [2, 2], ":");

/** 24h "H:mm" / "HH:mm" -> zero-padded "HH:mm", or null. */
export function parseTime(text: string): string | null {
  const match = text.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}
