"use client";

import {
  Banknote, CalendarDays, ChevronLeft, ChevronRight, HandCoins, Landmark, LayoutDashboard, Moon, Receipt,
  Settings as SettingsIcon, Sun, Target, TrendingUp, Wallet, Calculator,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { addMonths, monthLabel } from "@/features/finance/domain/dates";
import { exportJson } from "@/features/finance/domain/serialization";
import { downloadFile } from "@/lib/download";
import { LOCAL_COPY_HINT_TEXT, useStore } from "@/features/finance/store/store";
import { isSessionExpiredMessage, shouldWarnUnpersisted, syncErrorText, useSyncBackend, useSyncStatus } from "@/features/finance/data/sync";
import { SyncBadge } from "@/features/finance/components/sync-provider";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { Button, ConfirmModal } from "@/components/ui";
import { FullScreenLoader } from "@/components/ui/fullscreen-loader";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/transactions", label: "Transactions", icon: Receipt },
  { href: "/debts", label: "Debts", icon: Wallet },
  { href: "/receivables", label: "ลูกหนี้", icon: HandCoins },
  { href: "/net-worth", label: "ความมั่งคั่งสุทธิ", icon: Landmark },
  { href: "/simulator", label: "Payoff Simulator", icon: Calculator },
  { href: "/planner", label: "Financial Planner", icon: TrendingUp },
  { href: "/goals", label: "Savings Goals", icon: Target },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];
const MOBILE_NAV = ["/", "/transactions", "/debts", "/receivables", "/settings"];

const subscribeNever = () => () => {};

function ThemeToggle() {
  return (
    <button type="button"
      aria-label="สลับธีม"
      className="rounded-lg p-2 hover:bg-surface-2"
      onClick={() => {
        const next = !document.documentElement.classList.contains("dark");
        document.documentElement.classList.toggle("dark", next);
        try { localStorage.setItem("fintrack:theme", next ? "dark" : "light"); } catch {}
      }}
    >
      <Sun size={18} className="hidden dark:block" />
      <Moon size={18} className="dark:hidden" />
    </button>
  );
}

function MonthSelector() {
  const month = useStore((s) => s.selectedMonth);
  const setMonth = useStore((s) => s.setMonth);
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <button type="button" aria-label="เดือนก่อนหน้า" className="shrink-0 rounded-lg p-2 hover:bg-surface-2" onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft size={18} /></button>
      <span className="min-w-24 whitespace-nowrap text-center text-sm font-medium" data-testid="month-label">{monthLabel(month)}</span>
      <button type="button" aria-label="เดือนถัดไป" className="shrink-0 rounded-lg p-2 hover:bg-surface-2" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight size={18} /></button>
    </div>
  );
}

function SyncErrorNotice() {
  const status = useSyncStatus((s) => s.status);
  const message = useSyncStatus((s) => s.message);
  const backend = useSyncBackend((s) => s.backend);
  const restorable = useStore((s) => s.syncRestorable);
  const restore = useStore((s) => s.restoreRefusedRows);
  const state = useStore((s) => s.state);
  const today = useStore((s) => s.today);
  const exportScreen = () => downloadFile(`fintrack-export-${today}.json`, exportJson(state), "application/json");
  const exportButton = isSessionExpiredMessage(message) ? (
    <button type="button" onClick={exportScreen} className="rounded-md border border-danger/40 px-2 py-1 font-medium hover:bg-danger/10">ส่งออก JSON</button>
  ) : null;
  if (status === "saving" && message) {
    return (
      <div className="flex max-w-md flex-col items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-center text-xs text-muted">
        <p role="status">{syncErrorText(message, backend)}</p>
        {exportButton}
      </div>
    );
  }
  if (status !== "error") return null;
  return (
    <div className="flex max-w-md flex-col items-center gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-center text-xs text-danger-text">
      <p role="alert">{syncErrorText(message, backend)}</p>
      {restorable ? (
        <button type="button" onClick={restore} className="rounded-md border border-danger/40 px-2 py-1 font-medium hover:bg-danger/10">กู้คืนรายการ</button>
      ) : null}
      {exportButton}
    </div>
  );
}

