-- 0017: report days and the clean start (part 3A). Adds only: one column, one settings table, three functions,
-- one trigger. No existing row is rewritten (the new column takes its default of 5 on every client).
--
-- * accounts.report_due_day (1..28, default 5): the day of the month a client's report is due. A report due in a
--   month covers the month before (due 5 January = the December report).
-- * app_settings: small admin settings. Readable by every active signed-in member; written only through
--   set_app_setting(), which checks for an active admin with two-step verification passed.
--   counting_from = '2027-01': the first month in which anything counts as due. Reports due from January 2027
--   (covering December 2026) and payments from January 2027. Earlier months never show as missing or overdue.
-- * set_report_due_day(ids, day): admins and team leads only; changes only the clients the person may edit
--   today (the accounts_update row rule, since the function runs as the caller); one change_log row per client.
-- * report_day_guard: nobody but an admin or a team lead can change report_due_day, however they update the row.

alter table accounts add column if not exists report_due_day smallint not null default 5
  check (report_due_day between 1 and 28);

create table if not exists app_settings (
  key text primary key check (key ~ '^[a-z_]{2,40}$'),
  value jsonb not null,
  updated_by uuid references profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table app_settings enable row level security;
revoke all on app_settings from public, anon, authenticated;
grant select on app_settings to authenticated;
drop policy if exists app_settings_read on app_settings;
create policy app_settings_read on app_settings for select to authenticated using ((select my_role()) is not null);

insert into app_settings (key, value) values ('counting_from', '"2027-01"') on conflict (key) do nothing;

-- Admin-only writer. Only known keys, each with its own shape check.
create or replace function set_app_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not coalesce(is_admin(), false) or my_role() is null then
    raise exception 'Only admins change this setting' using errcode = '42501';
  end if;
  if p_key = 'counting_from' then
    if jsonb_typeof(p_value) <> 'string' or (p_value #>> '{}') !~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$' then
      raise exception 'Use a month like 2027-01';
    end if;
  else
    raise exception 'Unknown setting';
  end if;
  insert into app_settings (key, value, updated_by, updated_at) values (p_key, p_value, auth.uid(), now())
    on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
end $$;
revoke all on function set_app_setting(text, jsonb) from public, anon;
grant execute on function set_app_setting(text, jsonb) to authenticated;

-- Guard: report_due_day changes only by an active admin or team lead (signed-in calls; the owner's own
-- maintenance is not checked, like the other guards).
create or replace function report_day_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.report_due_day is distinct from old.report_due_day
     and coalesce(auth.jwt() ->> 'role', '') = 'authenticated'
     and coalesce(my_role()::text, '') not in ('admin', 'lead') then
    raise exception 'Only admins and team leads change report days' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function report_day_guard() from public, anon, authenticated;
drop trigger if exists report_day_guard on accounts;
create trigger report_day_guard before update of report_due_day on accounts for each row execute function report_day_guard();

-- Set one day for several clients. Runs as the caller, so the accounts_update rule decides which rows change.
-- Returns how many clients changed (clients already on that day, or not editable, are left alone).
create or replace function set_report_due_day(p_accounts uuid[], p_day int) returns int
language plpgsql security invoker set search_path = public, pg_temp as $$
declare n int;
begin
  if coalesce(my_role()::text, '') not in ('admin', 'lead') then
    raise exception 'Only admins and team leads change report days' using errcode = '42501';
  end if;
  if p_day is null or p_day < 1 or p_day > 28 then
    raise exception 'Pick a day from 1 to 28';
  end if;
  if coalesce(array_length(p_accounts, 1), 0) > 500 then
    raise exception 'Change at most 500 clients at a time';
  end if;
  with old as (
    select id, report_due_day from accounts where id = any (p_accounts) and report_due_day <> p_day
  ), upd as (
    update accounts a set report_due_day = p_day from old where a.id = old.id
    returning a.id, old.report_due_day as was
  ), logged as (
    insert into change_log (account_id, by, area, text, from_value, to_value)
    select id, auth.uid(), 'Reports', 'Report day changed', 'day ' || was, 'day ' || p_day from upd
    returning 1
  )
  select count(*) into n from logged;
  return n;
end $$;
revoke all on function set_report_due_day(uuid[], int) from public, anon;
grant execute on function set_report_due_day(uuid[], int) to authenticated;
