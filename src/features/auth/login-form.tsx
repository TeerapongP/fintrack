"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { Button, Card, Field, Input } from "@/components/ui";
import { getBrowserClient } from "@/lib/supabase/client";

const credentialsSchema = z.object({
  email: z.string().min(1, "กรุณากรอกอีเมล").email("รูปแบบอีเมลไม่ถูกต้อง"),
  password: z.string().min(8, "รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร"),
});

const AUTH_CALLBACK_ERROR = "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";

type Mode = "signin" | "signup";

function thaiAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "อีเมลหรือรหัสผ่านไม่ถูกต้อง";
  if (m.includes("already registered")) return "อีเมลนี้ถูกใช้สมัครแล้ว";
  if (m.includes("email not confirmed")) return "กรุณายืนยันอีเมลก่อนเข้าสู่ระบบ";
  if (m.includes("rate limit")) return "ลองบ่อยเกินไป กรุณารอสักครู่";
  if (m.includes("network") || m.includes("fetch")) return "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้";
  return "เกิดข้อผิดพลาด กรุณาลองใหม่อีกครั้ง";
}

export function LoginForm({ configured, authFailed = false }: { configured: boolean; authFailed?: boolean }) {
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [error, setError] = useState<string | null>(authFailed ? AUTH_CALLBACK_ERROR : null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);

  function goHome() {
    window.location.assign(new URL("/", window.location.href));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const parsed = credentialsSchema.safeParse({ email, password });
    if (!parsed.success) {
      const flat = parsed.error.flatten().fieldErrors;
      setFieldErrors({ email: flat.email?.[0], password: flat.password?.[0] });
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      const auth = getBrowserClient().auth;
      if (mode === "signin") {
        const { error: err } = await auth.signInWithPassword(parsed.data);
        if (err) return setError(thaiAuthError(err.message));
        goHome();
      } else {
        const { data, error: err } = await auth.signUp({
          ...parsed.data,
          options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
        });
        if (err) return setError(thaiAuthError(err.message));
        if (data.session) goHome();
        else setNotice("สมัครสำเร็จ กรุณายืนยันอีเมลของคุณแล้วเข้าสู่ระบบ");
      }
    } catch (err) {
      setError(thaiAuthError(err instanceof Error ? err.message : ""));
    } finally {
      setBusy(false);
    }
  }

  async function onGoogle() {
    setError(null);
    setBusy(true);
    setGoogleBusy(true);
    try {
      const { error: err } = await getBrowserClient().auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: `${window.location.origin}/auth/callback` },
      });
      if (err) setError(thaiAuthError(err.message));
    } catch (err) {
      setError(thaiAuthError(err instanceof Error ? err.message : ""));
    } finally {
      setBusy(false);
      setGoogleBusy(false);
    }
  }

  return (
    <Card className="w-full max-w-sm space-y-4">
      <h1 className="text-lg font-semibold">{mode === "signin" ? "เข้าสู่ระบบ" : "สมัครสมาชิก"}</h1>
      {configured ? (
        <>
          <form onSubmit={onSubmit} className="space-y-3" noValidate>
            <Field label="อีเมล" error={fieldErrors.email}>
              <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="รหัสผ่าน" error={fieldErrors.password}>
              <Input
                type="password"
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            {notice && <p role="status" className="text-sm">{notice}</p>}
            <Button type="submit" variant="primary" className="w-full" loading={busy && !googleBusy} loadingLabel={mode === "signin" ? "กำลังเข้าสู่ระบบ…" : "กำลังสมัครสมาชิก…"} disabled={busy}>
              {mode === "signin" ? "เข้าสู่ระบบ" : "สมัครสมาชิก"}
            </Button>
          </form>
          <Button type="button" className="w-full" onClick={onGoogle} loading={busy && googleBusy} loadingLabel="กำลังเชื่อมต่อ Google…" disabled={busy}>
            เข้าสู่ระบบด้วย Google
          </Button>
          <button
            type="button"
            className="w-full text-center text-sm text-muted underline"
            onClick={() => {
              setMode(mode === "signin" ? "signup" : "signin");
              setError(null);
              setNotice(null);
            }}
          >
            {mode === "signin" ? "ยังไม่มีบัญชี? สมัครสมาชิก" : "มีบัญชีแล้ว? เข้าสู่ระบบ"}
          </button>
        </>
      ) : (
        <p className="text-sm text-muted">ยังไม่ได้ตั้งค่า Supabase จึงใช้งานแบบ Local ได้เท่านั้น</p>
      )}
      {!configured && (
        <Link href="/" className="block text-center text-sm underline">
          ทำงานแบบ Local ไม่ต้องล็อกอิน
        </Link>
      )}
    </Card>
  );
}
