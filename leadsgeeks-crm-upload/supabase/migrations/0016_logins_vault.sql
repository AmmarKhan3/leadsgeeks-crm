-- 0016: the logins vault. Additive only: new tables and functions, two columns relaxed on login_reveals, and two
-- triggers that close password requests. No existing client data is rewritten, and no existing policy changes.
--
-- Who can do what (checked here, in the database, whatever the screens do):
--   * admins, the client's team lead (lead_id) and its assigned backend people: see logins and open passwords;
--   * role cs on clients where they are the CS owner (cs_id): see name, type, page and username; passwords and
--     notes only while an admin's approval of their request for that client is open (1 hour from the decision,
--     by the database clock). This holds for role cs even when the person is also lead or backend there;
--   * sales, and anyone not on the client: nothing.
-- Everyone also needs an active profile, two-step verification passed (my_role() is null otherwise) and an open
-- session (session_live(), 0015).
--
-- The encrypted password and note live in vault_secrets, which signed-in users cannot read or write at all. The
-- only way to the ciphertext is vault_reveal(), which checks the rules above and writes the login_reveals row in
-- the same call. The app server encrypts and decrypts (VAULT_ENCRYPTION_KEY never reaches the database).

-- ---------------------------------------------------------------- tables

create table vault_logins (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  type text not null check (type in ('Website', 'GoHighLevel', 'Hosting', 'Domain', 'Google', 'Social', 'Ads', 'Other')),
  login_url text not null default '' check (login_url = '' or (login_url ~* '^https?://[^\s]+$' and length(login_url) <= 2000)),
  username text not null default '' check (length(username) <= 320),
  item_key text check (item_key is null or length(item_key) between 1 and 60),
  has_password boolean not null default false,
  has_note boolean not null default false,
  -- set by the spreadsheet upload, so sending the same rows again never adds them twice
  import_key text unique check (import_key is null or length(import_key) between 8 and 200),
  created_by uuid references profiles(id) default auth.uid(),
  updated_by uuid references profiles(id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index vault_logins_account on vault_logins(account_id);
create index vault_logins_item on vault_logins(account_id, item_key) where item_key is not null;
create index vault_logins_created_by on vault_logins(created_by);
create index vault_logins_updated_by on vault_logins(updated_by);

create table vault_secrets (
  login_id uuid primary key references vault_logins(id) on delete cascade,
  password_ciphertext text not null default '' check (length(password_ciphertext) <= 4000),
  note_ciphertext text not null default '' check (length(note_ciphertext) <= 12000),
  updated_at timestamptz not null default now()
);

create table login_requests (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  requested_by uuid not null references profiles(id) default auth.uid(),
  reason text not null check (length(btrim(reason)) between 1 and 200),
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'cancelled', 'ended')),
  requested_at timestamptz not null default now(),
  decided_by uuid references profiles(id),
  decided_at timestamptz,
  expires_at timestamptz,
  ended_at timestamptz,
  ended_reason text check (ended_reason is null or ended_reason in ('done', 'expired', 'cancelled', 'reassigned', 'role changed', 'deactivated')),
  check ((status = 'approved') = (expires_at is not null and decided_at is not null) or status in ('ended'))
);
-- at most one open request (waiting, or approved) per person per client
create unique index login_requests_one_open on login_requests(account_id, requested_by) where status in ('pending', 'approved');
create index login_requests_pending on login_requests(requested_at) where status = 'pending';
create index login_requests_by on login_requests(requested_by);
create index login_requests_account on login_requests(account_id);
create index login_requests_decided_by on login_requests(decided_by);

-- the reveal log now also names the vault login; the old checklist reveals keep their item_key
alter table login_reveals add column login_id uuid;
alter table login_reveals alter column item_key drop not null;
create index login_reveals_login on login_reveals(login_id) where login_id is not null;

-- ---------------------------------------------------------------- access helpers

