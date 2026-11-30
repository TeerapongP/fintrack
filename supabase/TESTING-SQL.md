# Checking the database migrations by hand


Nobody has executed these migrations or this file. Every check below must be run once by you on a
**throwaway Supabase project** (never production) before the migrations are trusted. The Postgres semantics
behind them were reviewed by reading only.

> App behavior the SQL here does not exercise: a local (browser) copy is uploaded automatically only to a BLANK cloud
> account, as a plain upsert of every row with fresh ids (nothing is deleted). When the account already has data the app
> never merges or uploads; it shows a notice with an "export local copy" button and the user imports the JSON through
> Settings > Import. The database does not guard the debt/receivable `on delete cascade` against children created after
> the app's own check (documented limitation, no migration).

How to run: Supabase dashboard, SQL editor. Apply the eight files in `supabase/migrations/` in name order first
(or `supabase db reset` locally). Each block says which role it runs as. Where it says "as authenticated", paste the
setup line first; it makes the session behave like a signed-in user inside one transaction.

**Run one block at a time.** Many blocks are meant to raise an ERROR. An error inside `begin;` leaves the session in an
aborted transaction, and an editor that stops at the first error never reaches the `rollback;` written after it. So
after any block that raised (expected or not), run `rollback;` on its own before the next block, and never use "run
all". Every block below opens with its own `begin;`.

```sql
-- setup line used by the "as authenticated" blocks (replace the uuid with a real id from auth.users, or create one)
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000aa","role":"authenticated"}', true);
```

Create the two test users once (as postgres, the default SQL editor role):

```sql
insert into auth.users (id, instance_id, aud, role, email)
values
  ('00000000-0000-4000-8000-0000000000aa', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@example.test'),
  ('00000000-0000-4000-8000-0000000000bb', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@example.test')
on conflict do nothing;
```

## 1. Functions and triggers exist, with the right settings

Expect one row per function; `proconfig` must contain `search_path=public` for all of them, `prosecdef` true only for
`issue_link_code`, `register_link_failure`, `release_link_attempt`.

```sql
select p.proname, p.prosecdef as security_definer, p.proconfig
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('assert_same_owner','assert_repayment_within_principal','replace_all_state','issue_link_code','register_link_failure','release_link_attempt')
order by p.proname;
```

Expect 2 trigger rows (`debt_payments_same_owner`, `receivable_repayments_same_owner`):

```sql
select tgname, tgrelid::regclass from pg_trigger where tgname like '%same_owner';
```

## 2. Grants

Function execute rights. Expect: `register_link_failure` and `release_link_attempt` executable by `service_role` only;
`replace_all_state` and `issue_link_code` by `authenticated`; none by `anon` or `public`.

```sql
select p.proname,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('replace_all_state','issue_link_code','register_link_failure','release_link_attempt');
```

Default privileges (added by `...000600`). Expect a row for `postgres` whose ACL does not grant `TRUNCATE`
(`D`), `REFERENCES` (`x`) or `TRIGGER` (`t`) to `anon` or `authenticated`; an empty result also passes when no default
ACL was ever set:

```sql
select defaclrole::regrole, defaclobjtype, defaclacl from pg_default_acl where defaclnamespace = 'public'::regnamespace;
```

Table privileges. Expect zero rows (no TRUNCATE, REFERENCES, TRIGGER for anon or authenticated on any public table):

```sql
select grantee, table_name, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon','authenticated')
  and privilege_type in ('TRUNCATE','REFERENCES','TRIGGER');
```

Server-only tables. Expect zero rows for anon and authenticated:

```sql
select grantee, table_name, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon','authenticated')
  and table_name in ('line_link_attempts','line_processed_messages');
```

Column grants on `user_settings`. `authenticated` still has `SELECT` on every column (the web app reads the `line_*`
columns), so only write privileges are listed. Expect `INSERT` and `UPDATE` rows for the 14 non-LINE columns and **no**
row for `line_user_id`, `line_link_code` or `line_link_expires_at`:

```sql
select column_name, privilege_type
from information_schema.column_privileges
where table_schema = 'public' and table_name = 'user_settings' and grantee = 'authenticated'
  and privilege_type in ('INSERT','UPDATE')
order by column_name, privilege_type;
```

