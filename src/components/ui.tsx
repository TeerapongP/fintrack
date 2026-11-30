"use client";

import { CalendarDays, X } from "lucide-react";
import Link from "next/link";
import { createContext, type ButtonHTMLAttributes, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type SelectHTMLAttributes, useCallback, useContext, useId, useRef, useState } from "react";
import { bangkokToday } from "@/features/finance/domain/bangkok-time";
import { formatDate, formatMonthSlash, monthOf, parseDMY, parseMonthSlash } from "@/features/finance/domain/dates";
import { cn } from "@/lib/utils";
import { buildMonthGrid, calendarCellId, escapeClosesPopover, focusTargetOnClose, gridKeyAction, isDayDisabled, shiftMonths, startFocusIso, THAI_MONTH_NAMES, THAI_WEEKDAY_SHORT } from "./calendar-grid";
import { FOCUSABLE, wrapTabIndex } from "./focus-trap";
import { maskDate, maskMonth, maskTime, parseTime } from "./input-format";

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("min-w-0 rounded-xl border border-border bg-surface p-4", className)}>{children}</div>;
}

export function CardTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{children}</h3>
      {right}
    </div>
  );
}

type Variant = "primary" | "secondary" | "ghost" | "danger";
const variants: Record<Variant, string> = {
  primary: "bg-accent-strong text-accent-foreground hover:opacity-90",
  secondary: "border border-border bg-surface-2 text-foreground hover:bg-border/60",
  ghost: "text-foreground hover:bg-surface-2",
  danger: "bg-danger text-danger-foreground hover:opacity-90",
};

