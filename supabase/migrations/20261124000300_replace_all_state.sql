-- Atomic "replace the whole account" used by Settings > import and reset.
-- SECURITY INVOKER on purpose: it runs as the calling user, so Row Level Security and the column grants apply.
-- user_id always comes from auth.uid(); any user_id inside the payload is ignored.
-- The three LINE columns on user_settings are never read from the payload and never touched.
-- Everything happens in the function's single transaction: an error anywhere rolls the whole replace back.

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
  from jsonb_populate_record(null::public.user_settings, payload -> 'settings') s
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
