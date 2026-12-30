-- 0025: Follow-ups. Customer success logs each time they reached out to a client (call, SMS or email) with a short
-- summary. Additive: no existing row is changed or deleted, no existing policy or function is changed, and the code
-- that is live before this change keeps working with it (it never touches these tables).
--
-- Who: admins, and the client's own CS owner (accounts.cs_id) when that person is customer success, a team lead or an
-- admin. Never backend or sales, even if their id were in cs_id. Always: active, two-step passed, live session. When
-- the CS owner changes, the new owner sees the client's history and the old one no longer does.
-- Nothing here writes to change_log, the Timeline, notifications or the shared channel: the whole team reads those.
--
-- 1) follow_ups: one row per contact. Written only through follow_up_log / follow_up_edit / follow_up_remove;
--    signed-in people can only read. A removed row stays (removed_at, removed_by), stops counting, and only admins
--    still see it.
-- 2) follow_up_versions: earlier summary and channel of an edited contact, for its author and admins. Never changed
--    or removed (only with the contact itself, which is never deleted by the app).
-- 3) follow_up_clock: from when the 10 days and the 30 days count for a client, in a table of its own (accounts is
--    not changed). Seeded once here: each CS owner's existing clients spread evenly over the working days
--    4 to 8 January 2027 as the day their first reminder can go out. Afterwards a trigger adds a row when a client is
--    approved (first reminder 10 days later) and when it comes back to Active, Past due or Onboarding from another
--    status, such as On hold or Churned (the 10 days start again that day). The latest row counts.
-- 4) follow_up_stats(): per client the person may see it for, the latest contact and the contacts of the last 40
--    days, for the clients list and the tab, in one call.

-- ---------------------------------------------------------------- who

-- The day it is for the signed-in person (their reminder time zone, as in the reminders: US Eastern by default,
-- Pakistan time for backend), so "today" and "7 days back" follow their own calendar.
create or replace function follow_up_today() returns date
language sql stable security definer set search_path = public, pg_temp as $$
  select (now() at time zone coalesce(
    (select case when p.notify_prefs ->> 'remind_at' ~ '^\d{1,2} (Asia/Karachi|America/New_York)$'
                 then split_part(p.notify_prefs ->> 'remind_at', ' ', 2) end from profiles p where p.id = auth.uid()),
    (select case when p.role = 'backend' then 'Asia/Karachi' end from profiles p where p.id = auth.uid()),
    'America/New_York'))::date
$$;
revoke all on function follow_up_today() from public, anon;
grant execute on function follow_up_today() to authenticated;

-- The clients whose follow-ups the signed-in person may see: all for an admin, else those whose CS owner they are
-- (customer success or team lead). Empty without a live session, two-step, or for a deactivated person.
create or replace function follow_up_account_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id from accounts a
  where (select session_live())
    and ((select my_role()) = 'admin'
      or (a.cs_id = (select auth.uid()) and (select my_role()) in ('cs', 'lead')))
$$;
revoke all on function follow_up_account_ids() from public, anon;
grant execute on function follow_up_account_ids() to authenticated;

create or replace function can_follow_up(p_account uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from follow_up_account_ids() x where x = p_account)
$$;
revoke all on function can_follow_up(uuid) from public, anon;
grant execute on function can_follow_up(uuid) to authenticated;

-- ---------------------------------------------------------------- 1. contacts

