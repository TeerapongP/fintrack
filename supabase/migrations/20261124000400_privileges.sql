-- Privilege hardening.

-- (a) The owner policy on user_settings is "for all", so without column grants a signed-in user could set
-- line_user_id / line_link_code / line_link_expires_at directly and hijack or forge a LINE link.
-- Only the server (service role, or the issue_link_code function below) may write those three columns.
revoke update on public.user_settings from authenticated;
grant update (
  user_id, gross_salary_satang, net_salary_satang, pvd_monthly_satang, opening_savings_satang,
  min_reserve_satang, extra_income_monthly_satang, car_full_payment_satang, plan_start_month,
  salary_day, savings_plan_day, baseline_debt_satang, custom_categories, updated_at
) on public.user_settings to authenticated;

revoke insert on public.user_settings from authenticated;
grant insert (
  user_id, gross_salary_satang, net_salary_satang, pvd_monthly_satang, opening_savings_satang,
  min_reserve_satang, extra_income_monthly_satang, car_full_payment_satang, plan_start_month,
  salary_day, savings_plan_day, baseline_debt_satang, custom_categories, updated_at
) on public.user_settings to authenticated;

-- (b) Server-only tables: RLS already has no policy for them, this also removes the table privileges.
revoke all on public.line_processed_messages, public.line_link_attempts from anon, authenticated;

-- (c) The only way a signed-in user can create a LINE link code. The caller is identified by auth.uid(),
-- never by an argument, and the settings row is created if missing without touching any other column.
create or replace function public.issue_link_code(p_code text, p_expires_at timestamptz) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_code is null or char_length(p_code) not between 4 and 64 then
    raise exception 'invalid link code' using errcode = '22023';
  end if;
  if p_expires_at is null or p_expires_at <= now() then
    raise exception 'invalid expiry' using errcode = '22023';
  end if;

  insert into public.user_settings as s (user_id, plan_start_month, line_link_code, line_link_expires_at)
  values (v_uid, to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM'), p_code, p_expires_at)
  on conflict (user_id) do update
    set line_link_code = excluded.line_link_code,
        line_link_expires_at = excluded.line_link_expires_at;
end;
$$;

revoke all on function public.issue_link_code(text, timestamptz) from public, anon;
grant execute on function public.issue_link_code(text, timestamptz) to authenticated;