## 3. Row level security

RLS flags. Expect `relrowsecurity = true` everywhere; `relforcerowsecurity = false` for the two server-only tables:

```sql
select relname, relrowsecurity, relforcerowsecurity from pg_class
where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname;
```

As authenticated (user A): can read and write own rows, cannot see or touch another user's, cannot touch server-only
tables, cannot write the LINE columns. Each statement is shown with its expected result. Each of the three blocks below
raises an error on purpose: run it alone, then run `rollback;` by itself.

```sql
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000aa","role":"authenticated"}', true);

select count(*) from public.line_link_attempts;                -- ERROR: permission denied for table line_link_attempts
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000aa","role":"authenticated"}', true);
update public.user_settings set line_user_id = 'Uhack' where user_id = '00000000-0000-4000-8000-0000000000aa';
                                                              -- ERROR: permission denied for table/column user_settings
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000aa","role":"authenticated"}', true);
truncate public.transactions;                                  -- ERROR: permission denied for table transactions
rollback;
```

As service_role: can use the server-only tables.

```sql
begin;
set local role service_role;
select count(*) from public.line_processed_messages;           -- returns a number, no error
select count(*) from public.line_link_attempts;                -- returns a number, no error
rollback;
```

## 4. issue_link_code

A new account has no settings row. Calling it as authenticated must create one **without** goals, which is the blank
row the app has to treat as blank (see `isBlankState`).

```sql
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000bb","role":"authenticated"}', true);
select public.issue_link_code('ABCD1234', now() + interval '10 minutes');
select user_id, plan_start_month, line_link_code is not null as has_code from public.user_settings;  -- one row, has_code true
select count(*) from public.goals;                                                                  -- 0
rollback;
```

An expired or too-short code must fail. Both calls need `auth.uid()`, so run each inside its own authenticated block
(run `rollback;` by itself after the error):

```sql
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000bb","role":"authenticated"}', true);
select public.issue_link_code('abc', now() + interval '1 minute');   -- ERROR: invalid link code
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000bb","role":"authenticated"}', true);
select public.issue_link_code('ABCD1234', now() - interval '1 minute');   -- ERROR: invalid expiry
rollback;
```

## 5. register_link_failure behavior

Run as service_role. Every block of this section starts with `set local role service_role;`, so the session you run it
in must be allowed to switch to that role: the SQL editor's default `postgres` role is, a connection as `authenticated`,
`anon` or a custom login role is not (it fails with `permission denied to set role "service_role"`). Sections 3 and 5
need this; if your session cannot, run them from the SQL editor instead. The limiter counts the attempt before the code is checked. With the defaults (5 per user per 900 s,
30 global) expect the sequence 1, 2, 3, 4, 5, then 6 and 7 (above 5 means blocked).

```sql
begin;
set local role service_role;
select public.register_link_failure('Utest') as n from generate_series(1, 7);      -- 1,2,3,4,5,6,7
select public.release_link_attempt('Utest');
select failures from public.line_link_attempts where line_user_id = 'Utest';       -- no row
select failures from public.line_link_attempts where line_user_id = '__global__';  -- 6 or fewer, never negative
rollback;
```

As authenticated the same call must be refused:

```sql
begin;
set local role authenticated;
select public.register_link_failure('Utest');                  -- ERROR: permission denied for function register_link_failure
rollback;
```

This is the check for the earlier review concern (S1): the function must succeed as service_role although the table
has no policy. If it fails with a row level security error, the function owner lacks BYPASSRLS; run
`alter function public.register_link_failure(text,int,int,int) owner to postgres;` and repeat.

## 6. replace_all_state dry run (always rolled back) (DEPRECATED, optional)

> **Deprecated, unused by the app.** Since the owner decision after review round 11, import, reset and the local to cloud
> upload no longer call `replace_all_state`. They use the normal diff save (upserts of changed rows, deletes of rows the
> tab knows), so rows created by LINE or another device are never wiped. The function stays in the database only
> because migration `20261124000300` is already part of the history; nothing calls it. Run this section only if you
> want to check that the old function still behaves, and skip it otherwise.
>
> What to check instead for import and reset (manual, with the app): in cloud mode create a row through LINE after
> loading the page, then import a file or reset. The LINE row must still exist after a reload. Closing the page in the
> middle of a large import can leave old and new rows mixed in the cloud (the save is not one transaction); importing
> the same file again completes it. Run `select count(*) from public.debts where user_id = '<id>';` before and after to
> see it.