export function Button({
  variant = "secondary", size = "md", className, ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" }) {
  return (
    <button
      {...props}
      className={cn(
        "inline-flex max-w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-40",
        size === "sm" ? "min-h-8 px-2.5 text-xs" : "min-h-10 px-3.5 text-sm",
        variants[variant],
        className,
      )}
    />
  );
}

export function LinkButton({ href, variant = "secondary", children }: { href: string; variant?: "primary" | "secondary"; children: ReactNode }) {
  return (
    <Link href={href} className={cn("inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent", variants[variant])}>
      {children}
    </Link>
  );
}

const fieldCls = "min-h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm outline-none focus:border-accent";

interface FieldWiring {
  id: string;
  errorId: string;
  hasError: boolean;
}
const FieldContext = createContext<FieldWiring | null>(null);

/** The id / aria-describedby a control inside a `Field` takes unless it sets its own. */
function useFieldWiring(own: { id?: string; "aria-describedby"?: string }) {
  const field = useContext(FieldContext);
  return {
    id: own.id ?? field?.id,
    "aria-describedby": own["aria-describedby"] ?? (field?.hasError ? field.errorId : undefined),
  };
}

/**
 * A labelled control. The label is a sibling `<label for>`, not a wrapper, so the control's accessible name is exactly
 * the label text (never the calendar button or the error text), and interactive content may sit inside the field.
 */
export function Field({ label, error, children }: { label: string; error?: string | null; children: ReactNode }) {
  const id = useId();
  const wiring: FieldWiring = { id: `${id}-control`, errorId: `${id}-error`, hasError: Boolean(error) };
  return (
    <FieldContext.Provider value={wiring}>
      <div className="flex flex-col gap-1 text-xs text-muted">
        <label htmlFor={wiring.id}>{label}</label>
        {children}
        {error ? <span id={wiring.errorId} className="text-danger-text">{error}</span> : null}
      </div>
    </FieldContext.Provider>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  const wiring = useFieldWiring(props);
  return <input {...props} {...wiring} className={cn(fieldCls, "text-foreground", props.className)} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const wiring = useFieldWiring(props);
  return <select {...props} {...wiring} className={cn(fieldCls, "text-foreground", props.className)} />;
}

export function Badge({ tone = "muted", children, className }: { tone?: "muted" | "ok" | "warn" | "danger"; children: ReactNode; className?: string }) {
  const tones = {
    muted: "bg-surface-2 text-muted",
    ok: "bg-accent-soft text-accent-text",
    warn: "bg-warn/15 text-warn-text",
    danger: "bg-danger/15 text-danger-text",
  };
  return <span className={cn("inline-flex shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium", tones[tone], className)}>{children}</span>;
}

export function ProgressBar({ value, tone = "ok" }: { value: number; tone?: "ok" | "warn" | "danger" }) {
  const color = tone === "ok" ? "bg-accent" : tone === "warn" ? "bg-warn" : "bg-danger";
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn("h-full rounded-full transition-all", color)} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function Empty({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-border p-8 text-center">
      <p className="text-sm font-medium">{title}</p>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function Modal({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const pressedOnBackdrop = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      onClose();
      return;
    }
    if (e.key !== "Tab" || !dialogRef.current) return;
    const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    const target = wrapTabIndex(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey);
    if (target !== null) {
      e.preventDefault();
      items[target].focus();
    } else if (items.length === 0) {
      e.preventDefault();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden overscroll-contain bg-black/60 p-4"
      onMouseDown={(e) => { pressedOnBackdrop.current = e.target === e.currentTarget; }}
      onMouseUp={(e) => { if (e.target !== e.currentTarget) pressedOnBackdrop.current = false; }}
      onClick={(e) => { if (pressedOnBackdrop.current && e.target === e.currentTarget) onClose(); pressedOnBackdrop.current = false; }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-surface outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 px-5 pb-4 pt-5">
          <h2 className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]">{title}</h2>
          <button type="button" autoFocus onClick={onClose} aria-label="ปิด" className="shrink-0 rounded-lg p-1.5 hover:bg-surface-2"><X size={18} /></button>
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 [overflow-wrap:anywhere]">{children}</div>
      </div>
    </div>
  );
}

/** Footer of a dialog: buttons wrap onto their own row, and a label wider than the dialog wraps instead of overflowing. */
export const MODAL_FOOTER = "flex flex-wrap justify-end gap-2 [&>button]:max-w-full [&>button]:whitespace-normal";

/**
 * Three ways out, each with its own callback: `onConfirm` (the confirm button), `onCancel` (the cancel button) and
 * `onDismiss` (Esc, backdrop, the X). `onClose` runs after any of them so a caller that only tracks "open" needs nothing else.
 */
export function ConfirmModal({
  open, title, body, confirmLabel = "ยืนยัน", cancelLabel = "ยกเลิก", danger, onConfirm, onCancel, onDismiss, onClose,
}: {
  open: boolean; title: string; body: ReactNode; confirmLabel?: string; cancelLabel?: string; danger?: boolean;
  onConfirm: () => void; onCancel?: () => void; onDismiss?: () => void; onClose?: () => void;
}) {
  return (
    <Modal open={open} title={title} onClose={() => { onDismiss?.(); onClose?.(); }}>
      <div className="mb-5 text-sm text-muted">{body}</div>
      <div className={MODAL_FOOTER}>
        <Button onClick={() => { onCancel?.(); onClose?.(); }}>{cancelLabel}</Button>
        <Button variant={danger ? "danger" : "primary"} onClick={() => { onConfirm(); onClose?.(); }}>{confirmLabel}</Button>
      </div>
    </Modal>
  );
}

const MONEY = /-?฿[\d,]+\.\d{2}/g;

/** Text where every money amount (with its minus sign) is one unbreakable piece, so "-" never sits alone on a line. */
export function MoneyText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(MONEY)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(<span key={m.index} className="whitespace-nowrap">{m[0]}</span>);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

export function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "ok" | "warn" | "danger" }) {
  return (
    <Card>
      <p className="text-xs text-muted">{label}</p>
      <p className={cn("num mt-1 text-lg font-semibold sm:text-xl", tone === "danger" && "text-danger-text", tone === "warn" && "text-warn-text", tone === "ok" && "text-accent-text")}><MoneyText text={value} /></p>
      {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
    </Card>
  );
}

interface MaskedFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** Fires on every edit: true when text was typed that does not form a valid value. */
  onInvalidChange?: (invalid: boolean) => void;
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

interface MaskedConfig {
  mask: (raw: string, previous: string) => string;
  parse: (text: string) => string | null;
  format: (value: string) => string;
  completeLength: number;
  placeholder: string;
  invalidText: string;
}

/**
 * Text input that masks while typing, emits a normalized value ("" while the text is incomplete or invalid)
 * and re-syncs when the parent changes the value, without effects.
 */
function useMaskedText(value: string, config: MaskedConfig, accept: (parsed: string) => string | null) {
  const [text, setText] = useState(() => (value ? config.format(value) : ""));
  const [lastValue, setLastValue] = useState(value);
  const [touched, setTouched] = useState(false);
  if (value !== lastValue) {
    setLastValue(value);
    const typed = config.parse(text);
    if (value !== (typed !== null && accept(typed) === null ? typed : "")) setText(value ? config.format(value) : "");
  }
  const parsed = config.parse(text);
  const rangeError = parsed === null ? null : accept(parsed);
  const syntaxError = parsed === null && text !== "" && (touched || text.length >= config.completeLength) ? config.invalidText : null;
  return {
    text, setText, setTouched, parsed, error: syntaxError ?? rangeError,
    emit(nextText: string, onChange: (v: string) => void, onInvalidChange?: (invalid: boolean) => void) {
      setText(nextText);
      const next = config.parse(nextText);
      const out = next !== null && accept(next) === null ? next : "";
      setLastValue(out);
      onChange(out);
      onInvalidChange?.(nextText !== "" && out === "");
    },
  };
}

const dateConfig: MaskedConfig = {
  mask: maskDate, parse: parseDMY, format: formatDate, completeLength: 10, placeholder: "dd/MM/yyyy", invalidText: "วันที่ไม่ถูกต้อง",
};
const monthConfig: MaskedConfig = {
  mask: maskMonth, parse: parseMonthSlash, format: formatMonthSlash, completeLength: 7, placeholder: "MM/yyyy", invalidText: "เดือนไม่ถูกต้อง",
};
const timeConfig: MaskedConfig = {
  mask: maskTime, parse: parseTime, format: (v) => v, completeLength: 5, placeholder: "HH:mm", invalidText: "เวลาไม่ถูกต้อง",
};

function FieldError({ text }: { text: string | null }) {
  return text ? <span role="alert" className="text-danger-text">{text}</span> : null;
}

/** dd/MM/yyyy text field with an inline calendar. Value is ISO "yyyy-MM-dd" or "" when empty/invalid. */
export function DateInput({
  value, onChange, onInvalidChange, min, max, placeholder, className, ...rest
}: MaskedFieldProps & { min?: string; max?: string }) {
  const accept = (iso: string) => {
    if (min && iso < min) return `วันที่ต้องไม่ก่อน ${formatDate(min)}`;
    if (max && iso > max) return `วันที่ต้องไม่เกิน ${formatDate(max)}`;
    return null;
  };
  const f = useMaskedText(value, dateConfig, accept);
  const wiring = useFieldWiring(rest);
  const [focusIso, setFocusIso] = useState<string | null>(null);
  const textRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const open = focusIso !== null;

  const startFocus = () => {
    return startFocusIso(f.parsed, bangkokToday(), min, max);
  };
  const select = (iso: string) => {
    if (isDayDisabled(iso, min, max)) return;
    f.emit(formatDate(iso), onChange, onInvalidChange);
    setFocusIso(null);
    textRef.current?.focus();
  };
  const close = () => {
    setFocusIso(null);
    (focusTargetOnClose(document.activeElement === textRef.current) === "text" ? textRef.current : openerRef.current)?.focus();
  };

  return (
    <>
      <div
        className="relative"
        onKeyDown={(e) => {
          // Escape on the field or the calendar button closes only the popover, never the dialog around it.
          if (escapeClosesPopover(e.key, open)) {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      >
        <input
          {...rest}
          {...wiring}
          ref={textRef}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          maxLength={10}
          placeholder={placeholder ?? dateConfig.placeholder}
          value={f.text}
          aria-invalid={f.error ? true : undefined}
          onBlur={() => f.setTouched(true)}
          onChange={(e) => f.emit(dateConfig.mask(e.target.value, f.text), onChange, onInvalidChange)}
          className={cn(fieldCls, "num pr-10 text-foreground", className)}
        />
        <button
          ref={openerRef}
          type="button"
          aria-label="เปิดปฏิทิน"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          disabled={rest.disabled}
          onClick={() => setFocusIso(open ? null : startFocus())}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
        ><CalendarDays size={16} /></button>
      </div>
      {focusIso ? (
        <>
        <div aria-hidden data-testid="calendar-backdrop" className="fixed inset-0 z-[55]" onPointerDown={() => setFocusIso(null)} />
        <CalendarPopover
          id={popoverId}
          focusIso={focusIso}
          selectedIso={f.parsed}
          min={min}
          max={max}
          onFocusChange={setFocusIso}
          onSelect={select}
          onClose={close}
          onDismiss={() => setFocusIso(null)}
        />
        </>
      ) : null}
      <FieldError text={f.error} />
    </>
  );
}

function CalendarPopover({
  id, focusIso, selectedIso, min, max, onFocusChange, onSelect, onClose, onDismiss,
}: {
  id: string;
  focusIso: string;
  selectedIso: string | null;
  min?: string;
  max?: string;
  onFocusChange: (iso: string) => void;
  onSelect: (iso: string) => void;
  onClose: () => void;
  onDismiss: () => void;
}) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  // Keeps the popover inside the dialog (or the viewport): a field in the right-hand column slides it left.
  const placePopover = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const bound = node.closest('[role="dialog"]')?.getBoundingClientRect().right ?? window.innerWidth;
    const over = node.getBoundingClientRect().right - Math.min(bound - 20, window.innerWidth - 8);
    if (over > 0) node.style.marginLeft = `-${Math.ceil(over)}px`;
  }, []);
  // The popover mounts only when it opens, so this stable ref callback moves focus to the grid exactly once per open.
  const mountGrid = useCallback((node: HTMLDivElement | null) => {
    gridRef.current = node;
    node?.focus();
  }, []);
  const month = monthOf(focusIso);
  const today = bangkokToday();
  const weeks = buildMonthGrid(month, { min, max });
  const year = Number(month.slice(0, 4));
  const monthName = THAI_MONTH_NAMES[Number(month.slice(5, 7)) - 1];
  const go = (iso: string) => {
    onFocusChange(iso);
    gridRef.current?.focus();
  };
  const navButton = "rounded-md px-2 py-1 text-sm text-muted hover:bg-surface-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent";

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const action = gridKeyAction(e.key, e.target === gridRef.current, focusIso);
    if (!action) return;
    e.preventDefault();
    if (action.kind === "close") {
      e.stopPropagation();
      onClose();
    } else if (action.kind === "select") onSelect(focusIso);
    else onFocusChange(action.iso);
  };

  return (
    <div
      id={id}
      ref={placePopover}
      role="group"
      aria-label="ปฏิทิน"
      onKeyDown={onKeyDown}
      onClick={(e) => e.preventDefault()}
      onBlur={(e) => {
        const next = e.relatedTarget;
        if (next instanceof Node && !e.currentTarget.contains(next) && !e.currentTarget.parentElement?.contains(next)) onDismiss();
      }}
      className="relative z-[56] mt-1 w-full min-w-64 max-w-72 rounded-lg border border-border bg-surface p-2 text-foreground shadow-sm"
    >
      <div className="mb-1 flex items-center justify-between gap-1">
        <button type="button" aria-label="ปีก่อนหน้า" className={navButton} onClick={() => go(shiftMonths(focusIso, -12))}>«</button>
        <button type="button" aria-label="เดือนก่อนหน้า" className={navButton} onClick={() => go(shiftMonths(focusIso, -1))}>‹</button>
        <span className="num min-w-0 flex-1 text-center text-sm font-medium" aria-live="polite">{monthName} {year}</span>
        <button type="button" aria-label="เดือนถัดไป" className={navButton} onClick={() => go(shiftMonths(focusIso, 1))}>›</button>
        <button type="button" aria-label="ปีถัดไป" className={navButton} onClick={() => go(shiftMonths(focusIso, 12))}>»</button>
      </div>
      <div
        ref={mountGrid}
        role="grid"
        tabIndex={0}
        aria-label={`${monthName} ${year}`}
        aria-activedescendant={calendarCellId(id, focusIso)}
        className="rounded-md outline-none focus-visible:outline-2 focus-visible:outline-accent"
      >
        <div role="row" className="grid grid-cols-7 text-center text-xs text-muted">
          {THAI_WEEKDAY_SHORT.map((w) => <span key={w} role="columnheader" className="py-1">{w}</span>)}
        </div>
        {weeks.map((week, wi) => (
          <div key={wi} role="row" className="grid grid-cols-7">
            {week.map((cell, ci) => cell ? (
              <button
                key={cell.iso}
                id={calendarCellId(id, cell.iso)}
                type="button"
                role="gridcell"
                tabIndex={-1}
                disabled={cell.disabled}
                aria-selected={cell.iso === selectedIso}
                aria-current={cell.iso === today ? "date" : undefined}
                aria-label={formatDate(cell.iso)}
                onClick={() => onSelect(cell.iso)}
                className={cn(
                  "num m-0.5 min-h-8 rounded-md text-sm hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent",
                  cell.iso === today && "border border-accent",
                  cell.iso === selectedIso && "bg-accent-strong text-accent-foreground hover:bg-accent-strong",
                  cell.iso === focusIso && "ring-2 ring-accent",
                )}
              >{cell.day}</button>
            ) : <span key={`blank-${wi}-${ci}`} role="gridcell" aria-hidden />)}
          </div>
        ))}
      </div>
    </div>
  );
}

/** MM/yyyy text field. Value is "yyyy-MM" or "". */
export function MonthInput({ value, onChange, onInvalidChange, placeholder, className, ...rest }: MaskedFieldProps) {
  const f = useMaskedText(value, monthConfig, () => null);
  const wiring = useFieldWiring(rest);
  return (
    <>
      <input
        {...rest}
        {...wiring}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        maxLength={7}
        placeholder={placeholder ?? monthConfig.placeholder}
        value={f.text}
        aria-invalid={f.error ? true : undefined}
        onBlur={() => f.setTouched(true)}
        onChange={(e) => f.emit(monthConfig.mask(e.target.value, f.text), onChange, onInvalidChange)}
        className={cn(fieldCls, "num text-foreground", className)}
      />
      <FieldError text={f.error} />
    </>
  );
}

/** HH:mm 24h text field. Value is "HH:mm" or "". */
export function TimeInput({ value, onChange, onInvalidChange, placeholder, className, ...rest }: MaskedFieldProps) {
  const f = useMaskedText(value, timeConfig, () => null);
  const wiring = useFieldWiring(rest);
  return (
    <>
      <input
        {...rest}
        {...wiring}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        maxLength={5}
        placeholder={placeholder ?? timeConfig.placeholder}
        value={f.text}
        aria-invalid={f.error ? true : undefined}
        onBlur={() => f.setTouched(true)}
        onChange={(e) => f.emit(timeConfig.mask(e.target.value, f.text), onChange, onInvalidChange)}
        className={cn(fieldCls, "num text-foreground", className)}
      />
      <FieldError text={f.error} />
    </>
  );
}

/** Touch-friendly selectable row. The whole row toggles; `children` render below the row without toggling. */
export function CheckRow({
  checked, onChange, label, hint, amount, disabled, children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
  amount?: string;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={cn("rounded-lg border transition-colors", checked ? "border-accent bg-accent-soft/50" : "border-border bg-surface", disabled && "opacity-50")}>
      <label className={cn("flex min-h-11 items-center gap-3 px-3 py-2 text-sm", disabled ? "cursor-not-allowed" : "cursor-pointer")}>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="size-5 shrink-0 cursor-pointer accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        />
        <span className="min-w-0 flex-1">
          <span className="block break-words">{label}</span>
          {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
        </span>
        {amount ? <span className="num shrink-0 text-right font-medium">{amount}</span> : null}
      </label>
      {children ? <div className="px-3 pb-2.5 pl-11">{children}</div> : null}
    </div>
  );
}

/** Select-all / clear buttons plus a summary of the current selection. */
export function SelectionBar({
  selectedCount, totalCount, summary, onSelectAll, onClear,
}: { selectedCount: number; totalCount: number; summary: string; onSelectAll: () => void; onClear: () => void }) {
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Button size="sm" onClick={onSelectAll} disabled={selectedCount === totalCount}>เลือกทั้งหมด</Button>
        <Button size="sm" onClick={onClear} disabled={selectedCount === 0}>ล้าง</Button>
      </div>
      <p role="status" className="flex items-center justify-between gap-2 rounded-lg bg-surface-2 px-3 py-2 text-xs">
        <span className="text-muted">เลือก {selectedCount}/{totalCount} รายการ</span>
        <span className="num font-semibold">{summary}</span>
      </p>
    </div>
  );
}
