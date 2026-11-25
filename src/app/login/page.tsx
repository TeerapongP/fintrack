import { LoginForm } from "@/features/auth/login-form";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export const metadata = { title: "เข้าสู่ระบบ | FINTRACK" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string | string[] }> }) {
  const { error } = await searchParams;
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <LoginForm configured={isSupabaseConfigured()} authFailed={error === "auth"} />
    </main>
  );
}
