-- LeadsGeeks CRM · fixes from the database security test of Dec 17, 2026
--
--   C1  profiles_guard: people who are not admins may change only their own name (not role, active, email, ...).
--   H1  mfa_ok() requires an active profile, so a deactivated person reads nothing, anywhere.
--       my_active() lets the app tell "deactivated" apart from "not verified yet" and show the right screen.
--   H3  accounts_guard: approval and team assignment are enforced by the database, not only by the screens.
--   H4  accounts_read checks the row's own team columns first, so the row being inserted is readable.
--   M2  nobody inserts notifications from the browser any more; the server writes them after its own checks.
--   M3  change_log rows are always written as yourself, and never by sales.
--   M4  notes: only the author (or an admin) edits a note's text; others may only tick, pin or reply.
--   M5  report PDFs can be replaced (storage UPDATE policy).
--   L4  a report row must point at a file inside its own account's folder.
--
-- "Called from the app by a signed-in person" below means auth.jwt() ->> 'role' = 'authenticated'.
-- The service role (server code after its own checks) and the database owner are not limited by the guards.

-- ---------------------------------------------------------------- H1: deactivated means no access at all
create or replace function mfa_ok() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select auth.uid() is not null
    and exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active)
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

-- true when the signed-in person has an active profile (false when deactivated or missing)
create or replace function my_active() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select active from profiles where id = auth.uid()), false)
$$;
revoke execute on function my_active() from public, anon;
grant execute on function my_active() to authenticated;

-- ---------------------------------------------------------------- C1: profiles_guard
create or replace function profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'authenticated' or is_admin() then
    return new;
  end if;
  -- everything except the name must stay as it is (covers role, active, email, id, username, department, ...)
  if (to_jsonb(new) - 'name') is distinct from (to_jsonb(old) - 'name') then
    raise exception 'Only an admin can change that' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function profiles_guard() from public, anon, authenticated;
drop trigger if exists profiles_guard on profiles;
create trigger profiles_guard before update on profiles for each row execute function profiles_guard();

-- ---------------------------------------------------------------- H3: accounts_guard
create or replace function accounts_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  resubmit boolean;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'authenticated' or is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- everything a non-admin creates waits for an admin, and is recorded as theirs
    new.approval := 'pending';
    new.approval_decided_by := null;
    new.approval_decided_at := null;
    new.approval_reason := null;
    new.approval_requested_by := auth.uid();
    new.approval_requested_at := now();
    new.created_by := auth.uid();
    if my_role() = 'cs' then
      new.cs_id := auth.uid();
    end if;
    return new;
  end if;

  -- UPDATE: the only approval change a non-admin may make is Resubmit (rejected -> pending), by the original requester
  resubmit := old.approval = 'rejected' and new.approval = 'pending' and old.approval_requested_by = auth.uid();
  if new.approval is distinct from old.approval and not resubmit then
    raise exception 'Only an admin can approve or reject an account' using errcode = '42501';
  end if;
  if (new.approval_requested_at is distinct from old.approval_requested_at
      or new.approval_reason is distinct from old.approval_reason) and not resubmit then
    raise exception 'Only an admin can change the approval' using errcode = '42501';
  end if;
  if new.approval_decided_by is distinct from old.approval_decided_by
     or new.approval_decided_at is distinct from old.approval_decided_at
     or new.approval_requested_by is distinct from old.approval_requested_by
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
     or new.id is distinct from old.id then
    raise exception 'Only an admin can change that' using errcode = '42501';
  end if;
  if (new.cs_id is distinct from old.cs_id
      or new.lead_id is distinct from old.lead_id
      or new.sales_id is distinct from old.sales_id) and not sees_all() then
    raise exception 'Only admins and team leads can reassign an account' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function accounts_guard() from public, anon, authenticated;
drop trigger if exists accounts_guard on accounts;
create trigger accounts_guard before insert or update on accounts for each row execute function accounts_guard();

-- ---------------------------------------------------------------- H4: accounts_read checks the row itself first
drop policy accounts_read on accounts;
create policy accounts_read on accounts for select to authenticated using (
  mfa_ok() and (
    sees_all() or cs_id = auth.uid() or lead_id = auth.uid() or sales_id = auth.uid() or on_team(id)
  )
);

-- ---------------------------------------------------------------- M2: notifications are written by the server only
drop policy if exists notif_insert on notifications;

-- ---------------------------------------------------------------- M3: change_log
alter table change_log alter column by set default auth.uid();
drop policy changes_insert on change_log;
create policy changes_insert on change_log for insert to authenticated
  with check (by = auth.uid() and can_see(account_id) and my_role() <> 'sales');

-- ---------------------------------------------------------------- M4: notes
create or replace function notes_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'authenticated' then
    return new;
  end if;
  if new.author is distinct from old.author
     or new.account_id is distinct from old.account_id
     or new.created_at is distinct from old.created_at
     or new.id is distinct from old.id then
    raise exception 'A note''s author, account and date cannot change' using errcode = '42501';
  end if;
  if old.author = auth.uid() or is_admin() then
    return new;
  end if;
  -- everyone else on the account may only tick a request done, pin, or reply
  if (to_jsonb(new) - array['status', 'done_at', 'pinned', 'reply'])
     is distinct from (to_jsonb(old) - array['status', 'done_at', 'pinned', 'reply']) then
    raise exception 'Only the author can edit this note' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function notes_guard() from public, anon, authenticated;
drop trigger if exists notes_guard on notes;
create trigger notes_guard before update on notes for each row execute function notes_guard();

drop policy notes_update on notes;
create policy notes_update on notes for update to authenticated
  using (can_see(account_id) and (not is_private or author = auth.uid()) and my_role() <> 'sales')
  with check (can_see(account_id) and (not is_private or author = auth.uid()) and my_role() <> 'sales');

-- ---------------------------------------------------------------- M5 + L4: reports
drop policy reports_write on reports;
create policy reports_write on reports for all to authenticated
  using (is_admin() or (my_role() = 'backend' and on_team(account_id)))
  with check ((is_admin() or (my_role() = 'backend' and on_team(account_id))) and file_path like account_id::text || '/%');

drop policy if exists reports_bucket_update on storage.objects;
create policy reports_bucket_update on storage.objects for update to authenticated
  using (bucket_id = 'reports' and mfa_ok() and (is_admin() or (my_role() = 'backend' and on_team((storage.foldername(name))[1]::uuid))))
  with check (bucket_id = 'reports' and mfa_ok() and (is_admin() or (my_role() = 'backend' and on_team((storage.foldername(name))[1]::uuid))));
