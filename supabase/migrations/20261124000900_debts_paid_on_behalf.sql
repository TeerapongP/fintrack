-- Debts can be flagged "paid on behalf" (the owner pays an instalment for someone who transfers the money back). The flag only changes
-- the debt-burden ratio (DTI) in the app; cash out still counts the payment. Earlier migrations are never edited: this one is safe to re-run.
-- Existing rows get false. RLS and the table grants (20261124000400) are table level, so the new column needs no grant of its own.
-- replace_all_state (deprecated, not called by the app) lists the debts columns explicitly and is left as is: it does not carry this column.
alter table public.debts add column if not exists paid_on_behalf boolean not null default false;
