export type FieldErrors = Record<string, string>;

export function clearErrors(errors: FieldErrors, ...keys: string[]): FieldErrors {
  if (!keys.some((key) => key in errors)) return errors;
  const next = { ...errors };
  for (const key of keys) delete next[key];
  return next;
}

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
