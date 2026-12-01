import { Wallet } from "lucide-react";
import { LoadingSpinner } from "./loading-spinner";

const DOT_DELAYS = ["0ms", "200ms", "400ms"];

export function FullScreenLoader({ title = "กำลังโหลดข้อมูล", description = "กำลังเตรียมข้อมูลการเงินของคุณ", announce = true }: { title?: string; description?: string; announce?: boolean }) {
  return (
    <div role={announce ? "status" : undefined} aria-hidden={announce ? undefined : true} aria-busy={announce ? true : undefined} className="grid min-h-dvh animate-reveal place-items-center bg-background px-4 opacity-0">
      <div className="flex flex-col items-center gap-5 text-center">
        <LoadingSpinner size={68}><Wallet size={26} className="text-accent" aria-hidden="true" /></LoadingSpinner>
        <div className="space-y-1">
          <p className="text-base font-medium text-foreground">{title}</p>
          <p className="text-sm text-muted">{description}</p>
        </div>
        <div aria-hidden="true" className="flex h-2 items-center gap-1.5">
          {DOT_DELAYS.map((delay) => <span key={delay} className="size-1.5 animate-dot rounded-full bg-muted motion-reduce:animate-none motion-reduce:opacity-60" style={{ animationDelay: delay }} />)}
        </div>
      </div>
    </div>
  );
}
