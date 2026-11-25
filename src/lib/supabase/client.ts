import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { getSupabaseEnv } from "./env";

let cached: SupabaseClient<Database> | null = null;

export function getBrowserClient(): SupabaseClient<Database> {
  if (!cached) {
    const { url, anonKey } = getSupabaseEnv();
    cached = createBrowserClient<Database>(url, anonKey);
  }
  return cached;
}
