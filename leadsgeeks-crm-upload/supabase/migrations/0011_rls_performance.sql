-- Speed up row-level security without changing who can see or change what.
--
-- Before: policies called can_see(account_id), on_team(...), billing_ok(...), sees_all(), my_role(), mfa_ok() on
-- every row, and each of those re-ran mfa_ok() (profile, 2FA factor, JWT and session-pass lookups). Reading the
-- 2,068 checklist rows took 1.1 s for an admin and 5.2 s for a CS person.
-- After: the per-person checks run once per query ("(select f())" is an initplan), and the accounts a person may
-- see are worked out once per query by the set-returning functions below and matched with a hashed lookup.
--
-- Same rules as before (from the live policies on 2026-12-18):
--   can_see(acc)    = mfa_ok and (sees_all or cs/lead/sales of acc or backend on acc)  -> visible_account_ids()
--   on_team(acc)    = mfa_ok and (cs/lead of acc or backend on acc)                     -> team_account_ids()
--   billing_ok(acc) = mfa_ok and (admin or cs of acc)                                   -> is_admin() / cs_account_ids()
-- sees_all(), is_admin() and my_role() already include mfa_ok() (my_role() is null without it).
-- The old helper functions stay as they are (triggers and other code may use them).
--
-- "ALL" write policies on tables that also have a read policy are split into INSERT / UPDATE / DELETE so a SELECT
-- is checked against one policy. Every write rule is a subset of that table's read rule, so reads are unchanged.

-- ------------------------------------------------------------------ helpers
create or replace function visible_account_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id from accounts a
  where (select mfa_ok())
    and ((select sees_all())
      or a.cs_id = (select auth.uid()) or a.lead_id = (select auth.uid()) or a.sales_id = (select auth.uid())
      or exists (select 1 from account_backend b where b.account_id = a.id and b.user_id = (select auth.uid())))
$$;

create or replace function team_account_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id from accounts a
  where (select mfa_ok()) and (a.cs_id = (select auth.uid()) or a.lead_id = (select auth.uid()))
  union
  select b.account_id from account_backend b
  where (select mfa_ok()) and b.user_id = (select auth.uid())
$$;

create or replace function cs_account_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id from accounts a where (select mfa_ok()) and a.cs_id = (select auth.uid())
$$;

revoke all on function visible_account_ids() from public, anon;
revoke all on function team_account_ids() from public, anon;
revoke all on function cs_account_ids() from public, anon;
grant execute on function visible_account_ids() to authenticated;
grant execute on function team_account_ids() to authenticated;
grant execute on function cs_account_ids() to authenticated;

-- ------------------------------------------------------------------ accounts
drop policy if exists accounts_read on accounts;
create policy accounts_read on accounts for select to authenticated using (
  (select mfa_ok()) and ((select sees_all())
    or cs_id = (select auth.uid()) or lead_id = (select auth.uid()) or sales_id = (select auth.uid())
    or id in (select team_account_ids()))
);
drop policy if exists accounts_insert on accounts;
create policy accounts_insert on accounts for insert to authenticated
  with check ((select my_role()) = any (array['admin'::user_role, 'lead'::user_role, 'cs'::user_role]));
drop policy if exists accounts_update on accounts;
create policy accounts_update on accounts for update to authenticated
  using ((select sees_all()) or id in (select team_account_ids()))
  with check ((select sees_all()) or id in (select team_account_ids()));
drop policy if exists accounts_delete on accounts;
create policy accounts_delete on accounts for delete to authenticated using ((select is_admin()));

-- ------------------------------------------------------------------ account_backend
drop policy if exists backend_read on account_backend;
create policy backend_read on account_backend for select to authenticated using (account_id in (select visible_account_ids()));
drop policy if exists backend_write on account_backend;
create policy backend_insert on account_backend for insert to authenticated with check ((select sees_all()));
create policy backend_update on account_backend for update to authenticated using ((select sees_all())) with check ((select sees_all()));
create policy backend_delete on account_backend for delete to authenticated using ((select sees_all()));

-- ------------------------------------------------------------------ account_contacts
drop policy if exists contacts_read on account_contacts;
create policy contacts_read on account_contacts for select to authenticated using (account_id in (select visible_account_ids()));
drop policy if exists contacts_write on account_contacts;
create policy contacts_insert on account_contacts for insert to authenticated
  with check ((select sees_all()) or account_id in (select team_account_ids()));
