-- Checks for 0027 (reports cover a range of days), run against a LOCAL database with the made-up people from the
-- local seed (admin ...01, lead ...02, cs ...03, second cs ...04, backend ...05 on the client, backend ...06 not on
-- it, sales ...07, backend ...11 made a second lead here). One transaction, rolled back at the end. Any failed
-- check stops the run with "FAILED: ...".
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/0027_report_dates.sql
-- Never run this against the live project.

begin;

create temp table ids (k text primary key, v uuid);
insert into ids values
  ('admin', '00000000-0000-4000-a000-000000000001'), ('lead', '00000000-0000-4000-a000-000000000002'),
  ('cs', '00000000-0000-4000-a000-000000000003'), ('cs2', '00000000-0000-4000-a000-000000000004'),
  ('backend', '00000000-0000-4000-a000-000000000005'), ('backend2', '00000000-0000-4000-a000-000000000006'),
  ('sales', '00000000-0000-4000-a000-000000000007'), ('lead2', '00000000-0000-4000-a000-000000000011');
update profiles set role = 'lead' where id = (select v from ids where k = 'lead2');
-- one session each, made here (other sign-ins the people may have are not used)
create temp table sess as select i.k, gen_random_uuid() as sid, i.v as uid from ids i;
insert into auth.sessions (id, user_id) select sid, uid from sess;

create temp table acc as
  select a.id, a.report_due_day as d from accounts a
  where a.lead_id = (select v from ids where k = 'lead') and a.cs_id = (select v from ids where k = 'cs') and a.sales_id is null
    and exists (select 1 from account_backend b where b.account_id = a.id and b.user_id = (select v from ids where k = 'backend'))
    and not exists (select 1 from account_backend b where b.account_id = a.id and b.user_id in (select v from ids where k in ('backend2', 'lead2')))
  limit 1;
do $$ begin if (select count(*) from acc) <> 1 then raise exception 'FAILED: no suitable made-up client'; end if; end $$;
delete from reports where account_id = (select id from acc);
-- report files in storage (rows stand for uploads)
create temp table f (k text primary key, v text);
insert into f select 'r' || g, (select id from acc) || '/2026-09-' || gen_random_uuid() || '.pdf' from generate_series(1, 6) g;
insert into storage.objects (bucket_id, name) select 'reports', v from f;
-- E: a To date on the client's report day in October 2026, so it counts for that day (slot 2026-09)
create temp table dt as select make_date(2026, 10, (select d from acc)) as e;
grant select on ids, sess, acc, f, dt to authenticated, anon;

create function pg_temp.act(who text, aal text default 'aal2') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', 'authenticated', 'aal', aal, 'session_id', s.sid)::text, true)
  from sess s where s.k = who;
end $$;
grant execute on function pg_temp.act(text, text) to authenticated;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if;
end $$;
grant execute on function pg_temp.check(boolean, text) to authenticated, anon;
create function pg_temp.fv(k text) returns text language sql as $$ select v from f where f.k = $1 $$;
grant execute on function pg_temp.fv(text) to authenticated, anon;
create function pg_temp.e() returns date language sql as $$ select e from dt $$;
grant execute on function pg_temp.e() to authenticated, anon;