Replaces user A's data inside a transaction and rolls it back, so nothing persists. The settings row must be created
or updated, children inserted, and the LINE columns untouched.

Self-contained: as postgres it first plants a stale debt and a LINE user id for user A, so the counts below prove the
old rows were replaced and the LINE column survived, whatever the account held before (everything is rolled back).

```sql
begin;
insert into public.user_settings (user_id, plan_start_month, line_user_id)
values ('00000000-0000-4000-8000-0000000000aa', '2026-10', 'U-dry-run-line')
on conflict (user_id) do update set line_user_id = 'U-dry-run-line';
insert into public.debts (id, user_id, code, name, provider, debt_group, monthly_payment_satang, remaining_installments, first_due_month)
values ('99999999-9999-4999-8999-999999999999', '00000000-0000-4000-8000-0000000000aa', 'STALE-1', 'เก่า', '-', 'other', 1, 1, '2026-10')
on conflict (id) do nothing;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000aa","role":"authenticated"}', true);

select public.replace_all_state($json$
{
  "settings": {"gross_salary_satang": 3000000, "net_salary_satang": 2500000, "pvd_monthly_satang": 0,
    "opening_savings_satang": 100, "min_reserve_satang": 0, "extra_income_monthly_satang": 0,
    "car_full_payment_satang": 0, "plan_start_month": "2026-11", "salary_day": 25, "savings_plan_day": null,
    "baseline_debt_satang": 0, "custom_categories": []},
  "budget_items": [],
  "debts": [{"id": "11111111-1111-4111-8111-111111111111", "code": "PN-001", "name": "ทดสอบ", "provider": "-",
    "debt_group": "other", "monthly_payment_satang": 100000, "remaining_installments": 3, "total_installments": 3,
    "first_due_month": "2026-11", "due_day": null, "apr_percent": null, "allow_partial": false, "short_term": true,
    "created_at": "2026-11-01T00:00:00Z"}],
  "receivables": [], "goals": [], "transactions": [],
  "debt_payments": [{"id": "22222222-2222-4222-8222-222222222222", "debt_id": "11111111-1111-4111-8111-111111111111",
    "month": "2026-11", "kind": "installment", "amount_satang": 100000, "discount_satang": 0,
    "paid_at": "2026-11-24T10:00:00+07:00", "note": "", "voided_at": null, "source": "web"}],
  "receivable_repayments": []
}
$json$::jsonb);

select count(*) from public.debts where user_id = '00000000-0000-4000-8000-0000000000aa';           -- 1 (STALE-1 is gone)
select count(*) from public.debt_payments where user_id = '00000000-0000-4000-8000-0000000000aa';    -- 1
select net_salary_satang, line_user_id from public.user_settings
where user_id = '00000000-0000-4000-8000-0000000000aa';                                                -- 2500000, U-dry-run-line
rollback;
```

Failure cases, each must raise and leave nothing behind. Run each one alone in its own transaction, then `rollback;`
by itself (the error aborts the transaction). Template, here for the duplicate installment case, which has two
payment objects for the same debt and month:

```sql
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000aa","role":"authenticated"}', true);
select public.replace_all_state($json$
{ "settings": {"gross_salary_satang": 0, "net_salary_satang": 0, "pvd_monthly_satang": 0, "opening_savings_satang": 0,
    "min_reserve_satang": 0, "extra_income_monthly_satang": 0, "car_full_payment_satang": 0,
    "plan_start_month": "2026-11", "salary_day": null, "savings_plan_day": null, "baseline_debt_satang": 0,
    "custom_categories": []},
  "budget_items": [], "receivables": [], "goals": [], "transactions": [], "receivable_repayments": [],
  "debts": [{"id": "11111111-1111-4111-8111-111111111111", "code": "PN-001", "name": "ทดสอบ", "provider": "-",
    "debt_group": "other", "monthly_payment_satang": 100000, "remaining_installments": 3, "total_installments": 3,
    "first_due_month": "2026-11", "due_day": null, "apr_percent": null, "allow_partial": false, "short_term": true,
    "created_at": "2026-11-01T00:00:00Z"}],
  "debt_payments": [
    {"id": "22222222-2222-4222-8222-222222222222", "debt_id": "11111111-1111-4111-8111-111111111111", "month": "2026-11",
     "kind": "installment", "amount_satang": 100000, "discount_satang": 0, "paid_at": "2026-11-24T10:00:00+07:00",
     "note": "", "voided_at": null, "source": "web"},
    {"id": "33333333-3333-4333-8333-333333333333", "debt_id": "11111111-1111-4111-8111-111111111111", "month": "2026-11",
     "kind": "installment", "amount_satang": 100000, "discount_satang": 0, "paid_at": "2026-11-24T11:00:00+07:00",
     "note": "", "voided_at": null, "source": "web"}]
}
$json$::jsonb);                                                -- ERROR 23505
rollback;   -- run this on its own after the error
```

