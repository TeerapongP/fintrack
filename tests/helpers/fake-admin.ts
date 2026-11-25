export type AdminRow = Record<string, unknown>;
type DbError = { message: string; code?: string };

interface Options {
  /** Selects on these tables fail with this error (a database problem). */
  selectErrors?: Record<string, DbError>;
  /** Deletes on these tables fail silently-looking like a dead connection: the error is returned and nothing is removed. */
  deleteErrors?: Record<string, DbError>;
  /** Updates on these tables fail with this error and change nothing. */
  updateErrors?: Record<string, DbError>;
  /** Called before an insert into the table runs; the insert waits for the returned promise (a slow database call). */
  beforeInsert?: Record<string, () => Promise<void>>;
}

/** Primary keys of the tables the webhook inserts into. */
const PRIMARY_KEYS: Record<string, string[]> = { line_processed_messages: ["user_id", "message_id"] };

/** In-memory stand-in for the service-role client the webhook uses: filters, conditional updates and unique inserts. */
export function fakeAdmin(seed: Record<string, AdminRow[]> = {}, options: Options = {}) {
  const tables = new Map<string, AdminRow[]>(Object.entries(seed).map(([name, rows]) => [name, rows.map((r) => ({ ...r }))]));
  const rpcCalls: { fn: string; args: unknown }[] = [];
  const rpcResults: Record<string, unknown> = { register_link_failure: 1 };
  const rows = (name: string): AdminRow[] => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name)!;
  };

  const from = (name: string) => {
    let op: "select" | "insert" | "update" | "delete" = "select";
    let payload: AdminRow = {};
    const filters: ((row: AdminRow) => boolean)[] = [];
    const execute = (): { data: AdminRow[] | null; error: DbError | null } => {
      const matching = () => rows(name).filter((row) => filters.every((keep) => keep(row)));
      if (op === "select") {
        const error = options.selectErrors?.[name];
        return error ? { data: null, error } : { data: matching().map((r) => ({ ...r })), error: null };
      }
      if (op === "insert") {
        const keys = PRIMARY_KEYS[name] ?? [];
        if (keys.length > 0 && rows(name).some((row) => keys.every((k) => row[k] === payload[k]))) {
          return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
        }
        const created = name === "line_processed_messages"
          ? { processed_at: new Date().toISOString(), save_started_at: null, ...payload }
          : { ...payload };
        rows(name).push(created);
        return { data: [created], error: null };
      }
      if (op === "update") {
        const error = options.updateErrors?.[name];
        if (error) return { data: null, error };
        const hit = matching();
        for (const row of hit) Object.assign(row, payload);
        return { data: hit.map((r) => ({ ...r })), error: null };
      }
      const error = options.deleteErrors?.[name];
      if (error) return { data: null, error };
      const gone = new Set(matching());
      tables.set(name, rows(name).filter((row) => !gone.has(row)));
      return { data: null, error: null };
    };
    const builder = {
      select: () => builder,
      insert: (row: AdminRow) => {
        op = "insert";
        payload = row;
        return builder;
      },
      update: (values: AdminRow) => {
        op = "update";
        payload = values;
        return builder;
      },
      delete: () => {
        op = "delete";
        return builder;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return builder;
      },
      gte: (column: string, value: string) => {
        filters.push((row) => typeof row[column] === "string" && (row[column] as string) >= value);
        return builder;
      },
      is: (column: string, value: null) => {
        filters.push((row) => (value === null ? row[column] == null : row[column] === value));
        return builder;
      },
      maybeSingle: async () => {
        const { data, error } = execute();
        return { data: data?.[0] ?? null, error };
      },
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
        const wait = op === "insert" ? options.beforeInsert?.[name]?.() : undefined;
        return (wait ? wait.then(execute) : Promise.resolve(execute())).then(resolve, reject);
      },
    };
    return builder;
  };

  return {
    client: {
      from,
      rpc: async (fn: string, args: unknown) => {
        rpcCalls.push({ fn, args });
        return { data: rpcResults[fn] ?? null, error: null };
      },
    },
    rows,
    rpcCalls,
  };
}
