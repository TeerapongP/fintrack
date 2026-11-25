export type FieldErrors = Record<string, string>;

/** Drops the errors of the named fields. Returns the same object when none of them had an error. */
export function clearErrors(errors: FieldErrors, ...keys: string[]): FieldErrors {
  if (!keys.some((key) => key in errors)) return errors;
  const next = { ...errors };
  for (const key of keys) delete next[key];
  return next;
}

/**
 * Drops the error of every field whose value differs between two drafts, plus the errors of fields that depend on it
 * (`dependents`, e.g. changing `remaining` also invalidates the `total` error). Returns the same object when nothing changed.
 */
export function pruneChangedErrors<T extends object>(
  errors: FieldErrors, previous: T, next: T, dependents: Record<string, string[]> = {},
): FieldErrors {
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  const stale: string[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!Object.is(before[key], after[key])) stale.push(key, ...(dependents[key] ?? []));
  }
  return clearErrors(errors, ...stale);
}
