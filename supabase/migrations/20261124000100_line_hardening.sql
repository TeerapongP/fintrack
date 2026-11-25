-- Per-LINE-user failed link-code attempts. Service role only (no policies).
create table if not exists public.line_link_attempts (
  line_user_id text primary key,
  failures int not null default 0,
  window_started_at timestamptz not null default now()
);

alter table public.line_link_attempts enable row level security;
alter table public.line_link_attempts force row level security;
