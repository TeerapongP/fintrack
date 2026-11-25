/**
 * Where Tab should land inside a dialog so focus never leaves it. `active` is the index of the focused item in the
 * dialog's tab order (-1 when focus is on the dialog itself or outside the list). Null means the browser's own
 * movement already stays inside.
 */
export function wrapTabIndex(count: number, active: number, backwards: boolean): number | null {
  if (count === 0) return null;
  if (active === -1) return backwards ? count - 1 : 0;
  if (!backwards && active === count - 1) return 0;
  if (backwards && active === 0) return count - 1;
  return null;
}

export const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