-- ---------------------------------------------------------------- 1. who may save and correct dates
-- a report with dates, made as the owner, for each person to try to correct
create function pg_temp.roles(who text, may boolean, aal text default 'aal2') returns void language plpgsql as $$
declare ok boolean; err text;
begin
  insert into reports (account_id, month, period_start, period_end, file_path, file_name) values ((select id from acc), '2026-08-01', '2026-08-01', '2026-08-31', pg_temp.fv('r6'), 'Aug.pdf');
  perform pg_temp.act(who, aal);
  set local role authenticated;
  begin
    perform report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 30, pg_temp.e(), pg_temp.fv('r1'), 'Sept.pdf', null);
    ok := true;
  exception when others then ok := false; err := sqlerrm;
  end;
  perform pg_temp.check(ok = may, who || ' report_put_range (' || coalesce(err, 'ok') || ')');
  begin
    perform report_set_dates((select id from acc), '2026-08-01', pg_temp.fv('r6'), '2026-08-01', '2026-08-31', '2026-08-02', '2026-08-31', '2026-08-01');
    ok := true;
  exception when others then ok := false; err := sqlerrm;
  end;
  perform pg_temp.check(ok = may, who || ' report_set_dates (' || coalesce(err, 'ok') || ')');
  reset role;
  if not may then
    perform pg_temp.check((select period_start from reports where account_id = (select id from acc) and month = '2026-08-01') = '2026-08-01', who || ' changed nothing');
    perform pg_temp.check(not exists (select 1 from reports where account_id = (select id from acc) and month = '2026-09-01'), who || ' saved nothing');
  end if;
  delete from reports where account_id = (select id from acc);
end $$;
select pg_temp.roles('admin', true);
select pg_temp.roles('lead', true);
select pg_temp.roles('lead2', true);
select pg_temp.roles('backend', true);
select pg_temp.roles('backend2', false);
select pg_temp.roles('cs', false);
select pg_temp.roles('cs2', false);
select pg_temp.roles('sales', false);
select pg_temp.roles('lead', false, 'aal1');
select set_config('request.jwt.claims', '', true);
update profiles set active = false where id = (select v from ids where k = 'lead');
select pg_temp.roles('lead', false);
select set_config('request.jwt.claims', '', true);
update profiles set active = true where id = (select v from ids where k = 'lead');
-- a closed session
update auth.sessions set not_after = now() - interval '1 minute' where id = (select sid from sess where k = 'admin');
select pg_temp.roles('admin', false);
select set_config('request.jwt.claims', '', true);
update auth.sessions set not_after = null where id = (select sid from sess where k = 'admin');
set local role anon;
do $$ declare ok boolean; begin
  begin perform report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 30, pg_temp.e(), pg_temp.fv('r1'), 'x', null); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'anon report_put_range');
  begin perform report_set_dates((select id from acc), '2026-09-01', 'x', null, null, pg_temp.e() - 30, pg_temp.e(), '2026-09-01'); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'anon report_set_dates');
end $$;
reset role;
-- the internal check cannot be called by signed-in people
select pg_temp.act('admin');
set local role authenticated;
do $$ declare ok boolean; begin
  begin perform report_range_check((select id from acc), '2026-09-01', pg_temp.e() - 30, pg_temp.e()); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'report_range_check refused to signed-in people');
end $$;
reset role;

-- ---------------------------------------------------------------- 2. the dates and the slot are checked
select pg_temp.act('backend');
set local role authenticated;
do $$
declare ok boolean; err text; today date := (now() at time zone 'America/Chicago')::date;
begin
  -- From after To
  begin perform report_put_range((select id from acc), '2026-09-01', pg_temp.e(), pg_temp.e() - 1, pg_temp.fv('r1'), 'x', null); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'bad_range', 'From after To refused');
  -- To after today (US Central)
  begin perform report_put_range((select id from acc), '2026-11-01', today - 5, today + 1, pg_temp.fv('r1'), 'x', null); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'bad_range', 'To after today refused');
  -- more than 92 days
  begin perform report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 93, pg_temp.e(), pg_temp.fv('r1'), 'x', null); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'bad_range', '93 days refused');
  -- missing dates
  begin perform report_put_range((select id from acc), '2026-09-01', null, pg_temp.e(), pg_temp.fv('r1'), 'x', null); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'a missing From refused');
  -- slots too far from the worked-out one (2026-09): 2026-06 and 2026-11 are refused
  begin perform report_put_range((select id from acc), '2026-11-01', pg_temp.e() - 30, pg_temp.e(), pg_temp.fv('r1'), 'x', null); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'bad_slot', 'a slot two after refused');
  begin perform report_put_range((select id from acc), '2026-06-01', pg_temp.e() - 30, pg_temp.e(), pg_temp.fv('r1'), 'x', null); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'bad_slot', 'a slot three before refused');
  perform pg_temp.check(not exists (select 1 from reports where account_id = (select id from acc)), 'nothing saved by refused calls');
  -- exactly 92 days, To today: accepted (into the slot of the first report day on or after today)
  perform report_put_range((select id from acc),
    (case when extract(day from today) <= (select d from acc) then date_trunc('month', today) - interval '1 month' else date_trunc('month', today) end)::date,
    today - 92, today, pg_temp.fv('r5'), 'today.pdf', null);
  delete from reports where file_path = pg_temp.fv('r5');
