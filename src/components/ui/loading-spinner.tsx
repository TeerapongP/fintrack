import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function LoadingSpinner({ size = 16, className, children }: { size?: number; className?: string; children?: ReactNode }) {
  return (
    <span aria-hidden="true" className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <span className={cn("absolute inset-0 rounded-full border-2 border-border border-t-accent animate-spin motion-reduce:animate-none", className)} />
      {children}
    </span>
  );
}
