-- 0022: "Other clients" in the logins vault: logins for people who are not accounts in the CRM (website and
-- hosting clients, for example). Additive: three new tables, one new column, one column relaxed (a login now
-- belongs to an account OR an other client, exactly one), new functions, and four vault functions replaced so they
-- also handle other clients. Existing logins, history and every rule for normal clients stay as they were.
--
-- Other clients are not accounts: they have no team, and nothing that reads accounts (lists, counts, dashboard,
-- reports, reminders, billing, checklist, weekly summary) ever sees them.
--
-- Who can see and open other clients' logins (checked here, whatever the screens do), other_access():
--   * admins;
--   * team leads and backend people an admin has added under "People who can open Other clients' logins"
--     (other_client_openers), while active, with two-step verification passed and an open session;
--   * nobody else: Customer Success and Sales can never be added, and an approved password request for an
--     account opens nothing here.
-- Removal, deactivation or a change of role ends access at once (the role is read on every call, and the person's
-- row is removed when their role or active flag changes).
--
-- Same storage as normal logins: names and usernames in vault_logins, the encrypted password and note in
-- vault_secrets (no direct access at all), and every reveal, copy, open, change and move written to a record.
-- Other clients' activity goes to other_client_log, never to change_log or login_reveals, so it never reaches a
-- client Timeline or the shared Slack channel.

-- ---------------------------------------------------------------- tables

create table other_clients (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 160),
  -- lower case, single spaces: one entry per name, so uploading the same sheet twice never adds a name twice
  name_key text not null unique check (length(name_key) between 1 and 160),
  website text not null default '' check (website = '' or (website ~* '^https?://[^\s]+$' and length(website) <= 2000)),
  created_by uuid references profiles(id) default auth.uid(),
  created_at timestamptz not null default now()
);
create index other_clients_created_by on other_clients(created_by);

create table other_client_openers (
  user_id uuid primary key references profiles(id) on delete cascade,
  added_by uuid references profiles(id) default auth.uid(),
  added_at timestamptz not null default now()
);
create index other_client_openers_added_by on other_client_openers(added_by);

-- the record for other clients: logins added, changed, removed and moved; passwords and notes opened or copied;
-- who was given or lost access. Never a password or note. Written only by the functions below.
create table other_client_log (
  id bigserial primary key,
  other_client_id uuid references other_clients(id),
  login_id uuid,
  by uuid references profiles(id),
  action text not null check (length(action) between 1 and 80),
  detail text not null default '' check (length(detail) <= 300),
  at timestamptz not null default now()
);
create index other_client_log_client on other_client_log(other_client_id, at desc);
create index other_client_log_login on other_client_log(login_id) where login_id is not null;
create index other_client_log_by on other_client_log(by);

alter table vault_logins add column other_client_id uuid references other_clients(id);
alter table vault_logins alter column account_id drop not null;
alter table vault_logins add constraint vault_logins_one_owner check ((account_id is null) <> (other_client_id is null));
create index vault_logins_other on vault_logins(other_client_id) where other_client_id is not null;

-- ---------------------------------------------------------------- access

-- 'open' or null, for the signed-in person
create or replace function other_access() returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when x.r = 'admin' then 'open'
    when x.r in ('lead', 'backend') and exists (select 1 from other_client_openers o where o.user_id = auth.uid()) then 'open'
  end
  from (select my_role()::text as r) x
$$;

alter table other_clients enable row level security;
alter table other_client_openers enable row level security;
alter table other_client_log enable row level security;

create policy other_clients_read on other_clients for select to authenticated using ((select other_access()) = 'open');
create policy other_client_log_read on other_client_log for select to authenticated using ((select other_access()) = 'open');
create policy other_client_openers_read on other_client_openers for select to authenticated using ((select is_admin()));
-- a second read rule on vault_logins, for other clients' logins only; the rule for accounts is unchanged
create policy vault_logins_read_other on vault_logins for select to authenticated
  using (other_client_id is not null and (select other_access()) = 'open');