end $$;
reset role;

-- ---------------------------------------------------------------- 3. upload, repeat, replace, two people, delete
-- start this section's Timeline count from nothing (section 1's uploads wrote lines of their own)
delete from change_log where account_id = (select id from acc) and area = 'Reports';
select pg_temp.act('lead');
set local role authenticated;
do $$ declare r jsonb; ok boolean; err text; c int; old text; begin
  r := report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 30, pg_temp.e(), pg_temp.fv('r1'), 'Sept.pdf', null);
  perform pg_temp.check(r->>'status' = 'saved' and r->>'old' is null, 'first upload with dates saved');
  perform pg_temp.check((select period_start = pg_temp.e() - 30 and period_end = pg_temp.e() and month = '2026-09-01' from reports where file_path = pg_temp.fv('r1')), 'dates and slot stored');
  -- the same call again (a retry, or a lost reply)
  r := report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 30, pg_temp.e(), pg_temp.fv('r1'), 'Sept.pdf', null);
  perform pg_temp.check(r->>'status' = 'repeat', 'repeat recognised');
  -- replace, naming the file seen, with new dates
  r := report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 20, pg_temp.e(), pg_temp.fv('r2'), 'Sept v2.pdf', pg_temp.fv('r1'));
  perform pg_temp.check(r->>'status' = 'saved' and r->>'old' = pg_temp.fv('r1'), 'replace returns the old file');
  perform pg_temp.check((select period_start from reports where file_path = pg_temp.fv('r2')) = pg_temp.e() - 20, 'replace keeps the new dates');
  r := report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 20, pg_temp.e(), pg_temp.fv('r2'), 'Sept v2.pdf', pg_temp.fv('r1'));
  perform pg_temp.check(r->>'status' = 'repeat' and r->>'old' is null, 'repeated replace: repeat, nothing to remove');
  -- the second of two people, who saw the first file
  begin perform report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 30, pg_temp.e(), pg_temp.fv('r3'), 'x.pdf', pg_temp.fv('r1')); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'report_changed', 'stale replace refused');
  begin perform report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 30, pg_temp.e(), pg_temp.fv('r3'), 'x.pdf', null); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'report_changed', 'upload over a slot filled meanwhile refused');
  -- a file not in storage, a file of another slot
  begin perform report_put_range((select id from acc), '2026-08-01', pg_temp.e() - 40, pg_temp.e() - 35, (select id from acc) || '/missing.pdf', 'x.pdf', null); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'missing file refused');
  begin perform report_put_range((select id from acc), '2026-08-01', pg_temp.e() - 40, pg_temp.e(), pg_temp.fv('r2'), 'x.pdf', null); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'a file used for another slot refused');
  select count(*) into c from change_log where account_id = (select id from acc) and area = 'Reports' and text in ('Report uploaded', 'Report replaced');
  perform pg_temp.check(c = 2, 'one Timeline line each for upload and replace, none for repeats (' || c || ')');
  perform pg_temp.check(exists (select 1 from change_log where account_id = (select id from acc) and text = 'Report replaced' and to_value = to_char(pg_temp.e() - 20, 'YYYY-MM-DD') || '/' || to_char(pg_temp.e(), 'YYYY-MM-DD')), 'Timeline value is the range');
  -- delete with the code that is live now: works on a report with dates
  old := report_remove((select id from acc), '2026-09-01', pg_temp.fv('r2'));
  perform pg_temp.check(old = pg_temp.fv('r2'), 'report_remove deletes a report with dates');
