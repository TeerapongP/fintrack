-- Hardening pass. Written without being executed: run supabase/TESTING-SQL.md on a throwaway project first.
-- The five earlier migrations are never edited; every fix lives here and is safe to re-run.

-- (1) assert_same_owner is a plain trigger function and ran with the caller's search_path. Pin it, like every other
-- function in this schema, so a hostile search_path cannot redirect the lookups to look-alike tables.
create or replace function public.assert_same_owner() returns trigger
language plpgsql
set search_path = public
as $$
declare parent_owner uuid;
begin
  if tg_table_name = 'debt_payments' then
    select user_id into parent_owner from public.debts where id = new.debt_id;
  else
    select user_id into parent_owner from public.receivables where id = new.receivable_id;
  end if;
  if parent_owner is distinct from new.user_id then
    raise exception 'parent row belongs to another user';
  end if;
  return new;
end $$;

-- (2) Table privileges. Supabase grants every privilege on new public tables to anon and authenticated by default.
-- The app needs none of TRUNCATE, REFERENCES or TRIGGER from them. TRUNCATE in particular is not subject to RLS, so
-- a signed-in user holding it could empty a whole table, including other users' rows.
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate, references, trigger on tables from anon, authenticated;

-- (3) S1: server-only tables. register_link_failure and release_link_attempt are SECURITY DEFINER and write
-- line_link_attempts; the webhook (service_role) writes line_processed_messages. Both tables have RLS enabled with no
-- policy. FORCE ROW LEVEL SECURITY would additionally subject the table OWNER to that empty policy set, so any
-- definer function whose owner lacks BYPASSRLS would be denied every row. Without FORCE the owner and service_role
-- bypass RLS as intended, while anon and authenticated stay locked out by RLS plus the revoked table privileges.
alter table public.line_link_attempts no force row level security;
alter table public.line_processed_messages no force row level security;
alter table public.line_link_attempts enable row level security;
alter table public.line_processed_messages enable row level security;
revoke all on public.line_link_attempts, public.line_processed_messages from anon, authenticated;

-- The same reasoning applies to user_settings, which issue_link_code (SECURITY DEFINER) writes. On Supabase the owner
-- role (postgres) has BYPASSRLS, so FORCE does not block it and this is left as is. On a Postgres where the owner
-- lacks BYPASSRLS, run the next line too:
--   alter table public.user_settings no force row level security;