revoke all on other_clients, other_client_openers, other_client_log from anon, authenticated, public;
grant select on other_clients, other_client_openers, other_client_log to authenticated;
revoke all on sequence other_client_log_id_seq from anon, authenticated, public;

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
  if l.other_client_id is not null then
    if other_access() is distinct from 'open' then raise exception 'Not allowed' using errcode = '42501'; end if;
    insert into other_client_log (other_client_id, login_id, by, action, detail) values (l.other_client_id, l.id, auth.uid(), p_action, l.name);
  else
    acc := vault_access(l.account_id);
    if acc is null then raise exception 'Not allowed' using errcode = '42501'; end if;
    if secret and acc = 'ask' and vault_approval_until(l.account_id) is null then
      raise exception 'Needs approval' using errcode = '42501';
    end if;
    insert into login_reveals (account_id, item_key, login_id, user_id, action) values (l.account_id, l.item_key, l.id, auth.uid(), p_action);
  end if;
  return query
    select l.login_url, l.username,
      case when p_action in ('revealed the password', 'copied the password') then coalesce(s.password_ciphertext, '') else '' end,
      case when p_action = 'revealed the note' then coalesce(s.note_ciphertext, '') else '' end
    from (select 1) one left join vault_secrets s on s.login_id = l.id;
end $$;

-- ---------------------------------------------------------------- saving a CRM client's login (as in 0016)