end $$;
reset role;

-- ---------------------------------------------------------------- 4. a report saved by month (as before) still works
select pg_temp.act('backend');
set local role authenticated;
do $$ declare r jsonb; begin
  r := report_put((select id from acc), '2026-09-01', pg_temp.fv('r3'), 'Old way.pdf', null);
  perform pg_temp.check(r->>'status' = 'saved' and (select period_start is null from reports where file_path = pg_temp.fv('r3')), 'report_put still saves a month-only report');
  r := report_put((select id from acc), '2026-09-01', pg_temp.fv('r3'), 'Old way.pdf', null);
  perform pg_temp.check(r->>'status' = 'repeat', 'report_put repeat still recognised');
  -- replaced with dates by the new code
  r := report_put_range((select id from acc), '2026-09-01', pg_temp.e() - 30, pg_temp.e(), pg_temp.fv('r4'), 'New way.pdf', pg_temp.fv('r3'));
  perform pg_temp.check(r->>'old' = pg_temp.fv('r3') and (select period_end from reports where file_path = pg_temp.fv('r4')) = pg_temp.e(), 'month-only report replaced with dates');
end $$;
reset role;

-- ---------------------------------------------------------------- 5. correcting dates
select pg_temp.act('backend');
set local role authenticated;
do $$ declare r jsonb; ok boolean; err text; c int; s date := pg_temp.e() - 30; e date := pg_temp.e(); begin
  -- same slot, new From
  r := report_set_dates((select id from acc), '2026-09-01', pg_temp.fv('r4'), s, e, s + 3, e, '2026-09-01');
  perform pg_temp.check(r->>'status' = 'saved' and (select period_start from reports where file_path = pg_temp.fv('r4')) = s + 3, 'dates corrected');
  perform pg_temp.check((select from_value = to_char(s, 'YYYY-MM-DD') || '/' || to_char(e, 'YYYY-MM-DD') and to_value = to_char(s + 3, 'YYYY-MM-DD') || '/' || to_char(e, 'YYYY-MM-DD')
    from change_log where account_id = (select id from acc) and text = 'Report dates changed'), 'Timeline: Report dates changed, from and to');
  -- the same call again
  r := report_set_dates((select id from acc), '2026-09-01', pg_temp.fv('r4'), s, e, s + 3, e, '2026-09-01');
  perform pg_temp.check(r->>'status' = 'repeat', 'repeated correction recognised');
  select count(*) into c from change_log where account_id = (select id from acc) and text = 'Report dates changed';
  perform pg_temp.check(c = 1, 'no second Timeline line for a repeat');
  -- someone saw the old dates: refused
  begin perform report_set_dates((select id from acc), '2026-09-01', pg_temp.fv('r4'), s, e, s + 5, e, '2026-09-01'); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'report_changed', 'stale dates refused');
  -- someone saw another file: refused
  begin perform report_set_dates((select id from acc), '2026-09-01', pg_temp.fv('r3'), s + 3, e, s + 5, e, '2026-09-01'); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'report_changed', 'another file refused');
  -- move to the due date after (slot 2026-10, free)
  r := report_set_dates((select id from acc), '2026-09-01', pg_temp.fv('r4'), s + 3, e, s + 3, e, '2026-10-01');
  perform pg_temp.check(r->>'status' = 'saved' and (select month from reports where file_path = pg_temp.fv('r4')) = '2026-10-01', 'moved to the next due date');
  -- a report in 2026-09 again (uploaded the old way), then moving the other one onto it is refused
  r := report_put((select id from acc), '2026-09-01', pg_temp.fv('r5'), 'Sept.pdf', null);
  begin perform report_set_dates((select id from acc), '2026-10-01', pg_temp.fv('r4'), s + 3, e, s + 3, e, '2026-09-01'); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'slot_taken', 'moving onto a slot with a report refused');
  perform pg_temp.check((select month from reports where file_path = pg_temp.fv('r4')) = '2026-10-01' and (select month from reports where file_path = pg_temp.fv('r5')) = '2026-09-01', 'both reports where they were');
  -- a slot too far
  begin perform report_set_dates((select id from acc), '2026-10-01', pg_temp.fv('r4'), s + 3, e, s + 3, e, '2026-12-01'); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'bad_slot', 'a correction to a far slot refused');
  -- a month-only report gets dates: the Timeline's from is its month
  r := report_set_dates((select id from acc), '2026-09-01', pg_temp.fv('r5'), null, null, s - 10, e - 10, '2026-09-01');
  perform pg_temp.check(r->>'status' = 'saved', 'a month-only report gets dates');
  perform pg_temp.check(exists (select 1 from change_log where account_id = (select id from acc) and text = 'Report dates changed' and from_value = 'September 2026'), 'its from is the month, by name');
  -- the uploader and upload time are kept
  perform pg_temp.check((select uploaded_by = (select v from ids where k = 'backend') from reports where file_path = pg_temp.fv('r5')), 'uploader kept');
