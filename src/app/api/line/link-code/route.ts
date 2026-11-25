import { NextResponse } from "next/server";
import { generateLinkCode, LINK_CODE_TTL_MS } from "@/features/line/link-code";
import { createClient } from "@/lib/supabase/server";

const UNIQUE_VIOLATION = "23505";
const MAX_ATTEMPTS = 3;

export async function POST(): Promise<Response> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS).toISOString();
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const code = generateLinkCode();
    const { error } = await supabase.rpc("issue_link_code", { p_code: code, p_expires_at: expiresAt });
    if (!error) return NextResponse.json({ code, expiresAt });
    if (error.code !== UNIQUE_VIOLATION) break;
  }
  return NextResponse.json({ error: "could not create link code" }, { status: 500 });
}