-- Unchanged from 0016 except two guards: a client is required, and an existing login must belong to that client
-- (an other client's login is never changed through here).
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
  if p_account is null or vault_access(p_account) is null then raise exception 'Not allowed' using errcode = '42501'; end if;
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
    if not found or l.account_id is distinct from p_account then raise exception 'No such login' using errcode = 'P0002'; end if;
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

-- ---------------------------------------------------------------- other clients and their logins

-- An other client by name (admins): returns the existing one when the name is already there (any case or spacing),
-- so the same sheet uploaded twice never adds it twice. A website is filled in only when none was saved.
create or replace function vault_other_client(p_name text, p_website text default '') returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  k text;
  oid uuid;
begin
  if not session_live() or (select my_role()) is distinct from 'admin' then raise exception 'Admins only' using errcode = '42501'; end if;
  p_name := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  p_website := btrim(coalesce(p_website, ''));
  if length(p_name) = 0 or length(p_name) > 160 then raise exception 'Give the client a name (up to 160 characters)' using errcode = '22023'; end if;
  k := lower(p_name);
  select o.id into oid from other_clients o where o.name_key = k;
  if found then
    if p_website <> '' then update other_clients set website = p_website where id = oid and website = ''; end if;
    return oid;
  end if;
  insert into other_clients (name, name_key, website) values (p_name, k, p_website)
  on conflict (name_key) do nothing returning id into oid;
  if oid is null then select o.id into oid from other_clients o where o.name_key = k; return oid; end if;
  insert into other_client_log (other_client_id, by, action) values (oid, auth.uid(), 'Other client added');
  return oid;
end $$;

-- Adding or changing an other client's login: admins and the people they added. Same rules for the password and
-- note as vault_save (null keeps what is stored, '' clears it); same retry safety for uploads (p_import_key).
create or replace function vault_save_other(
  p_id uuid, p_other uuid, p_name text, p_type text, p_url text, p_username text,
  p_password text, p_note text, p_import_key text default null
) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  l vault_logins;
  new_id uuid;
  changed text[] := '{}';
begin
  if not session_live() then raise exception 'Not signed in' using errcode = '42501'; end if;
  if other_access() is distinct from 'open' then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_other is null or not exists (select 1 from other_clients o where o.id = p_other) then raise exception 'No such client' using errcode = 'P0002'; end if;
  p_name := btrim(coalesce(p_name, ''));
  p_url := btrim(coalesce(p_url, ''));
  p_username := btrim(coalesce(p_username, ''));

  if p_id is null then
    if p_import_key is not null then
      select v.id into new_id from vault_logins v where v.import_key = p_import_key;
      if found then return new_id; end if;  -- the same upload row sent again
    end if;
    insert into vault_logins (other_client_id, name, type, login_url, username, has_password, has_note, import_key)
    values (p_other, p_name, p_type, p_url, p_username, coalesce(p_password, '') <> '', coalesce(p_note, '') <> '', p_import_key)
    returning id into new_id;
    insert into vault_secrets (login_id, password_ciphertext, note_ciphertext) values (new_id, coalesce(p_password, ''), coalesce(p_note, ''));
    insert into other_client_log (other_client_id, login_id, by, action, detail)
      values (p_other, new_id, auth.uid(), 'Login added', p_name || ' · ' || p_type || case when p_import_key is not null then ' (spreadsheet)' else '' end);
  else
    select * into l from vault_logins v where v.id = p_id for update;
    if not found or l.other_client_id is distinct from p_other then raise exception 'No such login' using errcode = 'P0002'; end if;
    if l.name <> p_name then changed := array_append(changed, 'name'); end if;
    if l.type <> p_type then changed := array_append(changed, 'type'); end if;
    if l.login_url <> p_url then changed := array_append(changed, 'page'); end if;
    if l.username <> p_username then changed := array_append(changed, 'username'); end if;
    if p_password is not null then changed := array_append(changed, 'password'); end if;
    if p_note is not null then changed := array_append(changed, 'note'); end if;
    update vault_logins set name = p_name, type = p_type, login_url = p_url, username = p_username,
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
      insert into other_client_log (other_client_id, login_id, by, action, detail)
        values (p_other, p_id, auth.uid(), 'Login updated', p_name || ': ' || array_to_string(changed, ', '));
    end if;
  end if;
  return new_id;
end $$;

-- removing a login: for a CRM client as in 0016 (admins, the team lead, assigned backend; not CS); for an other
-- client, admins and the people they added
create or replace function vault_delete(p_id uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l vault_logins;
begin
  if not session_live() then raise exception 'Not signed in' using errcode = '42501'; end if;
  select * into l from vault_logins v where v.id = p_id;
  if not found then raise exception 'No such login' using errcode = 'P0002'; end if;
  if l.other_client_id is not null then
    if other_access() is distinct from 'open' then raise exception 'Not allowed' using errcode = '42501'; end if;
    delete from vault_logins where id = p_id;
    insert into other_client_log (other_client_id, login_id, by, action, detail) values (l.other_client_id, l.id, auth.uid(), 'Login removed', l.name || ' · ' || l.type);
    return;
  end if;
  if vault_access(l.account_id) is distinct from 'open' then raise exception 'Not allowed' using errcode = '42501'; end if;
  delete from vault_logins where id = p_id;
  insert into change_log (account_id, by, area, text, from_value) values (l.account_id, auth.uid(), 'Logins', 'Login removed: ' || l.name, l.type);
end $$;

-- Moving a login between an other client and a CRM client, for rows sorted wrongly (admins). The login keeps its
-- id, so every earlier record of it stays linked. A CRM client's Timeline says only that a login moved in or out
-- "from/to Other clients", never which other client.
create or replace function vault_move_login(p_id uuid, p_account uuid, p_other uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare l vault_logins;
begin
  if not session_live() or (select my_role()) is distinct from 'admin' then raise exception 'Admins only' using errcode = '42501'; end if;
  if (p_account is null) = (p_other is null) then raise exception 'Pick one place to move it to' using errcode = '22023'; end if;
  select * into l from vault_logins v where v.id = p_id for update;
  if not found then raise exception 'No such login' using errcode = 'P0002'; end if;
  if p_account is not null and not exists (select 1 from accounts a where a.id = p_account) then raise exception 'No such client' using errcode = 'P0002'; end if;
  if p_other is not null and not exists (select 1 from other_clients o where o.id = p_other) then raise exception 'No such client' using errcode = 'P0002'; end if;
  if l.account_id is not distinct from p_account and l.other_client_id is not distinct from p_other then return; end if;
  update vault_logins set account_id = p_account, other_client_id = p_other,
    -- a checklist item belongs to the CRM client it came from
    item_key = case when p_account is not distinct from l.account_id then item_key end,
    updated_by = auth.uid(), updated_at = now()
  where id = p_id;
  if l.account_id is not null then
    insert into change_log (account_id, by, area, text, to_value) values (l.account_id, auth.uid(), 'Logins', 'Login moved out: ' || l.name,
      case when p_other is not null then 'Other clients' else 'another client' end);
  end if;
  if l.other_client_id is not null then
    insert into other_client_log (other_client_id, login_id, by, action, detail) values (l.other_client_id, l.id, auth.uid(), 'Login moved out',
      l.name || case when p_account is not null then ' · to a CRM client' else ' · to another other client' end);
  end if;
  if p_account is not null then
    insert into change_log (account_id, by, area, text, to_value) values (p_account, auth.uid(), 'Logins', 'Login moved in: ' || l.name,
      case when l.other_client_id is not null then 'from Other clients' else 'from another client' end);
  end if;
  if p_other is not null then
    insert into other_client_log (other_client_id, login_id, by, action, detail) values (p_other, l.id, auth.uid(), 'Login moved in',
      l.name || case when l.account_id is not null then ' · from a CRM client' else ' · from another other client' end);
  end if;
end $$;

-- ---------------------------------------------------------------- who may open other clients' logins

-- admins add active team leads and backend people; never Customer Success or Sales
create or replace function vault_add_opener(p_user uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare p profiles;
begin
  if not session_live() or (select my_role()) is distinct from 'admin' then raise exception 'Admins only' using errcode = '42501'; end if;
  select * into p from profiles x where x.id = p_user;
  if not found or not p.active or p.role::text not in ('lead', 'backend') then
    raise exception 'Only active team leads and backend people can be added' using errcode = '22023';
  end if;
  insert into other_client_openers (user_id) values (p_user) on conflict (user_id) do nothing;
  if found then insert into other_client_log (by, action, detail) values (auth.uid(), 'Access given', p.name); end if;
end $$;

create or replace function vault_remove_opener(p_user uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare n text;
begin
  if not session_live() or (select my_role()) is distinct from 'admin' then raise exception 'Admins only' using errcode = '42501'; end if;
  delete from other_client_openers where user_id = p_user;
  if found then
    select name into n from profiles where id = p_user;
    insert into other_client_log (by, action, detail) values (auth.uid(), 'Access removed', coalesce(n, ''));
  end if;
end $$;

-- a person is deactivated or changes role: their access to other clients ends (an admin can add them again)
create or replace function other_close_on_profile() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.role is distinct from new.role or (old.active and not new.active) then
    delete from other_client_openers where user_id = new.id;
    if found then
      insert into other_client_log (by, action, detail)
        values (null, 'Access removed', new.name || case when old.active and not new.active then ' (deactivated)' else ' (role changed)' end);
    end if;
  end if;
  return null;
end $$;
create trigger other_close_on_profile after update of role, active on profiles for each row execute function other_close_on_profile();

-- ---------------------------------------------------------------- function rights

revoke all on function other_access(), vault_other_client(text, text),
  vault_save_other(uuid, uuid, text, text, text, text, text, text, text), vault_move_login(uuid, uuid, uuid),
  vault_add_opener(uuid), vault_remove_opener(uuid), other_close_on_profile() from public, anon;
grant execute on function other_access(), vault_other_client(text, text),
  vault_save_other(uuid, uuid, text, text, text, text, text, text, text), vault_move_login(uuid, uuid, uuid),
  vault_add_opener(uuid), vault_remove_opener(uuid) to authenticated;
revoke all on function other_close_on_profile() from authenticated;