end $$;
reset role;

-- ---------------------------------------------------------------- 5b. delete, naming the dates
select pg_temp.act('cs');
set local role authenticated;
do $$ declare ok boolean; err text; begin
  begin perform report_delete((select id from acc), '2026-10-01', pg_temp.fv('r4')); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'Not allowed', 'cs report_delete refused');
end $$;
reset role;
select pg_temp.act('lead', 'aal1');
set local role authenticated;
do $$ declare ok boolean; begin
  begin perform report_delete((select id from acc), '2026-10-01', pg_temp.fv('r4')); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'report_delete needs two-step');
end $$;
reset role;
select pg_temp.act('backend');
set local role authenticated;
do $$ declare ok boolean; err text; old text; begin
  begin perform report_delete((select id from acc), '2026-10-01', pg_temp.fv('r3')); ok := true; exception when others then ok := false; err := sqlerrm; end;
  perform pg_temp.check(not ok and err = 'report_changed', 'stale delete refused');
  old := report_delete((select id from acc), '2026-10-01', pg_temp.fv('r4'));
  perform pg_temp.check(old = pg_temp.fv('r4') and not exists (select 1 from reports where file_path = pg_temp.fv('r4')), 'report with dates deleted, its file returned');
  perform pg_temp.check(exists (select 1 from change_log where account_id = (select id from acc) and text = 'Report deleted' and to_value = to_char(pg_temp.e() - 27, 'YYYY-MM-DD') || '/' || to_char(pg_temp.e(), 'YYYY-MM-DD')), 'Timeline: deleted, with its dates');
  begin perform report_delete((select id from acc), '2026-10-01', pg_temp.fv('r4')); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'second delete refused');
  -- a month-only report: its month by name
  perform report_put((select id from acc), '2026-07-01', pg_temp.fv('r6'), 'July.pdf', null);
  perform report_delete((select id from acc), '2026-07-01', pg_temp.fv('r6'));
  perform pg_temp.check(exists (select 1 from change_log where account_id = (select id from acc) and text = 'Report deleted' and to_value = 'July 2026'), 'Timeline: a month-only report deleted, by its month');
end $$;
reset role;
set local role anon;
do $$ declare ok boolean; begin
  begin perform report_delete((select id from acc), '2026-09-01', pg_temp.fv('r5')); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'anon report_delete');
end $$;
reset role;

-- ---------------------------------------------------------------- 6. the table's own rule
do $$ declare ok boolean; begin
  begin update reports set period_end = null where file_path = pg_temp.fv('r5'); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'one date without the other refused');
  perform pg_temp.check((select period_start is not null from reports where file_path = pg_temp.fv('r5')), 'r5 has dates for the next checks');
  begin update reports set period_start = period_end + 1 where file_path = pg_temp.fv('r5'); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'start after end refused');
  -- existing rows without dates are untouched by the migration (here: every other client's reports)
  perform pg_temp.check(not exists (select 1 from reports where account_id <> (select id from acc) and period_start is not null), 'no other report has dates');
end $$;

select 'ALL CHECKS PASSED' as result;
rollback;
