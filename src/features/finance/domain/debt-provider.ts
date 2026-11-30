import { DEBT_GROUPS, type Debt } from "./types";

/** Empty, or only spaces and dash-like characters (hyphen, en dash, em dash, minus sign). */
export function isBlankProvider(provider: string): boolean {
  return /^[\s\-–—−]*$/.test(provider);
}

/** Known providers display with one spelling whatever the user typed ("PAYNEXT " shows as "PayNext"). */
function canonicalLabel(label: string): string {
  const key = label.toLowerCase();
  return DEBT_GROUPS.find((g) => g.id !== "other" && g.label.toLowerCase() === key)?.label ?? label;
}

/**
 * The provider a debt belongs to: its own provider, else the debt type, else the code prefix (PN- / SP- / SPL-).
 * Null when nothing identifies it. Lower-case the result to compare providers.
 */
export function providerOf(debt: Pick<Debt, "provider" | "group" | "code">): string | null {
  if (!isBlankProvider(debt.provider)) return canonicalLabel(debt.provider.trim());
  if (debt.group !== "other") return DEBT_GROUPS.find((g) => g.id === debt.group)?.label ?? null;
  const code = debt.code.trim().toUpperCase();
  if (code.startsWith("PN-")) return "PayNext";
  if (code.startsWith("SP-") || code.startsWith("SPL-")) return "SPayLater";
  return null;
}