The other cases reuse the same block with one change each:

* two active installments for one debt and month (`unique index debt_payments_one_installment_per_month`): duplicate the payment object with a new id, expect `23505`.
* `"remaining_installments": 2147483648`, expect `22003 integer out of range`.
* `"monthly_payment_satang": -1`, expect check violation `23514`.
* a payment whose `debt_id` is not in `debts`, expect `23503` (raised by `assert_same_owner` since 20261124000700).
* a repayment above the principal of its receivable, expect `23514`.
* as service_role or anon the call must fail with `not authenticated` or a permission error.

## 7. assert_same_owner and the repayment cap (20261124000700)

As user A, with a debt owned by B present (insert it as postgres first), try to insert a `debt_payments` row for B's
debt with `user_id` of A. Expect SQLSTATE **23503** (`parent row belongs to another user or does not exist`), not
P0001: the app classifies 23503 as a refused row and P0001 only defensively. Inserting a `debt_payments` row whose
`debt_id` does not exist at all must give the same 23503. Do it inside `begin; set local role authenticated; ...`
as in the blocks above, and run `rollback;` on its own after the error (and delete B's debt afterwards if you inserted it
outside a transaction).

```sql
select proname, prosrc like '%23503%' as raises_23503 from pg_proc where proname = 'assert_same_owner';   -- true
select tgname from pg_trigger where tgrelid = 'public.receivable_repayments'::regclass and not tgisinternal order by tgname;
                                                    -- receivable_repayments_same_owner, then receivable_repayments_within_principal
select column_name from information_schema.columns
where table_name = 'line_processed_messages' and column_name = 'save_started_at';                          -- one row
```

Repayment cap. Set up the receivable first, as postgres (the default SQL editor role), and keep it inside the same
transaction as the steps below (a `begin;` here, `rollback;` at the very end), so nothing is left behind:

```sql
begin;
insert into public.receivables (id, user_id, person, principal_satang, lent_on)
values ('44444444-4444-4444-8444-444444444444', '00000000-0000-4000-8000-0000000000aa', 'ทดสอบ', 50000, '2026-11-01');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000aa","role":"authenticated"}', true);
insert into public.receivable_repayments (id, user_id, receivable_id, amount_satang, received_on)
values ('55555555-5555-4555-8555-555555555551', '00000000-0000-4000-8000-0000000000aa', '44444444-4444-4444-8444-444444444444', 30000, '2026-11-02');  -- succeeds
insert into public.receivable_repayments (id, user_id, receivable_id, amount_satang, received_on)
values ('55555555-5555-4555-8555-555555555552', '00000000-0000-4000-8000-0000000000aa', '44444444-4444-4444-8444-444444444444', 30000, '2026-11-03');  -- ERROR 23514 (30000 + 30000 > 50000)
rollback;   -- run on its own after the error
```

The steps in prose, for the variants (re-create the receivable and the first 30000 repayment each time, since the
`rollback;` above removes them): as user A with a receivable of 50000 satang, insert a repayment of 30000, then another of 30000. Expect the
second to fail with SQLSTATE **23514** `repayments exceed the amount lent`. A repayment of 20000 succeeds. Updating a
repayment to `voided_at = now()` always succeeds, and after voiding the 30000 one a new 30000 succeeds. Two sessions
inserting 30000 at the same time: one waits for the other (row lock on the receivable) and then fails with 23514.

