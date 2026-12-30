-- 0026: the company works in US Central time (America/Chicago), backend included. Replaces two functions of 0025
-- (0025 is applied, so it is not edited) and adds two internal helpers. No table, policy or existing grant changes, and no existing row is changed: the
-- follow-up clock rows already written (the 4 to 8 January 2027 spread among them) stay as they are.
--
-- 1) follow_up_today(): the signed-in person's own day. Their saved reminder time zone when they chose one (US Central,
--    US Eastern or Pakistan time); otherwise US Central, for every role (before: Pakistan time for backend, US Eastern
--    for everyone else).
-- 2) follow_up_clock_on_account(): the day a client is approved or comes back counts on the US Central calendar
--    (before: US Eastern). Otherwise the same.

-- The company's day (US Central) at a moment. Internal: used by the functions below, and by the tests at both sides
-- of midnight.
create or replace function company_day(p_at timestamptz default now()) returns date
language sql immutable set search_path = public, pg_temp as $$
  select (p_at at time zone 'America/Chicago')::date
$$;
revoke all on function company_day(timestamptz) from public, anon, authenticated;

-- A person's own day at a moment: their saved reminder time zone, else US Central. Internal.
create or replace function follow_up_day_of(p_user uuid, p_at timestamptz) returns date
language sql stable security definer set search_path = public, pg_temp as $$
  select (p_at at time zone coalesce(
    (select case when p.notify_prefs ->> 'remind_at' ~ '^\d{1,2} (America/Chicago|America/New_York|Asia/Karachi)$'
                 then split_part(p.notify_prefs ->> 'remind_at', ' ', 2) end from profiles p where p.id = p_user),
    'America/Chicago'))::date
$$;
revoke all on function follow_up_day_of(uuid, timestamptz) from public, anon, authenticated;

create or replace function follow_up_today() returns date
language sql stable security definer set search_path = public, pg_temp as $$
  select follow_up_day_of(auth.uid(), now())
$$;
revoke all on function follow_up_today() from public, anon;
grant execute on function follow_up_today() to authenticated;

create or replace function follow_up_clock_on_account() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t date := company_day(now());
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