create policy contacts_update on account_contacts for update to authenticated
  using ((select sees_all()) or account_id in (select team_account_ids()))
  with check ((select sees_all()) or account_id in (select team_account_ids()));
create policy contacts_delete on account_contacts for delete to authenticated
  using ((select sees_all()) or account_id in (select team_account_ids()));

-- ------------------------------------------------------------------ app_settings
drop policy if exists settings_read on app_settings;
create policy settings_read on app_settings for select to authenticated using ((select mfa_ok()));
drop policy if exists settings_admin on app_settings;
create policy settings_insert on app_settings for insert to authenticated with check ((select is_admin()));
create policy settings_update on app_settings for update to authenticated using ((select is_admin())) with check ((select is_admin()));
create policy settings_delete on app_settings for delete to authenticated using ((select is_admin()));

-- ------------------------------------------------------------------ billing, payments, upsells (admin + the account's CS owner only)
drop policy if exists billing_rw on billing;
create policy billing_rw on billing for all to authenticated
  using ((select is_admin()) or account_id in (select cs_account_ids()))
  with check ((select is_admin()) or account_id in (select cs_account_ids()));
drop policy if exists payments_rw on payments;
create policy payments_rw on payments for all to authenticated
  using ((select is_admin()) or account_id in (select cs_account_ids()))
  with check ((select is_admin()) or account_id in (select cs_account_ids()));
drop policy if exists upsells_rw on upsells;
create policy upsells_rw on upsells for all to authenticated
  using ((select is_admin()) or account_id in (select cs_account_ids()))
  with check ((select is_admin()) or account_id in (select cs_account_ids()));

-- ------------------------------------------------------------------ change_log
drop policy if exists changes_read on change_log;
create policy changes_read on change_log for select to authenticated using (account_id in (select visible_account_ids()));
drop policy if exists changes_insert on change_log;
create policy changes_insert on change_log for insert to authenticated with check (
  by = (select auth.uid()) and account_id in (select visible_account_ids()) and (select my_role()) <> 'sales'::user_role
);

-- ------------------------------------------------------------------ checklist_items
drop policy if exists checklist_read on checklist_items;
create policy checklist_read on checklist_items for select to authenticated using (account_id in (select visible_account_ids()));
drop policy if exists checklist_write on checklist_items;
create policy checklist_insert on checklist_items for insert to authenticated
  with check ((select sees_all()) or account_id in (select team_account_ids()));
create policy checklist_update on checklist_items for update to authenticated
  using ((select sees_all()) or account_id in (select team_account_ids()))
  with check ((select sees_all()) or account_id in (select team_account_ids()));
create policy checklist_delete on checklist_items for delete to authenticated
  using ((select sees_all()) or account_id in (select team_account_ids()));

-- ------------------------------------------------------------------ checklist_logins, login_reveals
drop policy if exists logins_rw on checklist_logins;
create policy logins_rw on checklist_logins for all to authenticated
  using ((select is_admin()) or account_id in (select team_account_ids()))
  with check ((select is_admin()) or account_id in (select team_account_ids()));
drop policy if exists reveals_read on login_reveals;
create policy reveals_read on login_reveals for select to authenticated
  using ((select is_admin()) or account_id in (select team_account_ids()));
drop policy if exists reveals_insert on login_reveals;
create policy reveals_insert on login_reveals for insert to authenticated with check (
  user_id = (select auth.uid()) and (select mfa_ok()) and ((select is_admin()) or account_id in (select team_account_ids()))
);

-- ------------------------------------------------------------------ notes
drop policy if exists notes_read on notes;
create policy notes_read on notes for select to authenticated
  using (account_id in (select visible_account_ids()) and ((not is_private) or author = (select auth.uid())));
drop policy if exists notes_insert on notes;
create policy notes_insert on notes for insert to authenticated with check (
  author = (select auth.uid()) and (select mfa_ok()) and account_id in (select visible_account_ids()) and (select my_role()) <> 'sales'::user_role
);
drop policy if exists notes_update on notes;
create policy notes_update on notes for update to authenticated
  using (account_id in (select visible_account_ids()) and ((not is_private) or author = (select auth.uid())) and (select my_role()) <> 'sales'::user_role)
  with check (account_id in (select visible_account_ids()) and ((not is_private) or author = (select auth.uid())) and (select my_role()) <> 'sales'::user_role);
drop policy if exists notes_delete on notes;
create policy notes_delete on notes for delete to authenticated
  using ((select mfa_ok()) and (author = (select auth.uid()) or (select is_admin())));

-- ------------------------------------------------------------------ notifications
drop policy if exists notif_own on notifications;
create policy notif_own on notifications for select to authenticated using (user_id = (select auth.uid()) and (select mfa_ok()));
drop policy if exists notif_update on notifications;
create policy notif_update on notifications for update to authenticated using (user_id = (select auth.uid()) and (select mfa_ok()));

-- ------------------------------------------------------------------ profiles
drop policy if exists profiles_read on profiles;
create policy profiles_read on profiles for select to authenticated using ((select mfa_ok()));
drop policy if exists profiles_admin_write on profiles;
create policy profiles_admin_insert on profiles for insert to authenticated with check ((select is_admin()) and (select mfa_ok()));
create policy profiles_admin_update on profiles for update to authenticated
  using ((select is_admin()) and (select mfa_ok())) with check ((select is_admin()) and (select mfa_ok()));
create policy profiles_admin_delete on profiles for delete to authenticated using ((select is_admin()) and (select mfa_ok()));
drop policy if exists profiles_self_update on profiles;
create policy profiles_self_update on profiles for update to authenticated
  using (id = (select auth.uid()) and (select mfa_ok()))
  with check (id = (select auth.uid()) and (select mfa_ok()) and role = (select p.role from profiles p where p.id = (select auth.uid())));

-- ------------------------------------------------------------------ reports
drop policy if exists reports_read on reports;
create policy reports_read on reports for select to authenticated using (account_id in (select visible_account_ids()));
drop policy if exists reports_write on reports;
create policy reports_insert on reports for insert to authenticated with check (
  ((select is_admin()) or ((select my_role()) = 'backend'::user_role and account_id in (select team_account_ids())))
  and file_path like account_id::text || '/%'
);
create policy reports_update on reports for update to authenticated
  using ((select is_admin()) or ((select my_role()) = 'backend'::user_role and account_id in (select team_account_ids())))
  with check (
    ((select is_admin()) or ((select my_role()) = 'backend'::user_role and account_id in (select team_account_ids())))
    and file_path like account_id::text || '/%'
  );
create policy reports_delete on reports for delete to authenticated
  using ((select is_admin()) or ((select my_role()) = 'backend'::user_role and account_id in (select team_account_ids())));

-- ------------------------------------------------------------------ security_log
drop policy if exists security_log_read on security_log;
create policy security_log_read on security_log for select to authenticated
  using ((select mfa_ok()) and (user_id = (select auth.uid()) or (select is_admin())));

-- ------------------------------------------------------------------ indexes for foreign keys without one
create index if not exists accounts_sales_id_idx on accounts (sales_id);
create index if not exists accounts_created_by_idx on accounts (created_by);
create index if not exists accounts_approval_requested_by_idx on accounts (approval_requested_by);
create index if not exists accounts_approval_decided_by_idx on accounts (approval_decided_by);
create index if not exists app_settings_updated_by_idx on app_settings (updated_by);
create index if not exists change_log_by_idx on change_log (by);
create index if not exists checklist_items_updated_by_idx on checklist_items (updated_by);
create index if not exists checklist_logins_updated_by_idx on checklist_logins (updated_by);
create index if not exists login_reveals_user_id_idx on login_reveals (user_id);
create index if not exists notes_author_idx on notes (author);
create index if not exists notifications_account_id_idx on notifications (account_id);
create index if not exists payments_collected_by_idx on payments (collected_by);
create index if not exists reports_uploaded_by_idx on reports (uploaded_by);
create index if not exists security_log_by_idx on security_log (by);
create index if not exists upsells_account_id_idx on upsells (account_id);
create index if not exists upsells_sold_by_idx on upsells (sold_by);
-- account_backend: user_id and account_id are each indexed already; this one serves "my accounts" lookups
create index if not exists account_backend_user_account_idx on account_backend (user_id, account_id);
