import type { ReactNode } from "react";
import { LoadingSpinner } from "./loading-spinner";

export const DEFAULT_LOADING_LABEL = "กำลังดำเนินการ";

export function guardLoadingClick<E>(loading: boolean | undefined, onClick: ((event: E) => void) | undefined): ((event: E) => void) | undefined {
  if (!loading) return onClick;
  return () => {};
}

export function isButtonDisabled(loading: boolean | undefined, disabled: boolean | undefined): boolean {
  return Boolean(loading || disabled);
}

export function ButtonLoader({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <span className="inline-grid min-w-0 items-center justify-items-center">
      <span aria-hidden="true" className="invisible col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5">{children}</span>
      <span className="col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5">
        <LoadingSpinner size={14} className="border-current/30 border-t-current" />
        {label ? <span>{label}</span> : <span className="sr-only">{DEFAULT_LOADING_LABEL}</span>}
      </span>
    </span>
  );
}

export function ButtonLabelReserve({ loadingLabel, children }: { loadingLabel: string; children: ReactNode }) {
  return (
    <span className="inline-grid min-w-0 items-center justify-items-center">
      <span className="col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5">{children}</span>
      <span aria-hidden="true" className="invisible col-start-1 row-start-1 inline-flex items-center gap-1.5">
        <span className="size-3.5" />
        <span data-reserve={loadingLabel} className="after:content-[attr(data-reserve)]" />
      </span>
    </span>
  );
}