-- (4) S2: replace_all_state, rewritten in the most conservative form. What changed against 20261124000300:
--   * the settings insert now reads from a subquery that expands the record with (jsonb_populate_record(...)).*
--     instead of using jsonb_populate_record(...) directly as a FROM item;
--   * `where true` follows the INSERT ... SELECT so the parser can never read ON CONFLICT as a join condition.
-- Everything else (SECURITY INVOKER, auth.uid(), delete order, child inserts, LINE columns untouched) is identical.
-- S4: user_settings uses column-level grants (20261124000400). A column added to user_settings later needs, in a NEW
-- migration, (a) GRANT INSERT/UPDATE (column) to authenticated, and (b) a mention in the column list below, otherwise
-- PostgREST writes fail with "permission denied for column" or this function silently skips the column.
create or replace function public.replace_all_state(payload jsonb) returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if jsonb_typeof(payload) is distinct from 'object' then
    raise exception 'payload must be a json object' using errcode = '22023';
  end if;
  if jsonb_typeof(payload -> 'settings') is distinct from 'object' then
    raise exception 'payload.settings is required' using errcode = '22023';
  end if;

  -- children before parents
  delete from public.receivable_repayments where user_id = v_uid;
  delete from public.debt_payments where user_id = v_uid;
  delete from public.transactions where user_id = v_uid;
  delete from public.goals where user_id = v_uid;
  delete from public.receivables where user_id = v_uid;
  delete from public.debts where user_id = v_uid;
  delete from public.budget_items where user_id = v_uid;

  insert into public.user_settings (
    user_id, gross_salary_satang, net_salary_satang, pvd_monthly_satang, opening_savings_satang,
    min_reserve_satang, extra_income_monthly_satang, car_full_payment_satang, plan_start_month,
    salary_day, savings_plan_day, baseline_debt_satang, custom_categories, updated_at
  )
  select
    v_uid, s.gross_salary_satang, s.net_salary_satang, s.pvd_monthly_satang, s.opening_savings_satang,
    s.min_reserve_satang, s.extra_income_monthly_satang, s.car_full_payment_satang, s.plan_start_month,
    s.salary_day, s.savings_plan_day, s.baseline_debt_satang, coalesce(s.custom_categories, '[]'::jsonb), now()
  from (
    select (jsonb_populate_record(null::public.user_settings, payload -> 'settings')).*
  ) as s
  where true
  on conflict (user_id) do update set
    gross_salary_satang = excluded.gross_salary_satang,
    net_salary_satang = excluded.net_salary_satang,
    pvd_monthly_satang = excluded.pvd_monthly_satang,
    opening_savings_satang = excluded.opening_savings_satang,
    min_reserve_satang = excluded.min_reserve_satang,
    extra_income_monthly_satang = excluded.extra_income_monthly_satang,
    car_full_payment_satang = excluded.car_full_payment_satang,
    plan_start_month = excluded.plan_start_month,
    salary_day = excluded.salary_day,
    savings_plan_day = excluded.savings_plan_day,
    baseline_debt_satang = excluded.baseline_debt_satang,
    custom_categories = excluded.custom_categories,
    updated_at = excluded.updated_at;

  -- parents before children
  insert into public.budget_items (id, user_id, name, kind, amount_satang, category_ids, due_day)
  select r.id, v_uid, r.name, r.kind, r.amount_satang, coalesce(r.category_ids, '{}'), r.due_day
  from jsonb_populate_recordset(null::public.budget_items, coalesce(payload -> 'budget_items', '[]'::jsonb)) r;

  insert into public.debts (
    id, user_id, code, name, provider, debt_group, monthly_payment_satang, remaining_installments,
    total_installments, first_due_month, due_day, apr_percent, allow_partial, short_term, created_at
  )
  select
    r.id, v_uid, r.code, r.name, r.provider, r.debt_group, r.monthly_payment_satang, r.remaining_installments,
    r.total_installments, r.first_due_month, r.due_day, r.apr_percent, coalesce(r.allow_partial, false),
    coalesce(r.short_term, true), coalesce(r.created_at, now())
  from jsonb_populate_recordset(null::public.debts, coalesce(payload -> 'debts', '[]'::jsonb)) r;

  insert into public.receivables (id, user_id, person, description, principal_satang, lent_on, due_date, created_at)
  select r.id, v_uid, r.person, coalesce(r.description, ''), r.principal_satang, r.lent_on, r.due_date, coalesce(r.created_at, now())
  from jsonb_populate_recordset(null::public.receivables, coalesce(payload -> 'receivables', '[]'::jsonb)) r;

  insert into public.goals (id, user_id, name, kind, target_satang, sort_order)
  select r.id, v_uid, r.name, r.kind, r.target_satang, coalesce(r.sort_order, 0)
  from jsonb_populate_recordset(null::public.goals, coalesce(payload -> 'goals', '[]'::jsonb)) r;

  insert into public.transactions (
    id, user_id, type, amount_satang, occurred_at, category_id, payment_method, note, tags,
    recurrence, recurrence_until, source
  )
  select
    r.id, v_uid, r.type, r.amount_satang, r.occurred_at, r.category_id, coalesce(r.payment_method, ''),
    coalesce(r.note, ''), coalesce(r.tags, '{}'), coalesce(r.recurrence, 'none'), r.recurrence_until,
    coalesce(r.source, 'web')
  from jsonb_populate_recordset(null::public.transactions, coalesce(payload -> 'transactions', '[]'::jsonb)) r;

  insert into public.debt_payments (
    id, user_id, debt_id, month, kind, amount_satang, discount_satang, paid_at, note, voided_at, source
  )
  select
    r.id, v_uid, r.debt_id, r.month, r.kind, r.amount_satang, coalesce(r.discount_satang, 0), r.paid_at,
    coalesce(r.note, ''), r.voided_at, coalesce(r.source, 'web')
  from jsonb_populate_recordset(null::public.debt_payments, coalesce(payload -> 'debt_payments', '[]'::jsonb)) r;

  insert into public.receivable_repayments (
    id, user_id, receivable_id, amount_satang, received_on, note, voided_at, source
  )
  select
    r.id, v_uid, r.receivable_id, r.amount_satang, r.received_on, coalesce(r.note, ''), r.voided_at,
    coalesce(r.source, 'web')
  from jsonb_populate_recordset(
    null::public.receivable_repayments, coalesce(payload -> 'receivable_repayments', '[]'::jsonb)
  ) r;
end;
$$;

revoke all on function public.replace_all_state(jsonb) from public, anon;
grant execute on function public.replace_all_state(jsonb) to authenticated;

-- (5) Retention. line_processed_messages only has to cover LINE's redelivery window and line_link_attempts only the
-- 15 minute limiter window, but nothing deletes old rows by itself. Schedule this with pg_cron (Database > Extensions)
-- or a Supabase scheduled function using the service role, for example once a day:
--   select cron.schedule('fintrack-retention', '17 3 * * *', $job$
--     delete from public.line_processed_messages where processed_at < now() - interval '30 days';
--     delete from public.line_link_attempts
--       where line_user_id <> '__global__' and window_started_at < now() - interval '1 day';
--   $job$);
-- It is left commented because enabling pg_cron is a project-level choice.