create table follow_ups (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  channel text not null check (channel in ('call', 'sms', 'email')),
  -- the day of the contact (the logger's own calendar day by default; up to 7 days back, never ahead)
  contact_on date not null,
  summary text not null check (btrim(summary) <> '' and length(summary) <= 2000),
  author uuid not null references profiles(id),
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  removed_at timestamptz,
  removed_by uuid references profiles(id),
  -- one key per form: a double click or a retry saves once; two separate contacts on one day are two keys
  request_key uuid not null unique
);
create index follow_ups_account_day on follow_ups(account_id, contact_on desc) where removed_at is null;
create index follow_ups_author on follow_ups(author);
create index follow_ups_removed_by on follow_ups(removed_by);

alter table follow_ups enable row level security;
create policy follow_ups_read on follow_ups for select to authenticated using (
  account_id in (select follow_up_account_ids()) and (removed_at is null or (select my_role()) = 'admin')
);
revoke all on follow_ups from anon, authenticated, public;
grant select on follow_ups to authenticated;

-- ---------------------------------------------------------------- 2. earlier versions

create table follow_up_versions (
  id bigint generated always as identity primary key,
  follow_up_id uuid not null references follow_ups(id) on delete cascade,
  channel text not null,
  summary text not null,
  written_by uuid not null references profiles(id),
  written_at timestamptz not null,
  replaced_by uuid not null references profiles(id),
  replaced_at timestamptz not null default now()
);
create index follow_up_versions_parent on follow_up_versions(follow_up_id, replaced_at);
create index follow_up_versions_written_by on follow_up_versions(written_by);
create index follow_up_versions_replaced_by on follow_up_versions(replaced_by);

alter table follow_up_versions enable row level security;
create policy follow_up_versions_read on follow_up_versions for select to authenticated using (
  exists (
    select 1 from follow_ups f
    where f.id = follow_up_versions.follow_up_id
      and f.account_id in (select follow_up_account_ids())
      and (f.author = (select auth.uid()) or (select my_role()) = 'admin')
  )
);
revoke all on follow_up_versions from anon, authenticated, public;
grant select on follow_up_versions to authenticated;

create or replace function follow_up_versions_keep() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'Earlier versions cannot be changed' using errcode = '42501';
  end if;
  if exists (select 1 from follow_ups where id = old.follow_up_id) then
    raise exception 'Earlier versions cannot be removed' using errcode = '42501';
  end if;
  return old;
end $$;
revoke all on function follow_up_versions_keep() from public, anon, authenticated;
create trigger follow_up_versions_keep before update or delete on follow_up_versions for each row execute function follow_up_versions_keep();
create or replace function follow_up_versions_no_truncate() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  raise exception 'Earlier versions cannot be removed' using errcode = '42501';
end $$;
revoke all on function follow_up_versions_no_truncate() from public, anon, authenticated;
create trigger follow_up_versions_no_truncate before truncate on follow_up_versions for each statement execute function follow_up_versions_no_truncate();

-- The guard, for everyone (the server's own key too): the client, author, date and key never change; the summary
-- and channel change only through follow_up_edit, the removal only through follow_up_remove, and a removal is never
-- undone.
create or replace function follow_ups_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.id is distinct from old.id or new.account_id is distinct from old.account_id or new.author is distinct from old.author
     or new.contact_on is distinct from old.contact_on or new.created_at is distinct from old.created_at
     or new.request_key is distinct from old.request_key then
    raise exception 'A contact''s client, author and date cannot change' using errcode = '42501';
  end if;
  if (new.summary is distinct from old.summary or new.channel is distinct from old.channel or new.edited_at is distinct from old.edited_at)
     and coalesce(current_setting('app.follow_up_edit', true), '') <> old.id::text then
    raise exception 'A contact can only be changed with Edit' using errcode = '42501';
  end if;
  if (new.removed_at is distinct from old.removed_at or new.removed_by is distinct from old.removed_by)
     and (old.removed_at is not null or coalesce(current_setting('app.follow_up_remove', true), '') <> old.id::text) then
    raise exception 'A contact can only be removed with Remove, once' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function follow_ups_guard() from public, anon, authenticated;
create trigger follow_ups_guard before update on follow_ups for each row execute function follow_ups_guard();

-- ---------------------------------------------------------------- 3. from when it counts

create table follow_up_clock (
  id bigint generated always as identity primary key,
  account_id uuid not null references accounts(id) on delete cascade,
  -- the 30 days for the minimum count from this day
  counts_from date not null,
  -- the first day a reminder can go out (10 days after counts_from, or the January spread)
  first_reminder date not null,
  reason text not null check (reason in ('start', 'approved', 'resumed')),
  created_at timestamptz not null default now()
);
create index follow_up_clock_account on follow_up_clock(account_id, created_at desc, id desc);
alter table follow_up_clock enable row level security;
create policy follow_up_clock_read on follow_up_clock for select to authenticated using (account_id in (select follow_up_account_ids()));
revoke all on follow_up_clock from anon, authenticated, public;
grant select on follow_up_clock to authenticated;

-- The start: each CS owner's existing clients (and those with none, together) spread evenly over Monday 4 to Friday
-- 8 January 2027, in name order. The minimum is counted 30 days after 4 January.
insert into follow_up_clock (account_id, counts_from, first_reminder, reason)
select a.id, date '2027-01-04',
       date '2027-01-04' + ((row_number() over (partition by a.cs_id order by lower(a.business), a.id) - 1) % 5)::int,
       'start'
from accounts a;

-- Afterwards: approved -> first reminder 10 days later; back to Active, Past due or Onboarding from another status
-- (On hold, Churned, Signed) -> the 10 days start again that day. Never before the start on 4 January 2027: a
-- client approved in the last days of 2026 has its first reminder 10 days after approval, or on 4 January.
-- The day is US Eastern, where the CS team works.
create or replace function follow_up_clock_on_account() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t date := (now() at time zone 'America/New_York')::date;
  d date := greatest(t, date '2027-01-04');
  f date := greatest(t + 10, date '2027-01-04');
  counts text[] := array['Active', 'Past due', 'Onboarding'];
begin
  if new.approval = 'approved' and (tg_op = 'INSERT' or old.approval is distinct from 'approved') then
    insert into follow_up_clock (account_id, counts_from, first_reminder, reason) values (new.id, d, f, 'approved');
  elsif tg_op = 'UPDATE' and new.approval = 'approved' and new.status::text = any (counts) and not (old.status::text = any (counts)) then
    insert into follow_up_clock (account_id, counts_from, first_reminder, reason) values (new.id, d, f, 'resumed');
  end if;
  return null;
end $$;
revoke all on function follow_up_clock_on_account() from public, anon, authenticated;
create trigger follow_up_clock_on_account after insert or update of approval, status on accounts
  for each row execute function follow_up_clock_on_account();

-- ---------------------------------------------------------------- writing

-- Logs one contact. Answer {"status": "saved" | "repeat", "id"}; repeat: this form was already saved (a double
-- click or a retry after a lost reply). Refused with 'Not allowed' (42501), 'bad_channel', 'bad_date' (more than
-- 7 days back or in the future), 'empty', 'too_long'.
create or replace function follow_up_log(p_account uuid, p_channel text, p_on date, p_summary text, p_key uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  me uuid := auth.uid();
  today date := follow_up_today();
  s text := btrim(coalesce(p_summary, ''));
  done follow_ups;
  new_id uuid;
begin
  if me is null or p_account is null or not can_follow_up(p_account) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_key is null then raise exception 'bad_key' using errcode = '22023'; end if;
  select * into done from follow_ups where request_key = p_key;
  if found then
    if done.author = me and done.account_id = p_account then return jsonb_build_object('status', 'repeat', 'id', done.id); end if;
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_channel is null or p_channel not in ('call', 'sms', 'email') then raise exception 'bad_channel' using errcode = '22023'; end if;
  if p_on is null or p_on > today or p_on < today - 7 then raise exception 'bad_date' using errcode = '22023'; end if;
  if s = '' then raise exception 'empty' using errcode = '22023'; end if;
  if length(s) > 2000 then raise exception 'too_long' using errcode = '22023'; end if;
  insert into follow_ups (account_id, channel, contact_on, summary, author, request_key)
  values (p_account, p_channel, p_on, s, me, p_key)
  on conflict (request_key) do nothing
  returning id into new_id;
  if new_id is null then
    -- the same form, sent twice at once: the other one saved it
    select id into new_id from follow_ups where request_key = p_key and author = me;
    return jsonb_build_object('status', 'repeat', 'id', new_id);
  end if;
  return jsonb_build_object('status', 'saved', 'id', new_id);
end $$;
revoke all on function follow_up_log(uuid, text, date, text, uuid) from public, anon;
grant execute on function follow_up_log(uuid, text, date, text, uuid) to authenticated;

-- Corrects the summary and channel of the signed-in person's own contact, as note_edit does for notes: p_from and
-- p_from_channel are what they started from. Answer {"status": "saved" | "same" | "repeat"}. Refused with
-- 'Not allowed' (also when they may no longer see the client, or the contact was removed), 'note_changed', 'empty',
-- 'too_long', 'bad_channel'. Line endings are compared alike.
create or replace function follow_up_edit(p_id uuid, p_from text, p_from_channel text, p_channel text, p_summary text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  f follow_ups;
  me uuid := auth.uid();
  s text := btrim(coalesce(p_summary, ''));
  norm_s text;
begin
  if me is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  if s = '' then raise exception 'empty' using errcode = '22023'; end if;
  if length(s) > 2000 then raise exception 'too_long' using errcode = '22023'; end if;
  if p_channel is null or p_channel not in ('call', 'sms', 'email') then raise exception 'bad_channel' using errcode = '22023'; end if;
  select * into f from follow_ups where id = p_id for update;
  if not found or f.author is distinct from me or f.removed_at is not null or not can_follow_up(f.account_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  norm_s := replace(s, E'\r\n', E'\n');
  if replace(f.summary, E'\r\n', E'\n') = norm_s and f.channel = p_channel then
    return jsonb_build_object('status', case when replace(coalesce(p_from, ''), E'\r\n', E'\n') = norm_s and p_from_channel = p_channel then 'same' else 'repeat' end);
  end if;
  if p_from is null or replace(p_from, E'\r\n', E'\n') <> replace(f.summary, E'\r\n', E'\n') or p_from_channel is distinct from f.channel then
    raise exception 'note_changed' using errcode = 'P0001';
  end if;
  insert into follow_up_versions (follow_up_id, channel, summary, written_by, written_at, replaced_by)
  values (f.id, f.channel, f.summary, f.author, coalesce(f.edited_at, f.created_at), me);
  perform set_config('app.follow_up_edit', f.id::text, true);
  update follow_ups set summary = s, channel = p_channel, edited_at = now() where id = f.id;
  perform set_config('app.follow_up_edit', '', true);
  return jsonb_build_object('status', 'saved');
end $$;
revoke all on function follow_up_edit(uuid, text, text, text, text) from public, anon;
grant execute on function follow_up_edit(uuid, text, text, text, text) to authenticated;

-- Admins only: marks a contact logged by mistake as removed (kept, with who and when). Removing it again changes
-- nothing. Answer {"status": "removed" | "already"}.
create or replace function follow_up_remove(p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  f follow_ups;
begin
  if auth.uid() is null or not session_live() or my_role() is distinct from 'admin' then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into f from follow_ups where id = p_id for update;
  if not found then raise exception 'Not allowed' using errcode = '42501'; end if;
  if f.removed_at is not null then return jsonb_build_object('status', 'already'); end if;
  perform set_config('app.follow_up_remove', f.id::text, true);
  update follow_ups set removed_at = now(), removed_by = auth.uid() where id = f.id;
  perform set_config('app.follow_up_remove', '', true);
  return jsonb_build_object('status', 'removed');
end $$;
revoke all on function follow_up_remove(uuid) from public, anon;
grant execute on function follow_up_remove(uuid) to authenticated;

-- ---------------------------------------------------------------- 4. the numbers, for the list and the tab

-- Per client the person may see follow-ups for (or only p_account): the latest contact (not removed), the days of
-- the contacts from 40 days before their day on (a later-dated one, logged from another time zone, included) (one entry per contact, so two on one day count twice), and the
-- latest clock row. p_today null: the person's own day (follow_up_today), also returned.
create or replace function follow_up_stats(p_today date default null, p_account uuid default null)
returns table (account_id uuid, last_on date, recent date[], counts_from date, first_reminder date, today date)
language sql stable security definer set search_path = public, pg_temp as $$
  -- set-based (one pass over each table), so the clients list stays as fast as before
  with t as (select coalesce(p_today, follow_up_today()) as d),
  ids as (select x as id from follow_up_account_ids() x where p_account is null or x = p_account),
  f as (
    select f.account_id, max(f.contact_on) as last_on,
      -- no upper bound: a contact dated after this person's day (logged from another time zone) counts as today
      array_agg(f.contact_on order by f.contact_on desc) filter (where f.contact_on > t.d - 40) as recent
    from follow_ups f, t
    where f.removed_at is null and f.account_id in (select id from ids)
    group by f.account_id
  ),
  c as (
    select distinct on (k.account_id) k.account_id, k.counts_from, k.first_reminder
    from follow_up_clock k where k.account_id in (select id from ids)
    order by k.account_id, k.created_at desc, k.id desc
  )
  select ids.id, f.last_on, coalesce(f.recent, '{}'), c.counts_from, c.first_reminder, t.d
  from t cross join ids left join f on f.account_id = ids.id left join c on c.account_id = ids.id
$$;
revoke all on function follow_up_stats(date, uuid) from public, anon;
grant execute on function follow_up_stats(date, uuid) to authenticated;

-- For the daily reminders (the server's own key only): one row per client with its latest contact, the days of its
-- contacts from 45 days ago on (one entry per contact), and its latest clock row. Never a summary. One row per
-- client keeps it far below the API's row limit however many contacts there are.
create or replace function follow_up_reminder_stats() returns table (account_id uuid, last_on date, recent date[], counts_from date, first_reminder date)
language sql stable security definer set search_path = public, pg_temp as $$
  with f as (
    select f.account_id, max(f.contact_on) as last_on,
      array_agg(f.contact_on order by f.contact_on desc) filter (where f.contact_on > current_date - 45) as recent
    from follow_ups f where f.removed_at is null group by f.account_id
  ),
  c as (
    select distinct on (k.account_id) k.account_id, k.counts_from, k.first_reminder
    from follow_up_clock k order by k.account_id, k.created_at desc, k.id desc
  )
  select a.id, f.last_on, coalesce(f.recent, '{}'), c.counts_from, c.first_reminder
  from accounts a left join f on f.account_id = a.id left join c on c.account_id = a.id
  order by a.id
$$;
revoke all on function follow_up_reminder_stats() from public, anon, authenticated;
grant execute on function follow_up_reminder_stats() to service_role;
