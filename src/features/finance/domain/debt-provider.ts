import { DEBT_GROUPS, type Debt } from "./types";

export function isBlankProvider(provider: string): boolean {
  return /^[\s\-–—−]*$/.test(provider);
}

function canonicalLabel(label: string): string {
  const key = label.toLowerCase();
  return DEBT_GROUPS.find((g) => g.id !== "other" && g.label.toLowerCase() === key)?.label ?? label;
}

export function providerOf(debt: Pick<Debt, "provider" | "group" | "code">): string | null {
  if (!isBlankProvider(debt.provider)) return canonicalLabel(debt.provider.trim());
  if (debt.group !== "other") return DEBT_GROUPS.find((g) => g.id === debt.group)?.label ?? null;
  const code = debt.code.trim().toUpperCase();
  if (code.startsWith("PN-")) return "PayNext";
  if (code.startsWith("SP-") || code.startsWith("SPL-")) return "SPayLater";
  return null;
}
