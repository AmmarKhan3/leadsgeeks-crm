-- LeadsGeeks CRM · fixes from the live escalation test of Dec 17, 2026 (second round)
--
--   1. accounts_guard: only an admin can make someone who is not Customer Success the CS owner.
--      The CS owner sees the account's billing (billing_ok), so before this a team lead could write
--      their own id into cs_id and see billing. Now, for everyone but admins, a new or changed
--        cs_id    must be empty or an active profile with role 'cs'
--        lead_id  must be empty or an active profile with role 'lead'
--        sales_id must be empty or an active profile with role 'sales'
--      on INSERT and on UPDATE. A value that is not changed is left alone, so an admin's choice stays.
--   2. Repair the login "ammar.khan": it was created through the team-admin function before that function
--      wrote the profile itself, so the profile came out as role cs, no username and no department.
--      It stays switched off (active = false): the owner activates it and sends the sign-in link.
--      handle_new_user is NOT changed: it must never read the role from user-editable metadata.

-- ---------------------------------------------------------------- 1: accounts_guard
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
  else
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
  end if;

  -- who may be put in each owner slot (checked only when the slot is set on INSERT or changed on UPDATE)
  if new.cs_id is not null and (tg_op = 'INSERT' or new.cs_id is distinct from old.cs_id)
     and not exists (select 1 from profiles p where p.id = new.cs_id and p.active and p.role = 'cs') then
    raise exception 'The CS owner must be an active Customer Success team member. Only an admin can choose someone else.' using errcode = '42501';
  end if;
  if new.lead_id is not null and (tg_op = 'INSERT' or new.lead_id is distinct from old.lead_id)
     and not exists (select 1 from profiles p where p.id = new.lead_id and p.active and p.role = 'lead') then
    raise exception 'The team lead must be an active team lead.' using errcode = '42501';
  end if;
  if new.sales_id is not null and (tg_op = 'INSERT' or new.sales_id is distinct from old.sales_id)
     and not exists (select 1 from profiles p where p.id = new.sales_id and p.active and p.role = 'sales') then
    raise exception 'The sales rep must be an active Sales team member. Only an admin can choose someone else.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function accounts_guard() from public, anon, authenticated;
drop trigger if exists accounts_guard on accounts;
create trigger accounts_guard before insert or update on accounts for each row execute function accounts_guard();

-- ---------------------------------------------------------------- 2: repair the half-made "ammar.khan" profile
-- Only touches that one login, and only while it is still in its half-made state (no username yet).
update profiles
set username = 'ammar.khan', name = 'Ammar Khan', role = 'admin', department = 'Leadership', active = false
where email = 'ammar.khan@users.leadsgeeks.internal' and username is null;
