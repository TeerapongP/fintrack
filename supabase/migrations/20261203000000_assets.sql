create table if not exists public.assets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  category text not null check (category in (
    'cash', 'deposit', 'money_market',
    'equity_fund', 'retirement_fund', 'life_insurance', 'gold', 'crypto', 'investment_other',
    'real_estate', 'vehicle', 'personal_other'
  )),
  value_satang bigint not null check (value_satang >= 0),
  note text not null default '' check (char_length(note) <= 1000),
  value_history jsonb not null default '[]'::jsonb check (jsonb_typeof(value_history) = 'array' and jsonb_array_length(value_history) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists assets_user_id on public.assets (user_id);

alter table public.assets enable row level security;
alter table public.assets force row level security;

drop policy if exists assets_owner on public.assets;
create policy assets_owner on public.assets for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.assets from anon;
revoke truncate, references, trigger on public.assets from authenticated;
grant select, insert, update, delete on public.assets to authenticated;

do $$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'revoke maintain on public.assets from public, anon, authenticated';
  end if;
end $$;
