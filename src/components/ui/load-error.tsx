import type { ReactNode } from "react";
import { Button } from "@/components/ui";

export function LoadError({ title, message, hint, onRetry, retrying = false }: { title: string; message?: string; hint?: ReactNode; onRetry: () => void; retrying?: boolean }) {
  return (
    <div role="alert" className="flex max-w-md flex-col items-center gap-3 text-center text-sm">
      <p className="font-medium text-danger-text">{title}</p>
      {message ? <p className="text-muted">{message}</p> : null}
      {hint ? <p className="text-muted">{hint}</p> : null}
      <Button onClick={onRetry} loading={retrying} loadingLabel="กำลังโหลดใหม่…">ลองใหม่</Button>
    </div>
  );
}
