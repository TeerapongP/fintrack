/** Reachable without a session. Everything else needs one. */
export const PUBLIC_PATHS = ["/login", "/auth/callback", "/api/line/webhook"];

export type AccessDecision = "allow" | "redirect-login" | "unauthorized";

/** What the proxy does with a request: pages go to the login page, API calls get a 401 they can read. */
export function decideAccess(pathname: string, signedIn: boolean): AccessDecision {
  if (signedIn || PUBLIC_PATHS.includes(pathname)) return "allow";
  return pathname === "/api" || pathname.startsWith("/api/") ? "unauthorized" : "redirect-login";
}