## 8. MAINTAIN, release_link_attempt, principal guard (20261124000800)

Run this migration on a throwaway project first. On Postgres < 17 the MAINTAIN block is skipped silently (no error).

**8.1 MAINTAIN (Postgres 17 only).**

```sql
select current_setting('server_version_num')::int >= 170000 as is_pg17;
select has_table_privilege('authenticated', 'public.debts', 'MAINTAIN') as auth_maintain,
       has_table_privilege('anon', 'public.debts', 'MAINTAIN') as anon_maintain;     -- false, false
select count(*) from pg_default_acl d, aclexplode(d.defaclacl) a
where d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype = 'r'
  and a.privilege_type = 'MAINTAIN' and a.grantee in (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid);   -- 0   (a role missing on this server raises; on Supabase all exist)
begin; set local role authenticated; reindex table public.debts; rollback;            -- ERROR permission denied for table debts (with MAINTAIN it would succeed; `reindex index public.debts_pkey` gives permission denied for index debts_pkey, `cluster public.debts using debts_pkey` gives permission denied for table debts)
-- the two has_table_privilege lines above are the real assertion (VACUUM cannot run inside a transaction block)
```

On PG < 17 the first query is false and the rest is not applicable (the `MAINTAIN` privilege name is invalid there).

**8.2 release_link_attempt is idempotent.** Run as postgres inside a transaction.

```sql
begin;
delete from public.line_link_attempts;
select public.register_link_failure('Uaaa');   -- 1
select public.register_link_failure('Ubbb');   -- 1
select line_user_id, failures from public.line_link_attempts order by 1;   -- __global__ 2, Uaaa 1, Ubbb 1
select public.release_link_attempt('Uaaa');
select public.release_link_attempt('Uaaa');    -- repeated call
select public.release_link_attempt('Unever');  -- never counted
select line_user_id, failures from public.line_link_attempts order by 1;   -- __global__ 1, Ubbb 1  (not 0)
rollback;
```

**8.3 Lowering the amount lent below the repayments received.**

```sql
begin;
insert into public.receivables (id, user_id, person, principal_satang, lent_on)
values ('44444444-4444-4444-8444-444444444444', '00000000-0000-4000-8000-0000000000aa', 'ทดสอบ', 50000, '2026-11-01');
insert into public.receivable_repayments (id, user_id, receivable_id, amount_satang, received_on)
values ('55555555-5555-4555-8555-555555555551', '00000000-0000-4000-8000-0000000000aa', '44444444-4444-4444-8444-444444444444', 30000, '2026-11-02');
update public.receivables set principal_satang = 50000 where id = '44444444-4444-4444-8444-444444444444';   -- OK (unchanged)
update public.receivables set principal_satang = 30000 where id = '44444444-4444-4444-8444-444444444444';   -- OK (equal to repaid)
update public.receivables set principal_satang = 29999 where id = '44444444-4444-4444-8444-444444444444';   -- ERROR 23514 amount lent is below the repayments already received
rollback;   -- run on its own after the error
```

Variant: void the repayment first (`update public.receivable_repayments set voided_at = now() where id = '5555...551'`), then
`principal_satang = 1` succeeds. Raising the principal always succeeds.

## 8A. debts.paid_on_behalf (20261124000900)

```sql
select column_name, data_type, is_nullable, column_default from information_schema.columns
where table_schema = 'public' and table_name = 'debts' and column_name = 'paid_on_behalf';   -- boolean, NO, false
-- re-running the migration is a no-op (add column if not exists). Existing rows read false.
select count(*) from public.debts where paid_on_behalf is distinct from false;   -- 0 before any user sets the flag
```

## 9. Cleanup

**Throwaway project only.** This really deletes (it is not rolled back) the two test users created above, by id, and
whatever cascades from them. Never run it on a project that holds real accounts.

```sql
begin;
delete from auth.users where id in ('00000000-0000-4000-8000-0000000000aa', '00000000-0000-4000-8000-0000000000bb');
select count(*) from auth.users where id in ('00000000-0000-4000-8000-0000000000aa', '00000000-0000-4000-8000-0000000000bb');  -- 0
commit;   -- replace with `rollback;` to inspect without deleting
```
