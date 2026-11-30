export const PUBLIC_PATHS = ["/login", "/auth/callback", "/api/line/webhook"];

export type AccessDecision = "allow" | "redirect-login" | "unauthorized";

export function decideAccess(pathname: string, signedIn: boolean): AccessDecision {
  if (signedIn || PUBLIC_PATHS.includes(pathname)) return "allow";
  return pathname === "/api" || pathname.startsWith("/api/") ? "unauthorized" : "redirect-login";
}
