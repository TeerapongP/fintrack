-- Atomic LINE link-code limiter. Replaces the app-side read-modify-write on line_link_attempts.
-- Each call counts one attempt BEFORE the code is evaluated, so parallel requests cannot slip past the cap.
-- The row keyed '__global__' holds the cross-account counter that blunts many-account guessing.

create or replace function public.register_link_failure(
  p_line_user_id text,
  p_window_seconds int default 900,
  p_max_per_user int default 5,
  p_max_global int default 30
) returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user int;
  v_global int;
begin
  insert into public.line_link_attempts as a (line_user_id, failures, window_started_at)
  values (p_line_user_id, 1, now())
  on conflict (line_user_id) do update
    set failures = case when a.window_started_at <= now() - make_interval(secs => p_window_seconds) then 1 else a.failures + 1 end,
        window_started_at = case when a.window_started_at <= now() - make_interval(secs => p_window_seconds) then now() else a.window_started_at end
  returning failures into v_user;

  -- already blocked for this user: do not spend the shared budget
  if v_user > p_max_per_user then
    return v_user;
  end if;

  insert into public.line_link_attempts as a (line_user_id, failures, window_started_at)
  values ('__global__', 1, now())
  on conflict (line_user_id) do update
    set failures = case when a.window_started_at <= now() - make_interval(secs => p_window_seconds) then 1 else a.failures + 1 end,
        window_started_at = case when a.window_started_at <= now() - make_interval(secs => p_window_seconds) then now() else a.window_started_at end
  returning failures into v_global;

  -- -1 means the global cap is exhausted
  if v_global > p_max_global then
    return -1;
  end if;
  return v_user;
end;
$$;

-- A successful link refunds the attempt that was counted up front.
create or replace function public.release_link_attempt(p_line_user_id text) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.line_link_attempts where line_user_id = p_line_user_id;
  update public.line_link_attempts set failures = greatest(failures - 1, 0) where line_user_id = '__global__';
end;
$$;

revoke execute on function public.register_link_failure(text, int, int, int) from public, anon, authenticated;
revoke execute on function public.release_link_attempt(text) from public, anon, authenticated;
grant execute on function public.register_link_failure(text, int, int, int) to service_role;
grant execute on function public.release_link_attempt(text) to service_role;