-- 'open' (may open passwords), 'ask' (role cs on their own client: needs an approval), or null (nothing)
create or replace function vault_access(p_account uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when x.r is null then null
    when x.r = 'admin' then 'open'
    when x.r = 'cs' then case when exists (select 1 from accounts a where a.id = p_account and a.cs_id = auth.uid()) then 'ask' end
    when x.r in ('lead', 'backend') then case
      when exists (select 1 from accounts a where a.id = p_account and a.lead_id = auth.uid())
        or exists (select 1 from account_backend b where b.account_id = p_account and b.user_id = auth.uid()) then 'open' end
  end
  from (select my_role()::text as r) x
$$;

-- the clients whose logins (not passwords) the caller may see
create or replace function vault_account_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id from accounts a, (select my_role()::text as r) x
  where x.r = 'admin'
     or (x.r = 'cs' and a.cs_id = (select auth.uid()))
     or (x.r in ('lead', 'backend') and (a.lead_id = (select auth.uid())
         or exists (select 1 from account_backend b where b.account_id = a.id and b.user_id = (select auth.uid()))))
$$;

-- end of the caller's open approval for this client, or null (judged by the database clock)
create or replace function vault_approval_until(p_account uuid) returns timestamptz
language sql stable security definer set search_path = public, pg_temp as $$
  select max(r.expires_at) from login_requests r
  where r.account_id = p_account and r.requested_by = auth.uid() and r.status = 'approved' and r.expires_at > now()
    and vault_access(p_account) = 'ask'
$$;

-- ---------------------------------------------------------------- row level security

alter table vault_logins enable row level security;
alter table vault_secrets enable row level security;
alter table login_requests enable row level security;

create policy vault_logins_read on vault_logins for select to authenticated
  using (account_id in (select vault_account_ids()));
-- your own requests, and every request for admins
create policy login_requests_read on login_requests for select to authenticated
  using ((requested_by = (select auth.uid()) and (select my_role()) is not null) or (select is_admin()));

-- every change goes through the functions below; nobody signed in writes these tables directly
revoke all on vault_logins, vault_secrets, login_requests from anon, authenticated, public;
grant select on vault_logins, login_requests to authenticated;

-- ---------------------------------------------------------------- reading a password (the only way)

create or replace function vault_reveal(p_login uuid, p_action text)
returns table (login_url text, username text, password_ciphertext text, note_ciphertext text)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  l vault_logins;
  acc text;
  secret boolean := p_action in ('revealed the password', 'copied the password', 'revealed the note');
begin
  if p_action not in ('revealed the password', 'copied the password', 'revealed the note', 'copied the username', 'opened the login page') then
    raise exception 'Unknown action' using errcode = '22023';
  end if;
  if not session_live() then raise exception 'Not signed in' using errcode = '42501'; end if;
  select * into l from vault_logins v where v.id = p_login;
  if not found then raise exception 'No such login' using errcode = 'P0002'; end if;
  acc := vault_access(l.account_id);
  if acc is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  if secret and acc = 'ask' and vault_approval_until(l.account_id) is null then
    raise exception 'Needs approval' using errcode = '42501';
  end if;
  insert into login_reveals (account_id, item_key, login_id, user_id, action) values (l.account_id, l.item_key, l.id, auth.uid(), p_action);
  return query
    select l.login_url, l.username,
      case when p_action in ('revealed the password', 'copied the password') then coalesce(s.password_ciphertext, '') else '' end,
      case when p_action = 'revealed the note' then coalesce(s.note_ciphertext, '') else '' end
    from (select 1) one left join vault_secrets s on s.login_id = l.id;
end $$;

-- ---------------------------------------------------------------- saving and removing logins

-- p_password / p_note: ciphertext from the app server; null keeps what is stored, '' clears it.
-- CS may add logins and replace a password without ever seeing the old one.
create or replace function vault_save(
  p_id uuid, p_account uuid, p_name text, p_type text, p_url text, p_username text, p_item_key text,
  p_password text, p_note text, p_import_key text default null, p_item_label text default null
) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  l vault_logins;
  new_id uuid;
  changed text[] := '{}';
  cur_status check_status;
begin
  if not session_live() then raise exception 'Not signed in' using errcode = '42501'; end if;
  if vault_access(p_account) is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  p_name := btrim(coalesce(p_name, ''));
  p_url := btrim(coalesce(p_url, ''));
  p_username := btrim(coalesce(p_username, ''));
  p_item_key := nullif(btrim(coalesce(p_item_key, '')), '');

  if p_id is null then
    if p_import_key is not null then
      select v.id into new_id from vault_logins v where v.import_key = p_import_key;
      if found then return new_id; end if;  -- the same upload row sent again
    end if;
    insert into vault_logins (account_id, name, type, login_url, username, item_key, has_password, has_note, import_key)
    values (p_account, p_name, p_type, p_url, p_username, p_item_key, coalesce(p_password, '') <> '', coalesce(p_note, '') <> '', p_import_key)
    returning id into new_id;
    insert into vault_secrets (login_id, password_ciphertext, note_ciphertext) values (new_id, coalesce(p_password, ''), coalesce(p_note, ''));
    insert into change_log (account_id, by, area, text, to_value)
      values (p_account, auth.uid(), 'Logins', 'Login added: ' || p_name, p_type || case when p_import_key is not null then ' (spreadsheet)' else '' end);
  else
    select * into l from vault_logins v where v.id = p_id for update;
    if not found or l.account_id <> p_account then raise exception 'No such login' using errcode = 'P0002'; end if;
    if l.name <> p_name then changed := array_append(changed, 'name'); end if;
    if l.type <> p_type then changed := array_append(changed, 'type'); end if;
    if l.login_url <> p_url then changed := array_append(changed, 'page'); end if;
    if l.username <> p_username then changed := array_append(changed, 'username'); end if;
    if l.item_key is distinct from p_item_key then changed := array_append(changed, 'checklist item'); end if;
    if p_password is not null then changed := array_append(changed, 'password'); end if;
    if p_note is not null then changed := array_append(changed, 'note'); end if;
    update vault_logins set name = p_name, type = p_type, login_url = p_url, username = p_username, item_key = p_item_key,
      has_password = case when p_password is null then has_password else p_password <> '' end,
      has_note = case when p_note is null then has_note else p_note <> '' end,
      updated_by = auth.uid(), updated_at = now()
    where id = p_id;
    if p_password is not null or p_note is not null then
      insert into vault_secrets (login_id, password_ciphertext, note_ciphertext) values (p_id, coalesce(p_password, ''), coalesce(p_note, ''))
      on conflict (login_id) do update set
        password_ciphertext = coalesce(p_password, vault_secrets.password_ciphertext),
        note_ciphertext = coalesce(p_note, vault_secrets.note_ciphertext),
        updated_at = now();
    end if;
    new_id := p_id;
    if array_length(changed, 1) > 0 then
      insert into change_log (account_id, by, area, text, to_value) values (p_account, auth.uid(), 'Logins', 'Login updated: ' || p_name, array_to_string(changed, ', '));
    end if;
  end if;

  -- a login linked to a checklist item means we have that access
  if p_item_key is not null then
    select c.status into cur_status from checklist_items c where c.account_id = p_account and c.item_key = p_item_key;
    if cur_status is distinct from 'have' then
      insert into checklist_items (account_id, item_key, status, updated_by, updated_at) values (p_account, p_item_key, 'have', auth.uid(), now())
      on conflict (account_id, item_key) do update set status = 'have', updated_by = auth.uid(), updated_at = now();
      insert into change_log (account_id, by, area, text, from_value, to_value)
        values (p_account, auth.uid(), 'Access', coalesce(nullif(btrim(p_item_label), ''), p_item_key), coalesce(cur_status::text, ''), 'have (login saved)');
    end if;
  end if;
  return new_id;
end $$;

-- removing a login: people who may open passwords there (admins, the team lead, assigned backend), not CS
create or replace function vault_delete(p_id uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l vault_logins;
begin
  if not session_live() then raise exception 'Not signed in' using errcode = '42501'; end if;
  select * into l from vault_logins v where v.id = p_id;
  if not found then raise exception 'No such login' using errcode = 'P0002'; end if;
  if vault_access(l.account_id) is distinct from 'open' then raise exception 'Not allowed' using errcode = '42501'; end if;
  delete from vault_logins where id = p_id;
  insert into change_log (account_id, by, area, text, from_value) values (l.account_id, auth.uid(), 'Logins', 'Login removed: ' || l.name, l.type);
end $$;

-- ---------------------------------------------------------------- password requests

-- role cs asks for one client's passwords; returns the request id
create or replace function vault_request(p_account uuid, p_reason text) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare new_id uuid;
begin
  if not session_live() then raise exception 'Not signed in' using errcode = '42501'; end if;
  if (select my_role()) is distinct from 'cs' or vault_access(p_account) is distinct from 'ask' then
    raise exception 'Only the client''s Customer Success owner asks for its passwords' using errcode = '42501';
  end if;
  p_reason := btrim(coalesce(p_reason, ''));
  if length(p_reason) = 0 then raise exception 'Say what you need them for' using errcode = '22023'; end if;
  if length(p_reason) > 200 then raise exception 'Keep the reason to 200 characters' using errcode = '22023'; end if;
  -- an approval that has run out is closed first, so a new request can be made
  update login_requests set status = 'ended', ended_at = expires_at, ended_reason = 'expired'
   where account_id = p_account and requested_by = auth.uid() and status = 'approved' and expires_at <= now();
  begin
    insert into login_requests (account_id, requested_by, reason) values (p_account, auth.uid(), p_reason) returning id into new_id;
  exception when unique_violation then
    raise exception 'You already have an open request for this client' using errcode = '23505';
  end;
  return new_id;
end $$;

-- an active admin with two-step passed approves or declines; the first decision counts
create or replace function vault_decide(p_request uuid, p_approve boolean)
returns table (status text, decided_at timestamptz, expires_at timestamptz, already boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare r login_requests;
begin
  if not session_live() or (select my_role()) is distinct from 'admin' then
    raise exception 'Only admins decide password requests' using errcode = '42501';
  end if;
  update login_requests q
     set status = case when p_approve then 'approved' else 'declined' end,
         decided_by = auth.uid(), decided_at = now(),
         expires_at = case when p_approve then now() + interval '1 hour' end
   where q.id = p_request and q.status = 'pending'
  returning * into r;
  if found then
    return query select r.status, r.decided_at, r.expires_at, false;
    return;
  end if;
  select * into r from login_requests q where q.id = p_request;
  if not found then raise exception 'No such request' using errcode = 'P0002'; end if;
  return query select r.status, r.decided_at, r.expires_at, true;
end $$;

-- the person who asked: cancel a waiting request, or end an approval early ("I'm done")
create or replace function vault_end_request(p_request uuid) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare r login_requests;
begin
  if not session_live() or (select my_role()) is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  update login_requests q
     set status = case when q.status = 'pending' then 'cancelled' else 'ended' end,
         ended_at = now(),
         ended_reason = case when q.status = 'pending' then 'cancelled' else 'done' end
   where q.id = p_request and q.requested_by = auth.uid()
     and (q.status = 'pending' or (q.status = 'approved' and q.expires_at > now()))
  returning * into r;
  if not found then raise exception 'That request is already closed' using errcode = 'P0002'; end if;
  return r.status;
end $$;

-- ---------------------------------------------------------------- closing approvals at once

-- a client's CS owner changes: their requests for it close
create or replace function vault_close_on_reassign() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.cs_id is not null and old.cs_id is distinct from new.cs_id then
    update login_requests set status = case when status = 'pending' then 'cancelled' else 'ended' end, ended_at = now(), ended_reason = 'reassigned'
     where account_id = new.id and requested_by = old.cs_id and status in ('pending', 'approved');
  end if;
  return null;
end $$;
create trigger vault_close_on_reassign after update of cs_id on accounts for each row execute function vault_close_on_reassign();

-- a person is deactivated or changes role: all their requests close
create or replace function vault_close_on_profile() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.role is distinct from new.role or (old.active and not new.active) then
    update login_requests set status = case when status = 'pending' then 'cancelled' else 'ended' end, ended_at = now(),
      ended_reason = case when old.active and not new.active then 'deactivated' else 'role changed' end
     where requested_by = new.id and status in ('pending', 'approved');
  end if;
  return null;
end $$;
create trigger vault_close_on_profile after update of role, active on profiles for each row execute function vault_close_on_profile();

-- ---------------------------------------------------------------- function rights

revoke all on function vault_access(uuid), vault_account_ids(), vault_approval_until(uuid), vault_reveal(uuid, text),
  vault_save(uuid, uuid, text, text, text, text, text, text, text, text, text), vault_delete(uuid), vault_request(uuid, text),
  vault_decide(uuid, boolean), vault_end_request(uuid), vault_close_on_reassign(), vault_close_on_profile() from public, anon;
grant execute on function vault_access(uuid), vault_account_ids(), vault_approval_until(uuid), vault_reveal(uuid, text),
  vault_save(uuid, uuid, text, text, text, text, text, text, text, text, text), vault_delete(uuid), vault_request(uuid, text),
  vault_decide(uuid, boolean), vault_end_request(uuid) to authenticated;
revoke all on function vault_close_on_reassign(), vault_close_on_profile() from authenticated;
