-- LeadsGeeks CRM · required two-step verification, enforced by the database
--
-- A session counts as verified ("mfa_ok") when the user has a verified authenticator factor AND either
--   * the session's JWT is aal2 (Supabase TOTP verify), or
--   * the app recorded a pass for this exact session (emailed code, backup code or trusted browser),
--     in mfa_session_passes. Only the server (service role) writes that table.
-- Every row level security path below now requires mfa_ok(), so a stolen password alone reads nothing,
-- even when the API is called directly instead of through the app's screens.
--
-- Audit of every policy from 0001_init.sql / 0002_hardening.sql and how it is now gated:
--   helpers  my_role(), on_team(), can_see(), billing_ok()  -> "and mfa_ok()" added; is_admin() and sees_all() go through my_role()
--   profiles        profiles_read (was: true)                -> mfa_ok()
--                   profiles_admin_write                     -> is_admin() (gated) and mfa_ok()
--                   profiles_self_update (auth.uid())         -> and mfa_ok()
--   accounts        accounts_read / insert / update / delete -> can_see / my_role / sees_all / on_team / is_admin (all gated)
--   account_contacts contacts_read / contacts_write           -> can_see / sees_all / on_team (gated)
--   account_backend backend_read / backend_write             -> can_see / sees_all (gated)
--   checklist_items checklist_read / checklist_write         -> can_see / sees_all / on_team (gated)
--   checklist_logins logins_rw                                -> is_admin / on_team (gated)
--   login_reveals   reveals_read                             -> is_admin / on_team (gated)
--                   reveals_insert (auth.uid())               -> and mfa_ok()
--   reports         reports_read / reports_write             -> can_see / is_admin / my_role / on_team (gated)
--   billing, upsells, payments  *_rw                         -> billing_ok (gated)
--   notes           notes_read / notes_update                -> can_see (gated); notes_insert and notes_delete (auth.uid()) -> and mfa_ok()
--   change_log      changes_read / changes_insert            -> can_see (gated)
--   notifications   notif_own / notif_update (auth.uid())     -> and mfa_ok(); notif_insert (was: true) -> mfa_ok()
--   app_settings    settings_read (was: true)                -> mfa_ok(); settings_admin -> is_admin (gated)
--   storage.objects reports_bucket_read / write / delete     -> can_see / is_admin / my_role / on_team (gated) and mfa_ok()
--   new tables      security_log: read own or admin, mfa_ok(); mfa_* tables: no client policies at all (service role only)

-- ---------------------------------------------------------------- tables
create table mfa_session_passes (
  session_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  passed_at timestamptz not null default now(),
  method text not null check (method in ('email', 'backup', 'trusted'))
);
create index on mfa_session_passes (user_id);

create table mfa_email_codes (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index on mfa_email_codes (user_id, created_at desc);

create table mfa_backup_codes (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index on mfa_backup_codes (user_id);

-- failed code attempts, for the 5-per-10-minutes limit
create table mfa_attempts (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  ok boolean not null,
  at timestamptz not null default now()
);
create index on mfa_attempts (user_id, at desc);

-- sign-in methods, resets and backup-code changes, shown under Settings
create table security_log (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  text text not null,
  by uuid references auth.users (id) on delete set null,
  at timestamptz not null default now()
);
create index on security_log (user_id, at desc);

alter table mfa_session_passes enable row level security;
alter table mfa_email_codes enable row level security;
alter table mfa_backup_codes enable row level security;
alter table mfa_attempts enable row level security;
alter table security_log enable row level security;
-- no policies on the mfa_* tables: only the service role (server code) reads or writes them
revoke all on mfa_session_passes, mfa_email_codes, mfa_backup_codes, mfa_attempts from anon, authenticated;

-- ---------------------------------------------------------------- the check
create or replace function mfa_ok() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select auth.uid() is not null
    and exists (
      select 1 from auth.mfa_factors f
      where f.user_id = auth.uid() and f.status = 'verified' and f.factor_type = 'totp'
    )
    and (
      coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or exists (
        select 1 from public.mfa_session_passes p
        where p.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
          and p.user_id = auth.uid()
      )
    )
$$;
revoke execute on function mfa_ok() from public, anon;
grant execute on function mfa_ok() to authenticated;

-- ---------------------------------------------------------------- helpers now require a verified session
create or replace function my_role() returns user_role
language sql stable security definer set search_path = public as $$
  select role from profiles where id = auth.uid() and active and mfa_ok()
$$;

create or replace function on_team(acc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select mfa_ok() and (
    exists (select 1 from accounts a where a.id = acc and (a.cs_id = auth.uid() or a.lead_id = auth.uid()))
    or exists (select 1 from account_backend b where b.account_id = acc and b.user_id = auth.uid())
  )
$$;

create or replace function can_see(acc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select mfa_ok() and (
    sees_all() or on_team(acc) or exists (select 1 from accounts a where a.id = acc and a.sales_id = auth.uid())
  )
$$;

create or replace function billing_ok(acc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select mfa_ok() and (is_admin() or exists (select 1 from accounts a where a.id = acc and a.cs_id = auth.uid()))
$$;

-- ---------------------------------------------------------------- policies that used auth.uid() or true directly
drop policy profiles_read on profiles;
create policy profiles_read on profiles for select to authenticated using (mfa_ok());
drop policy profiles_admin_write on profiles;
create policy profiles_admin_write on profiles for all to authenticated using (is_admin() and mfa_ok()) with check (is_admin() and mfa_ok());
drop policy profiles_self_update on profiles;
create policy profiles_self_update on profiles for update to authenticated
  using (id = auth.uid() and mfa_ok())
  with check (id = auth.uid() and mfa_ok() and role = (select role from profiles p where p.id = auth.uid()));

drop policy reveals_insert on login_reveals;
create policy reveals_insert on login_reveals for insert to authenticated
  with check (user_id = auth.uid() and mfa_ok() and (is_admin() or on_team(account_id)));

drop policy notes_insert on notes;
create policy notes_insert on notes for insert to authenticated
  with check (author = auth.uid() and mfa_ok() and can_see(account_id) and my_role() <> 'sales');
drop policy notes_delete on notes;
create policy notes_delete on notes for delete to authenticated using (mfa_ok() and (author = auth.uid() or is_admin()));

drop policy notif_own on notifications;
create policy notif_own on notifications for select to authenticated using (user_id = auth.uid() and mfa_ok());
drop policy notif_update on notifications;
create policy notif_update on notifications for update to authenticated using (user_id = auth.uid() and mfa_ok());
drop policy notif_insert on notifications;
create policy notif_insert on notifications for insert to authenticated with check (mfa_ok());

drop policy settings_read on app_settings;
create policy settings_read on app_settings for select to authenticated using (mfa_ok());

drop policy reports_bucket_read on storage.objects;
create policy reports_bucket_read on storage.objects for select to authenticated
  using (bucket_id = 'reports' and mfa_ok() and can_see((storage.foldername(name))[1]::uuid));
drop policy reports_bucket_write on storage.objects;
create policy reports_bucket_write on storage.objects for insert to authenticated
  with check (bucket_id = 'reports' and mfa_ok() and (is_admin() or (my_role() = 'backend' and on_team((storage.foldername(name))[1]::uuid))));
drop policy reports_bucket_delete on storage.objects;
create policy reports_bucket_delete on storage.objects for delete to authenticated
  using (bucket_id = 'reports' and mfa_ok() and is_admin());

create policy security_log_read on security_log for select to authenticated
  using (mfa_ok() and (user_id = auth.uid() or is_admin()));
