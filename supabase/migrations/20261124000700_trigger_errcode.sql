-- Review round 6. Written without being executed: run supabase/TESTING-SQL.md on a throwaway project first.
-- The earlier migrations are never edited; every fix lives here and is safe to re-run.

-- (1) assert_same_owner raised a plain exception (SQLSTATE P0001) and runs BEFORE the foreign key check. A payment whose
-- debt does not exist in the cloud (a new debt refused by a unique violation, or a debt deleted on another device)
-- therefore failed with P0001, which the app cannot tell from a transient error. Raise the foreign key violation the
-- missing parent really is (23503), so the app treats it as a refused row. search_path stays pinned as in 000500.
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
    raise exception 'parent row belongs to another user or does not exist' using errcode = '23503';
  end if;
  return new;
end $$;

-- (2) The webhook marks a claim right before it saves, so a claim whose event died earlier (nothing was written) can be
-- taken over by LINE's redelivery after two minutes, while a claim whose save may have written rows never is.
alter table public.line_processed_messages add column if not exists save_started_at timestamptz;

-- (3) Two parallel LINE requests (or a LINE request and the web app) can each pass the app's outstanding-amount check
-- and then both insert a repayment. Reject, in the database, a repayment that would make the active repayments of one
-- receivable exceed the amount lent (23514, a check violation). The receivable row is locked first, so a second
-- concurrent writer waits for the first to commit and then sees its row. The owner trigger (same_owner) fires first
-- because trigger names fire in alphabetical order.
create or replace function public.assert_repayment_within_principal() returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_principal bigint;
  v_active bigint;
begin
  if new.voided_at is not null then
    return new;
  end if;
  select principal_satang into v_principal from public.receivables where id = new.receivable_id for update;
  if v_principal is null then
    return new;
  end if;
  select coalesce(sum(amount_satang), 0) into v_active
  from public.receivable_repayments
  where receivable_id = new.receivable_id and voided_at is null and id <> new.id;
  if v_active + new.amount_satang > v_principal then
    raise exception 'repayments exceed the amount lent' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists receivable_repayments_within_principal on public.receivable_repayments;
create trigger receivable_repayments_within_principal before insert or update on public.receivable_repayments
  for each row execute function public.assert_repayment_within_principal();
