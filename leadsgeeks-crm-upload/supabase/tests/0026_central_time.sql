-- Checks for 0026 (US Central time), run against a LOCAL database with the made-up people from the local seed.
-- One transaction, rolled back at the end. A failed check stops the run with "FAILED: ...".
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/0026_central_time.sql
-- Never run this against the live project.

begin;

create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if;
end $$;
grant execute on function pg_temp.check(boolean, text) to authenticated, anon;

-- the made-up people: cs ...03, backend ...05, admin ...01, lead ...02, sales ...07
create temp table ids (k text primary key, v uuid);
insert into ids values ('admin', '00000000-0000-4000-a000-000000000001'), ('lead', '00000000-0000-4000-a000-000000000002'),
  ('cs', '00000000-0000-4000-a000-000000000003'), ('backend', '00000000-0000-4000-a000-000000000005'), ('sales', '00000000-0000-4000-a000-000000000007');
create function pg_temp.uid(k text) returns uuid language sql as $$ select v from ids where ids.k = $1 $$;
update profiles set notify_prefs = coalesce(notify_prefs, '{}'::jsonb) - 'remind_at' where id in (select v from ids);

-- ---------------------------------------------------------------- the company's day on both sides of midnight Central
-- 23:30 CT Mon 4 Jan 2027 = 05:30 UTC Tue 5 Jan (already Tuesday in Eastern and UTC); 00:30 CT = 06:30 UTC
select pg_temp.check(company_day('2027-01-05 05:30:00+00') = date '2027-01-04', '23:30 CT is still Monday');
select pg_temp.check(company_day('2027-01-05 06:30:00+00') = date '2027-01-05', '00:30 CT is Tuesday');
select pg_temp.check(('2027-01-05 05:30:00+00'::timestamptz at time zone 'America/New_York')::date = date '2027-01-05', '(it is already Tuesday in Eastern)');
-- month change and daylight saving (CDT, UTC-5)
select pg_temp.check(company_day('2027-02-01 05:30:00+00') = date '2027-01-31', 'month change: 23:30 CT on 31 Jan');
select pg_temp.check(company_day('2027-07-02 04:30:00+00') = date '2027-07-01' and company_day('2027-07-02 05:30:00+00') = date '2027-07-02', 'summer time');
-- the spring and autumn change days
select pg_temp.check(company_day('2027-03-14 07:59:00+00') = date '2027-03-14' and company_day('2027-03-15 04:59:00+00') = date '2027-03-14' and company_day('2027-03-15 05:00:00+00') = date '2027-03-15', 'spring change');
select pg_temp.check(company_day('2027-11-08 05:59:00+00') = date '2027-11-07' and company_day('2027-11-08 06:00:00+00') = date '2027-11-08', 'autumn change');

-- ---------------------------------------------------------------- a person's day: US Central by default for every role
do $$
declare k text;
begin
  foreach k in array array['admin', 'lead', 'cs', 'backend', 'sales'] loop
    perform pg_temp.check(follow_up_day_of(pg_temp.uid(k), '2027-01-05 05:30:00+00') = date '2027-01-04', k || ': 23:30 CT is Monday by default');
    perform pg_temp.check(follow_up_day_of(pg_temp.uid(k), '2027-01-05 06:30:00+00') = date '2027-01-05', k || ': 00:30 CT is Tuesday');
  end loop;
end $$;
-- saved choices still work: Eastern (as one team lead has), Pakistan time, and US Central itself
update profiles set notify_prefs = coalesce(notify_prefs, '{}'::jsonb) || '{"remind_at":"10 America/New_York"}' where id = pg_temp.uid('lead');
update profiles set notify_prefs = coalesce(notify_prefs, '{}'::jsonb) || '{"remind_at":"12 Asia/Karachi"}' where id = pg_temp.uid('backend');
update profiles set notify_prefs = coalesce(notify_prefs, '{}'::jsonb) || '{"remind_at":"9 America/Chicago"}' where id = pg_temp.uid('cs');
select pg_temp.check(follow_up_day_of(pg_temp.uid('lead'), '2027-01-05 05:30:00+00') = date '2027-01-05', 'saved Eastern: already Tuesday');
select pg_temp.check(follow_up_day_of(pg_temp.uid('backend'), '2027-01-04 19:30:00+00') = date '2027-01-05', 'saved Pakistan time: 00:30 PKT is Tuesday');
select pg_temp.check(follow_up_day_of(pg_temp.uid('cs'), '2027-01-05 05:30:00+00') = date '2027-01-04', 'saved Central');
update profiles set notify_prefs = notify_prefs || '{"remind_at":"10 Europe/London"}' where id = pg_temp.uid('cs');
select pg_temp.check(follow_up_day_of(pg_temp.uid('cs'), '2027-01-05 05:30:00+00') = date '2027-01-04', 'an unknown zone: US Central');

-- follow_up_today() is today's day of the signed-in person (the default: US Central)
update profiles set notify_prefs = notify_prefs - 'remind_at' where id in (select v from ids);
insert into auth.sessions (id, user_id) values ('11111111-1111-4111-8111-111111111111', pg_temp.uid('cs'));
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid('cs'), 'role', 'authenticated', 'aal', 'aal2', 'session_id', '11111111-1111-4111-8111-111111111111')::text, true);
set local role authenticated;
select pg_temp.check(follow_up_today() = (now() at time zone 'America/Chicago')::date, 'follow_up_today: US Central by default');
-- the internal helpers are not callable by signed-in people
do $$ begin perform company_day(now()); raise exception 'FAILED: company_day callable'; exception when insufficient_privilege then null; end $$;
do $$ begin perform follow_up_day_of(auth.uid(), now()); raise exception 'FAILED: follow_up_day_of callable'; exception when insufficient_privilege then null; end $$;
reset role;
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$ begin perform follow_up_today(); raise exception 'FAILED: anon can call follow_up_today'; exception when insufficient_privilege then null; end $$;
reset role;

-- ---------------------------------------------------------------- the clock: the Central day, no existing row changed
do $$
declare c int := (select count(*) from follow_up_clock); before text := (select md5(string_agg(md5(k::text), '' order by id)) from follow_up_clock k);
declare a uuid := (select id from accounts where approval = 'approved' and status = 'Active' order by business limit 1);
begin
  update accounts set status = 'On hold' where id = a;
  update accounts set status = 'Active' where id = a;
  perform pg_temp.check((select count(*) from follow_up_clock) = c + 1, 'coming back adds one row');
  perform pg_temp.check((select counts_from = greatest(company_day(now()), date '2027-01-04') and first_reminder = greatest(company_day(now()) + 10, date '2027-01-04')
    from follow_up_clock where account_id = a order by created_at desc, id desc limit 1), 'the Central day');
  perform pg_temp.check((select md5(string_agg(md5(k::text), '' order by id)) from follow_up_clock k where k.id <= (select max(id) from follow_up_clock) - 1) = before, 'the earlier rows are unchanged');
end $$;
-- the 4 to 8 January spread is as 0025 wrote it
-- (locally the made-up clients come after the migrations, so there may be none; on live there is one per client)
select pg_temp.check(not exists (select 1 from follow_up_clock where reason = 'start' and (counts_from <> date '2027-01-04' or first_reminder not between date '2027-01-04' and date '2027-01-08')), 'the January spread stays');

select 'ALL CHECKS PASSED' as result;
rollback;
