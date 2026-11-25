const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export function isSupabaseConfigured(): boolean {
  return Boolean(url && anonKey);
}

export function getSupabaseEnv(): { url: string; anonKey: string } {
  if (!url || !anonKey) throw new Error("Supabase is not configured");
  return { url, anonKey };
}
