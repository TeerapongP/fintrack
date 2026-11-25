-- Fixups after review. Written without being executed: run supabase/TESTING-SQL.md on a throwaway project first.
-- 20261124000500_hardening.sql is not edited again; this file only adds what it left out. Safe to re-run.

-- The hardening file ran `alter default privileges in schema public revoke ...` without FOR ROLE, which changes the
-- defaults of the role that happened to run the migration. Tables are created by `postgres` on Supabase, so state it
-- explicitly. The block is skipped on a server without a role called postgres.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'postgres') then
    alter default privileges for role postgres in schema public
      revoke truncate, references, trigger on tables from anon, authenticated;
  end if;
end $$;
