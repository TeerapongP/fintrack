-- FINTRACK schema. Money is stored as integer satang (bigint). Every table is user-owned and protected by RLS.

create table public.user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  gross_salary_satang bigint not null default 0,
  net_salary_satang bigint not null default 0,
  pvd_monthly_satang bigint not null default 0,
  opening_savings_satang bigint not null default 0,
  min_reserve_satang bigint not null default 0,
  extra_income_monthly_satang bigint not null default 0,
  car_full_payment_satang bigint not null default 0,
  plan_start_month text not null check (plan_start_month ~ '^\d{4}-\d{2}$'),
  salary_day smallint check (salary_day between 1 and 31),
  savings_plan_day smallint check (savings_plan_day between 1 and 31),
  baseline_debt_satang bigint not null default 0,
  custom_categories jsonb not null default '[]',
  line_user_id text unique,
  line_link_code text unique,
  line_link_expires_at timestamptz,
  updated_at timestamptz not null default now()
);

create table public.budget_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('fixed', 'living')),
  amount_satang bigint not null check (amount_satang >= 0),
  category_ids text[] not null default '{}',
  due_day smallint check (due_day between 1 and 31)
);

create table public.debts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  code text not null,
  name text not null,
  provider text not null,
  debt_group text not null check (debt_group in ('paynext', 'spaylater', 'phone', 'headphones', 'trip', 'other')),
  monthly_payment_satang bigint not null check (monthly_payment_satang >= 0),
  remaining_installments int not null check (remaining_installments >= 0),
  total_installments int check (total_installments >= 0),
  first_due_month text not null check (first_due_month ~ '^\d{4}-\d{2}$'),
  due_day smallint check (due_day between 1 and 31),
  apr_percent numeric(6, 3) check (apr_percent >= 0),
  allow_partial boolean not null default false,
  short_term boolean not null default true,
  created_at timestamptz not null default now(),
  unique (user_id, code)
);

create table public.debt_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  debt_id uuid not null references public.debts (id) on delete cascade,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  kind text not null check (kind in ('installment', 'partial', 'payoff')),
  amount_satang bigint not null check (amount_satang > 0),
  discount_satang bigint not null default 0 check (discount_satang >= 0),
  paid_at timestamptz not null,
  note text not null default '',
  voided_at timestamptz,
  source text not null default 'web' check (source in ('web', 'line')),
  line_message_id text
);

-- One active installment payment per debt per month: blocks duplicate payments at the database level.
create unique index debt_payments_one_installment_per_month
  on public.debt_payments (debt_id, month) where kind = 'installment' and voided_at is null;
create unique index debt_payments_one_payoff
  on public.debt_payments (debt_id) where kind = 'payoff' and voided_at is null;
create unique index debt_payments_line_message
  on public.debt_payments (user_id, line_message_id) where line_message_id is not null;

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null check (type in ('income', 'expense')),
  amount_satang bigint not null check (amount_satang > 0),
  occurred_at timestamp not null,
  category_id text not null,
  payment_method text not null default '',
  note text not null default '',
  tags text[] not null default '{}',
  recurrence text not null default 'none' check (recurrence in ('none', 'weekly', 'monthly')),
  recurrence_until date,
  source text not null default 'web' check (source in ('web', 'line')),
  line_message_id text
);
create unique index transactions_line_message
  on public.transactions (user_id, line_message_id) where line_message_id is not null;
create index transactions_user_time on public.transactions (user_id, occurred_at desc);

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('emergency_level', 'debt_free', 'custom')),
  target_satang bigint not null check (target_satang >= 0),
  sort_order int not null default 0
);

create table public.receivables (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  person text not null,
  description text not null default '',
  principal_satang bigint not null check (principal_satang > 0),
  lent_on date not null,
  due_date date,
  created_at timestamptz not null default now()
);

create table public.receivable_repayments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  receivable_id uuid not null references public.receivables (id) on delete cascade,
  amount_satang bigint not null check (amount_satang > 0),
  received_on date not null,
  note text not null default '',
  voided_at timestamptz,
  source text not null default 'web' check (source in ('web', 'line')),
  line_message_id text
);
create unique index receivable_repayments_line_message
  on public.receivable_repayments (user_id, line_message_id) where line_message_id is not null;

-- Row Level Security: every row is readable and writable only by its owner.
do $$
declare t text;
begin
  foreach t in array array[
    'user_settings', 'budget_items', 'debts', 'debt_payments',
    'transactions', 'goals', 'receivables', 'receivable_repayments'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
      t || '_owner', t
    );
  end loop;
end $$;

-- A child row must point at a parent owned by the same user.
create function public.assert_same_owner() returns trigger language plpgsql as $$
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

create trigger debt_payments_same_owner before insert or update on public.debt_payments
  for each row execute function public.assert_same_owner();
create trigger receivable_repayments_same_owner before insert or update on public.receivable_repayments
  for each row execute function public.assert_same_owner();

-- Atomic idempotency claim for LINE webhook retries: the first insert wins, a retry hits the primary key.
create table public.line_processed_messages (
  user_id uuid not null references auth.users (id) on delete cascade,
  message_id text not null,
  processed_at timestamptz not null default now(),
  primary key (user_id, message_id)
);
alter table public.line_processed_messages enable row level security;
alter table public.line_processed_messages force row level security;
-- No policies on purpose: only the service role (webhook) touches this table.

-- Indexes for owner scans (RLS filters on user_id) and parent lookups / cascading deletes.
create index budget_items_user_id on public.budget_items (user_id);
create index debts_user_id on public.debts (user_id);
create index debt_payments_user_id on public.debt_payments (user_id);
create index debt_payments_debt_id on public.debt_payments (debt_id);
create index goals_user_id on public.goals (user_id);
create index receivables_user_id on public.receivables (user_id);
create index receivable_repayments_user_id on public.receivable_repayments (user_id);
create index receivable_repayments_receivable_id on public.receivable_repayments (receivable_id);
-- transactions already has transactions_user_time (user_id, occurred_at desc).

-- Retention: line_processed_messages only needs to cover LINE's retry window. Run on a schedule
-- (e.g. pg_cron or a Supabase scheduled function) with the service role:
--   delete from public.line_processed_messages where processed_at < now() - interval '30 days';
create index line_processed_messages_processed_at on public.line_processed_messages (processed_at);