function MigrationPrompt() {
  const status = useStore((s) => s.migration);
  const notice = useStore((s) => s.migrationNotice);
  const accept = useStore((s) => s.acceptMigration);
  const postpone = useStore((s) => s.postponeMigration);
  const decline = useStore((s) => s.declineMigration);
  const localCopyJson = useStore((s) => s.localCopyJson);
  const today = useStore((s) => s.today);
  const invalidLocalRawJson = useStore((s) => s.invalidLocalRawJson);
  const [noticeHidden, setNoticeHidden] = useState(false);
  const exportInvalidLocal = () => {
    const raw = invalidLocalRawJson();
    if (raw) downloadFile(`fintrack-local-raw-${today}.json`, raw, "application/json");
  };
  const exportLocal = () => {
    const json = localCopyJson();
    if (json) downloadFile(`fintrack-local-${today}.json`, json, "application/json");
  };
  return (
    <>
      <ConfirmModal
        open={status === "prompt"}
        title="พบข้อมูลในเครื่องนี้ ต้องการนำขึ้นบัญชีหรือไม่"
        body={
          <>
            เบราว์เซอร์นี้มีข้อมูลที่บันทึกไว้ในเครื่อง กด &quot;นำขึ้นบัญชี&quot; ระบบจะอัปโหลดข้อมูลจากเครื่องนี้ขึ้นบัญชี
            ข้อมูลในเครื่องจะถูกลบหลังอัปโหลดสำเร็จเท่านั้น ปิดหน้าต่างนี้เพื่อตัดสินใจทีหลัง
            หรือกด &quot;ไม่นำขึ้น เก็บไว้ในเครื่องนี้&quot; (ไม่อัปโหลดและไม่ลบ) นำขึ้นภายหลังได้จากหน้าตั้งค่า
            <span className="mt-3 block">
              <Button onClick={exportLocal}>ส่งออกข้อมูลในเครื่อง</Button>
            </span>
          </>
        }
        confirmLabel="นำขึ้นบัญชี"
        cancelLabel="ไม่นำขึ้น เก็บไว้ในเครื่องนี้"
        onConfirm={() => void accept()}
        onCancel={decline}
        onDismiss={postpone}
      />
      <ConfirmModal
        open={status === "hint"}
        title="พบข้อมูลในเครื่องนี้ บัญชีนี้ยังไม่เปิดให้อัปโหลดอัตโนมัติ"
        body={LOCAL_COPY_HINT_TEXT}
        confirmLabel="ส่งออกข้อมูลในเครื่อง"
        cancelLabel="ปิด"
        onConfirm={exportLocal}
        onCancel={postpone}
        onDismiss={postpone}
      />
      {notice && !noticeHidden ? (
        <p role="status" className="mx-auto mt-2 max-w-3xl rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn-text">
          {notice}
          <span className="mt-2 flex flex-wrap gap-2">
            {invalidLocalRawJson() ? <Button size="sm" onClick={exportInvalidLocal}>ส่งออกสำเนาในเครื่อง (ไฟล์ดิบ)</Button> : null}
            <Button size="sm" variant="ghost" onClick={() => setNoticeHidden(true)}>ซ่อนไว้ก่อน</Button>
          </span>
        </p>
      ) : null}
    </>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex flex-col items-center gap-2 px-4 md:bottom-6 [:root:has([data-bulk-bar])_&]:bottom-48 md:[:root:has([data-bulk-bar])_&]:bottom-28" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cn("pointer-events-auto rounded-lg border px-4 py-2 text-sm shadow-lg",
          t.kind === "error" ? "border-danger bg-surface text-danger-text" : "border-border bg-surface")}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const localStorageOk = useStore((s) => s.persistenceOk);
  const backend = useSyncBackend((s) => s.backend);
  const persistenceWarning = shouldWarnUnpersisted(backend, localStorageOk);
  const ready = useSyncExternalStore(subscribeNever, () => true, () => false);
  const active = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  if (!ready) {
    return <FullScreenLoader announce={false} />;
  }

  return (
    <div className="min-h-screen md:grid md:grid-cols-[232px_minmax(0,1fr)]">
      <aside className="hidden border-r border-border bg-surface md:block">
        <div className="sticky top-0 flex h-screen flex-col p-4">
          <div className="mb-6 flex items-center gap-2 px-2 text-lg font-bold"><Banknote className="text-accent" size={22} />FINTRACK</div>
          <nav className="flex flex-col gap-1" aria-label="เมนูหลัก">
            {NAV.map(({ href, label, icon: Icon }) => (
              <Link key={href} href={href} className={cn("flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm", active(href) ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-surface-2 hover:text-foreground")}>
                <Icon size={17} />{label}
              </Link>
            ))}
          </nav>
        </div>
      </aside>
      <div className="min-w-0 pb-20 md:pb-0">
        <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border bg-background/90 px-4 py-2 backdrop-blur">
          <span className="font-bold md:hidden">FINTRACK</span>
          <span className="hidden text-xs text-muted md:block">Personal Finance Dashboard</span>
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-1 gap-y-0.5">
            <SyncBadge />
            <MonthSelector />
            <ThemeToggle />
            {isSupabaseConfigured() ? (
              <form action="/auth/signout" method="post"><button type="submit" className="rounded-lg px-2 py-1.5 text-xs text-muted hover:bg-surface-2">ออกจากระบบ</button></form>
            ) : null}
          </div>
        </header>
        {persistenceWarning ? (
          <div className="border-b border-warn/40 bg-warn/10 px-4 py-2 text-xs text-warn-text">
            เบราว์เซอร์นี้ไม่รองรับการบันทึกข้อมูลถาวร ข้อมูลจะหายเมื่อปิดหน้านี้ ใช้ Export JSON เพื่อสำรองข้อมูล
          </div>
        ) : null}
        <div className="flex justify-center px-4 pt-2 empty:hidden"><SyncErrorNotice /></div>
        <MigrationPrompt />
        <main className="mx-auto max-w-6xl p-4 md:p-6">{children}</main>
      </div>
      <nav className="fixed inset-x-0 bottom-0 z-40 grid w-full grid-cols-5 border-t border-border bg-surface md:hidden" aria-label="เมนูมือถือ">
        {NAV.filter((n) => MOBILE_NAV.includes(n.href)).map(({ href, label, icon: Icon }) => (
          <Link key={href} href={href} className={cn("flex min-h-14 w-full min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px]", active(href) ? "text-accent" : "text-muted")}>
            <Icon size={20} /><span className="block max-w-full truncate">{label.split(" ")[0]}</span>
          </Link>
        ))}
      </nav>
      <Toasts />
    </div>
  );
}
