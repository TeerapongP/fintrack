-- Review round 7 (Postgres 17 test findings). Written without being executed: run supabase/TESTING-SQL.md section 8 first.
-- The earlier migrations are never edited; every fix lives here and is safe to re-run.

-- (1) PG17 added the MAINTAIN table privilege (VACUUM, ANALYZE, REINDEX, CLUSTER, REFRESH MATERIALIZED VIEW; LOCK TABLE is not covered, any role with UPDATE or DELETE can still take it). Supabase default
-- privileges grant "all" to anon / authenticated / service_role, which now includes it. RLS does not cover it, so remove it
-- for the client roles on every existing table and on tables created later. Guarded: the keyword does not exist before 17.
do $$
declare
  v_owner text;
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'revoke maintain on all tables in schema public from public, anon, authenticated';
    -- default privileges are per creating role; cover the current one and Supabase's own admin role when present
    for v_owner in
      select rolname from pg_roles where rolname in (current_user, 'postgres', 'supabase_admin') group by rolname
    loop
      begin
        execute format('alter default privileges for role %I in schema public revoke maintain on tables from public, anon, authenticated', v_owner);
      exception when insufficient_privilege then
        raise notice 'could not change default privileges for role %, skipped', v_owner;
      end;
    end loop;
  end if;
end $$;

-- (2) release_link_attempt refunded one global attempt on EVERY call, even when this user had no recorded attempt, so a
-- repeated call (a retried webhook, or a link by a user who never failed) pushed the shared counter below what the
-- recorded attempts justify. Refund only when this call actually removed the user's row, so a second call is a no-op.
-- Signature, SECURITY DEFINER, search_path and grants are unchanged.
create or replace function public.release_link_attempt(p_line_user_id text) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_removed int;
begin
  delete from public.line_link_attempts where line_user_id = p_line_user_id and line_user_id <> '__global__';
  get diagnostics v_removed = row_count;
  if v_removed > 0 then
    update public.line_link_attempts set failures = greatest(failures - 1, 0) where line_user_id = '__global__';
  end if;
end;
$$;

revoke execute on function public.release_link_attempt(text) from public, anon, authenticated;
grant execute on function public.release_link_attempt(text) to service_role;

-- (3) Lowering the amount lent below what was already received would leave a receivable with negative outstanding
-- (the insert-side cap in 000700 only looks at repayments). Reject it with the same errcode (23514, a refused row for the
-- app). The UPDATE already holds the row lock when a BEFORE ROW trigger runs (the repayment trigger takes the same lock first), so a repayment inserted concurrently either commits before the
-- sum is taken or waits and then sees the new principal. Only a decrease is checked, so the app's upserts of unchanged
-- receivables (which fire UPDATE triggers too) never trip it, even on rows that were already inconsistent.
create or replace function public.assert_principal_covers_repayments() returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_active bigint;
begin
  if new.principal_satang >= old.principal_satang then
    return new;
  end if;
  select coalesce(sum(amount_satang), 0) into v_active
  from public.receivable_repayments
  where receivable_id = new.id and voided_at is null;
  if new.principal_satang < v_active then
    raise exception 'amount lent is below the repayments already received' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists receivables_principal_covers_repayments on public.receivables;
create trigger receivables_principal_covers_repayments before update on public.receivables
  for each row when (new.principal_satang < old.principal_satang)
  execute function public.assert_principal_covers_repayments();
