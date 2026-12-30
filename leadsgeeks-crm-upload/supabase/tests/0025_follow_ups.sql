-- Checks for 0025 (Follow-ups), run against a LOCAL database with the made-up people from the local seed (admin ...01,
-- lead ...02, cs ...03, second cs ...04, backend ...05 on the client, backend ...06 not on it, sales ...07,
-- deactivated cs ...08). Every role, directly against the tables and functions.
-- Everything runs in one transaction that is rolled back at the end. Any failed check stops the run with "FAILED: ...".
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/0025_follow_ups.sql
-- Never run this against the live project.

begin;

-- ---------------------------------------------------------------- setup (as the database owner)
create temp table ids (k text primary key, v uuid);
insert into ids values
  ('admin', '00000000-0000-4000-a000-000000000001'), ('lead', '00000000-0000-4000-a000-000000000002'),
  ('cs', '00000000-0000-4000-a000-000000000003'), ('cs2', '00000000-0000-4000-a000-000000000004'),
  ('backend', '00000000-0000-4000-a000-000000000005'), ('backend2', '00000000-0000-4000-a000-000000000006'),
  ('sales', '00000000-0000-4000-a000-000000000007'), ('old', '00000000-0000-4000-a000-000000000008');
insert into auth.sessions (id, user_id) select gen_random_uuid(), v from ids;
create temp table sess as select i.k, s.id as sid, i.v as uid from ids i join auth.sessions s on s.user_id = i.v;

-- client A: CS owner cs, led by lead, backend on its team, sales person sales (so sales can open the client)
-- client L: the team lead is its CS owner (and its lead)
create temp table acc (k text primary key, id uuid);
insert into acc select 'A', a.id from accounts a
  where a.lead_id = (select v from ids where k = 'lead') and a.cs_id = (select v from ids where k = 'cs')
    and exists (select 1 from account_backend b where b.account_id = a.id and b.user_id = (select v from ids where k = 'backend'))
    and not exists (select 1 from account_backend b where b.account_id = a.id and b.user_id = (select v from ids where k = 'backend2'))
  order by a.business limit 1;
insert into acc select 'L', a.id from accounts a where a.id <> (select id from acc where k = 'A') order by a.business limit 1;
update accounts set sales_id = (select v from ids where k = 'sales') where id = (select id from acc where k = 'A');
update accounts set cs_id = (select v from ids where k = 'lead'), lead_id = (select v from ids where k = 'lead') where id = (select id from acc where k = 'L');
do $$ begin if (select count(*) from acc) <> 2 then raise exception 'FAILED: no suitable made-up clients'; end if; end $$;
grant select on ids, sess, acc to authenticated, anon;

create function pg_temp.act(who text, aal text default 'aal2', live boolean default true) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', 'authenticated', 'aal', aal,
    'session_id', case when live then s.sid else gen_random_uuid() end)::text, true)
  from sess s where s.k = who;
end $$;
grant execute on function pg_temp.act(text, text, boolean) to authenticated;
create function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if;
end $$;
grant execute on function pg_temp.check(boolean, text) to authenticated, anon;
-- the made-up people's own day (US Central, the default since 0026; US Eastern under 0025 alone)
create function pg_temp.today() returns date language sql as $$ select (now() at time zone case when exists (select 1 from pg_proc where proname = 'company_day') then 'America/Chicago' else 'America/New_York' end)::date $$;
grant execute on function pg_temp.today() to authenticated, anon;
create function pg_temp.aid(k text) returns uuid language sql as $$ select id from acc where acc.k = $1 $$;
grant execute on function pg_temp.aid(text) to authenticated, anon;

-- run a statement as someone; returns 'ok', the function's answer status, or the error text
create function pg_temp.run(who text, stmt text, aal text default 'aal2', live boolean default true) returns text language plpgsql as $$
declare r jsonb;
begin
  if who = 'anon' then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
  else
    perform pg_temp.act(who, aal, live);
    set local role authenticated;
  end if;
  begin
    execute stmt into r;
    reset role; perform set_config('request.jwt.claims', '', true);
    return coalesce(r ->> 'status', 'ok');
  exception when others then
    reset role; perform set_config('request.jwt.claims', '', true);
    return sqlerrm;
  end;
end $$;
-- how many rows of a table someone can read for client k
create function pg_temp.sees(who text, k text, aal text default 'aal2', live boolean default true) returns int language plpgsql as $$
declare c int;
begin
  perform pg_temp.act(who, aal, live);
  set local role authenticated;
  select count(*) into c from follow_ups where account_id = pg_temp.aid(k);
  reset role; perform set_config('request.jwt.claims', '', true);
  return c;
end $$;
create function pg_temp.stats(who text, k text) returns int language plpgsql as $$
declare c int;
begin
  perform pg_temp.act(who);
  set local role authenticated;
  select count(*) into c from follow_up_stats(pg_temp.today()) s where s.account_id = pg_temp.aid(k);
  reset role; perform set_config('request.jwt.claims', '', true);
  return c;
end $$;
create function pg_temp.log(who text, k text, ch text, d date, s text, key uuid default gen_random_uuid(), aal text default 'aal2', live boolean default true) returns text language sql as $$
  select pg_temp.run(who, format('select follow_up_log(%L, %L, %L, %L, %L)', pg_temp.aid(k), ch, d, s, key), aal, live)
$$;
create temp table logs_before as select count(*) c from change_log;
create temp table notif_before as select count(*) c from notifications;

-- ---------------------------------------------------------------- 1. logging: who may
do $$
declare r text;
begin
  -- the CS owner and an admin
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today(), 'made-up call') = 'saved', 'cs owner logs a call');
  perform pg_temp.check(pg_temp.log('admin', 'A', 'email', pg_temp.today(), 'made-up email by admin') = 'saved', 'admin logs an email');
  perform pg_temp.check(pg_temp.log('lead', 'L', 'sms', pg_temp.today(), 'made-up sms by lead who is cs owner') = 'saved', 'a team lead who is the CS owner logs');
  -- nobody else, for client A: a lead who is only its lead, other cs, assigned and unassigned backend, sales
  foreach r in array array['lead', 'cs2', 'backend', 'backend2', 'sales', 'old'] loop
    perform pg_temp.check(pg_temp.log(r, 'A', 'call', pg_temp.today(), 'x by ' || r) = 'Not allowed', r || ' cannot log on client A');
  end loop;
  perform pg_temp.check(pg_temp.log('anon', 'A', 'call', pg_temp.today(), 'x') like '%permission denied%', 'signed out cannot log');
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today(), 'x', gen_random_uuid(), 'aal1') = 'Not allowed', 'no two-step: cannot log');
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today(), 'x', gen_random_uuid(), 'aal2', false) = 'Not allowed', 'ended session: cannot log');
end $$;

-- backend or sales never, even when their id is in cs_id
update accounts set cs_id = (select v from ids where k = 'backend') where id = pg_temp.aid('A');
select pg_temp.check(pg_temp.log('backend', 'A', 'call', pg_temp.today(), 'x') = 'Not allowed', 'backend as cs_id cannot log');
select pg_temp.check(pg_temp.sees('backend', 'A') = 0, 'backend as cs_id sees nothing');
update accounts set cs_id = (select v from ids where k = 'sales') where id = pg_temp.aid('A');
select pg_temp.check(pg_temp.log('sales', 'A', 'call', pg_temp.today(), 'x') = 'Not allowed', 'sales as cs_id cannot log');
select pg_temp.check(pg_temp.sees('sales', 'A') = 0, 'sales as cs_id sees nothing');
update accounts set cs_id = (select v from ids where k = 'cs') where id = pg_temp.aid('A');

-- ---------------------------------------------------------------- 2. the form's rules
do $$
declare kk uuid := gen_random_uuid();
begin
  perform pg_temp.check(pg_temp.log('cs', 'A', 'sms', pg_temp.today(), 'made-up double click', kk) = 'saved', 'first click saves');
  perform pg_temp.check(pg_temp.log('cs', 'A', 'sms', pg_temp.today(), 'made-up double click', kk) = 'repeat', 'second click: repeat');
  perform pg_temp.check((select count(*) from follow_ups where request_key = kk) = 1, 'a double click saves once');
  perform pg_temp.check(pg_temp.log('admin', 'A', 'sms', pg_temp.today(), 'someone else with the same key', kk) = 'Not allowed', 'another person cannot reuse a key');
  -- two separate contacts the same day both count
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today(), 'made-up second call today') = 'saved', 'a second contact the same day');
  perform pg_temp.check((select count(*) from follow_ups where account_id = pg_temp.aid('A') and contact_on = pg_temp.today() and author = (select v from ids where k = 'cs')) = 3, 'three contacts by cs today');
  -- dates: today and up to 7 days back; never ahead, never 8 days back
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today() - 7, 'made-up a week ago') = 'saved', '7 days back is allowed');
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today() - 8, 'x') = 'bad_date', '8 days back is refused');
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today() + 2, 'x') = 'bad_date', 'the future is refused');
  perform pg_temp.check(pg_temp.log('cs', 'A', 'fax', pg_temp.today(), 'x') = 'bad_channel', 'only call, sms or email');
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today(), '   ') = 'empty', 'an empty summary is refused');
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today(), repeat('x', 2001)) = 'too_long', 'over 2000 characters is refused');
  perform pg_temp.check((select summary from follow_ups where request_key = kk) = 'made-up double click', 'stored as typed');
  perform pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today(), '  made-up trimmed  ') = 'saved', 'trimmed');
  perform pg_temp.check(exists (select 1 from follow_ups where summary = 'made-up trimmed'), 'the summary is trimmed');
end $$;

-- "today" is the person's own day: a Pakistan-time setting moves it
update profiles set notify_prefs = coalesce(notify_prefs, '{}'::jsonb) || '{"remind_at":"12 Asia/Karachi"}' where id = (select v from ids where k = 'cs');
select pg_temp.check(pg_temp.run('cs', 'select jsonb_build_object(''status'', follow_up_today()::text)') = ((now() at time zone 'Asia/Karachi')::date)::text, 'today follows the person''s time zone');
update profiles set notify_prefs = notify_prefs - 'remind_at' where id = (select v from ids where k = 'cs');
select pg_temp.check(pg_temp.run('cs', 'select jsonb_build_object(''status'', follow_up_today()::text)') = pg_temp.today()::text, 'the default zone');

-- ---------------------------------------------------------------- 3. reading
do $$
declare r text;
begin
  perform pg_temp.check(pg_temp.sees('cs', 'A') >= 6, 'the CS owner reads the client''s contacts');
  perform pg_temp.check(pg_temp.sees('admin', 'A') = pg_temp.sees('cs', 'A'), 'an admin reads them too');
  perform pg_temp.check(pg_temp.sees('lead', 'L') = 1, 'a lead who is the CS owner reads them');
  perform pg_temp.check(pg_temp.sees('admin', 'L') = 1, 'admin reads client L');
  foreach r in array array['lead', 'cs2', 'backend', 'backend2', 'sales', 'old'] loop
    perform pg_temp.check(pg_temp.sees(r, 'A') = 0, r || ' reads nothing of client A');
    perform pg_temp.check(pg_temp.stats(r, 'A') = 0, r || ' gets no numbers for client A');
  end loop;
  perform pg_temp.check(pg_temp.sees('cs', 'L') = 0, 'cs reads nothing of client L');
  perform pg_temp.check(pg_temp.stats('cs', 'A') = 1 and pg_temp.stats('admin', 'A') = 1 and pg_temp.stats('lead', 'L') = 1, 'numbers for those who may');
  perform pg_temp.check(pg_temp.sees('cs', 'A', 'aal1') = 0, 'no two-step: reads nothing');
  perform pg_temp.check(pg_temp.sees('cs', 'A', 'aal2', false) = 0, 'ended session: reads nothing');
  perform pg_temp.check(pg_temp.sees('admin', 'A', 'aal2', false) = 0, 'admin with an ended session: reads nothing');
  perform pg_temp.check(pg_temp.run('anon', 'select jsonb_build_object(''status'', count(*)::text) from follow_ups') like '%permission denied%', 'signed out: no access to follow_ups');
  perform pg_temp.check(pg_temp.run('anon', 'select jsonb_build_object(''status'', count(*)::text) from follow_up_stats(pg_temp.today())') like '%permission denied%', 'signed out: no access to the numbers');
  perform pg_temp.check(pg_temp.run('anon', 'select jsonb_build_object(''status'', count(*)::text) from follow_up_versions') like '%permission denied%', 'signed out: no access to versions');
  perform pg_temp.check(pg_temp.run('anon', 'select jsonb_build_object(''status'', count(*)::text) from follow_up_clock') like '%permission denied%', 'signed out: no access to the clock');
  foreach r in array array['lead', 'cs2', 'backend', 'backend2', 'sales'] loop
    perform pg_temp.check(pg_temp.run(r, format('select jsonb_build_object(''status'', count(*)::text) from follow_up_clock where account_id = %L', pg_temp.aid('A'))) = '0', r || ' cannot read client A''s clock');
  end loop;
end $$;

-- deactivated: the CS owner of the client, once deactivated, sees nothing
update accounts set cs_id = (select v from ids where k = 'old') where id = pg_temp.aid('L');
select pg_temp.check(pg_temp.sees('old', 'L') = 0, 'a deactivated CS owner reads nothing');
update accounts set cs_id = (select v from ids where k = 'lead') where id = pg_temp.aid('L');

-- ---------------------------------------------------------------- 4. nobody writes directly
do $$
declare r text; f uuid := (select id from follow_ups where account_id = pg_temp.aid('A') and author = (select v from ids where k = 'cs') order by created_at limit 1);
begin
  foreach r in array array['admin', 'cs', 'lead', 'backend', 'sales'] loop
    perform pg_temp.check(pg_temp.run(r, format('insert into follow_ups (account_id, channel, contact_on, summary, author, request_key) values (%L, ''call'', pg_temp.today(), ''direct'', auth.uid(), gen_random_uuid())', pg_temp.aid('A'))) like '%permission denied%', r || ' cannot insert directly');
    perform pg_temp.check(pg_temp.run(r, format('update follow_ups set summary = ''direct'' where id = %L', f)) like '%permission denied%', r || ' cannot update directly');
    perform pg_temp.check(pg_temp.run(r, format('delete from follow_ups where id = %L', f)) like '%permission denied%', r || ' cannot delete directly');
    perform pg_temp.check(pg_temp.run(r, format('insert into follow_up_clock (account_id, counts_from, first_reminder, reason) values (%L, pg_temp.today(), pg_temp.today(), ''start'')', pg_temp.aid('A'))) like '%permission denied%', r || ' cannot write the clock');
    perform pg_temp.check(pg_temp.run(r, format('insert into follow_up_versions (follow_up_id, channel, summary, written_by, written_at, replaced_by) values (%L, ''call'', ''x'', auth.uid(), now(), auth.uid())', f)) like '%permission denied%', r || ' cannot write versions');
  end loop;
  -- the server's own key cannot change the summary, the date or the author either, nor undo a removal
  begin update follow_ups set summary = 'by the server' where id = f; raise exception 'FAILED: the server changed a summary';
  exception when others then perform pg_temp.check(sqlerrm like '%only be changed with Edit%', 'the server cannot change a summary: ' || sqlerrm); end;
  begin update follow_ups set contact_on = contact_on - 1 where id = f; raise exception 'FAILED: the server changed a date';
  exception when others then perform pg_temp.check(sqlerrm like '%cannot change%', 'the server cannot change a date'); end;
  begin update follow_ups set removed_at = now() where id = f; raise exception 'FAILED: the server removed directly';
  exception when others then perform pg_temp.check(sqlerrm like '%only be removed%', 'the server cannot remove directly'); end;
end $$;

-- ---------------------------------------------------------------- 5. editing
create temp table e as select id, summary, channel from follow_ups where account_id = pg_temp.aid('A') and summary = 'made-up call';
grant select on e to authenticated;
create function pg_temp.edit(who text, p_from text, p_from_ch text, ch text, s text) returns text language sql as $$
  select pg_temp.run(who, format('select follow_up_edit(%L, %L, %L, %L, %L)', (select id from e), p_from, p_from_ch, ch, s))
$$;
do $$
declare r text;
begin
  foreach r in array array['admin', 'lead', 'cs2', 'backend', 'sales'] loop
    perform pg_temp.check(pg_temp.edit(r, 'made-up call', 'call', 'call', 'by ' || r) = 'Not allowed', r || ' cannot edit cs''s contact');
  end loop;
  perform pg_temp.check(pg_temp.edit('cs', 'made-up call', 'call', 'call', 'made-up call') = 'same', 'unchanged: same');
  perform pg_temp.check(pg_temp.edit('cs', 'made-up call', 'call', 'sms', 'made-up call, corrected') = 'saved', 'the author corrects summary and channel');
  perform pg_temp.check((select summary || '/' || channel from follow_ups where id = (select id from e)) = 'made-up call, corrected/sms', 'stored');
  perform pg_temp.check((select edited_at is not null from follow_ups where id = (select id from e)), 'edited mark');
  perform pg_temp.check((select count(*) from follow_up_versions where follow_up_id = (select id from e)) = 1, 'one earlier version');
  perform pg_temp.check(pg_temp.edit('cs', 'made-up call', 'call', 'sms', 'made-up call, corrected') = 'repeat', 'the same save again: repeat');
  perform pg_temp.check(pg_temp.edit('cs', 'made-up call', 'call', 'call', 'stale tab') = 'note_changed', 'a stale start is refused');
  perform pg_temp.check(pg_temp.edit('cs', 'made-up call, corrected', 'call', 'call', 'x') = 'note_changed', 'a stale channel is refused');
  perform pg_temp.check(pg_temp.edit('cs', E'made-up call, corrected', 'sms', 'sms', E'made-up call, corrected') = 'same', 'unchanged after edit: same');
  perform pg_temp.check(pg_temp.edit('cs', 'made-up call, corrected', 'sms', 'sms', '  ') = 'empty', 'empty refused');
  perform pg_temp.check((select count(*) from follow_up_versions where follow_up_id = (select id from e)) = 1, 'still one version');
  -- versions: the author and admins
  perform pg_temp.check(pg_temp.run('cs', format('select jsonb_build_object(''status'', count(*)::text) from follow_up_versions where follow_up_id = %L', (select id from e))) = '1', 'the author reads the earlier version');
  perform pg_temp.check(pg_temp.run('admin', format('select jsonb_build_object(''status'', count(*)::text) from follow_up_versions where follow_up_id = %L', (select id from e))) = '1', 'an admin reads it');
  foreach r in array array['lead', 'cs2', 'backend', 'sales'] loop
    perform pg_temp.check(pg_temp.run(r, format('select jsonb_build_object(''status'', count(*)::text) from follow_up_versions where follow_up_id = %L', (select id from e))) = '0', r || ' cannot read versions');
  end loop;
  -- line endings alike
  perform pg_temp.check(pg_temp.edit('cs', 'made-up call, corrected', 'sms', 'sms', E'line one\r\nline two') = 'saved', 'a CRLF edit');
  perform pg_temp.check(pg_temp.edit('cs', E'line one\nline two', 'sms', 'sms', E'line one\nline two') = 'same', 'CRLF against LF: same');
  perform pg_temp.check(pg_temp.edit('cs', E'line one\nline two', 'sms', 'sms', E'line one\nline two, again') = 'saved', 'LF start against CRLF stored saves');
end $$;

-- ---------------------------------------------------------------- 6. after the CS owner changes
update accounts set cs_id = (select v from ids where k = 'cs2') where id = pg_temp.aid('A');
select pg_temp.check(pg_temp.sees('cs2', 'A') >= 6, 'the new CS owner reads the history');
select pg_temp.check(pg_temp.sees('cs', 'A') = 0, 'the old CS owner no longer does');
select pg_temp.check(pg_temp.edit('cs', E'line one\nline two, again', 'sms', 'sms', 'after losing the client') = 'Not allowed', 'the old owner can no longer edit');
select pg_temp.check(pg_temp.log('cs', 'A', 'call', pg_temp.today(), 'x') = 'Not allowed', 'the old owner can no longer log');
select pg_temp.check(pg_temp.log('cs2', 'A', 'call', pg_temp.today(), 'made-up by the new owner') = 'saved', 'the new owner logs');
select pg_temp.check(pg_temp.run('cs', format('select jsonb_build_object(''status'', count(*)::text) from follow_up_versions where follow_up_id = %L', (select id from e))) = '0', 'the old owner no longer reads versions');

-- ---------------------------------------------------------------- 7. removing (admins only)
do $$
declare r text; f uuid := (select id from e);
begin
  foreach r in array array['cs2', 'cs', 'lead', 'backend', 'sales'] loop
    perform pg_temp.check(pg_temp.run(r, format('select follow_up_remove(%L)', f)) = 'Not allowed', r || ' cannot remove');
  end loop;
  perform pg_temp.check(pg_temp.run('admin', format('select follow_up_remove(%L)', f), 'aal1') = 'Not allowed', 'admin without two-step cannot remove');
  perform pg_temp.check(pg_temp.run('admin', format('select follow_up_remove(%L)', f)) = 'removed', 'admin removes');
  perform pg_temp.check(pg_temp.run('admin', format('select follow_up_remove(%L)', f)) = 'already', 'removing again: already');
  perform pg_temp.check((select removed_by = (select v from ids where k = 'admin') and removed_at is not null from follow_ups where id = f), 'kept, with who and when');
  perform pg_temp.check(pg_temp.run('cs2', format('select jsonb_build_object(''status'', count(*)::text) from follow_ups where id = %L', f)) = '0', 'the CS owner no longer sees a removed contact');
  perform pg_temp.check(pg_temp.run('admin', format('select jsonb_build_object(''status'', count(*)::text) from follow_ups where id = %L', f)) = '1', 'admins still see it');
  perform pg_temp.check(pg_temp.run('cs2', format('select jsonb_build_object(''status'', (select count(*) from follow_up_stats(pg_temp.today()) s, unnest(s.recent) d where s.account_id = %L)::text)', pg_temp.aid('A'))) = (select count(*)::text from follow_ups where account_id = pg_temp.aid('A') and removed_at is null and contact_on > pg_temp.today() - 40), 'a removed contact stops counting');
end $$;

-- ---------------------------------------------------------------- 8. the clock
do $$
declare c int := (select count(*) from follow_up_clock);
begin
  -- an account approved later gets a row; coming back from On hold too; other changes do not
  update accounts set status = 'On hold' where id = pg_temp.aid('L');
  perform pg_temp.check((select count(*) from follow_up_clock) = c, 'going on hold adds nothing');
  update accounts set status = 'Active' where id = pg_temp.aid('L');
  perform pg_temp.check((select count(*) from follow_up_clock) = c + 1, 'coming back adds a row');
  perform pg_temp.check((select reason = 'resumed' and counts_from = greatest(pg_temp.today(), date '2027-01-04')
    and first_reminder = greatest(pg_temp.today() + 10, date '2027-01-04')
    from follow_up_clock where account_id = pg_temp.aid('L') order by created_at desc, id desc limit 1), 'resumed: the 10 days start again');
  update accounts set status = 'Past due' where id = pg_temp.aid('L');
  perform pg_temp.check((select count(*) from follow_up_clock) = c + 1, 'Active to Past due adds nothing');
  update accounts set approval = 'pending' where id = pg_temp.aid('L');
  update accounts set approval = 'approved' where id = pg_temp.aid('L');
  perform pg_temp.check((select reason from follow_up_clock where account_id = pg_temp.aid('L') order by created_at desc, id desc limit 1) = 'approved', 'approval adds a row');
end $$;

-- the January spread (the same statement as the migration), for 28 clients of one CS owner and 3 of another
do $$
declare per int[];
begin
  create temp table spread_acc (id uuid, cs uuid, business text);
  insert into spread_acc select gen_random_uuid(), '00000000-0000-4000-a000-000000000003', 'Client ' || lpad(g::text, 2, '0') from generate_series(1, 28) g;
  insert into spread_acc select gen_random_uuid(), '00000000-0000-4000-a000-000000000004', 'Other ' || g from generate_series(1, 3) g;
  create temp table spread as
    select a.id, a.cs, date '2027-01-04' + ((row_number() over (partition by a.cs order by lower(a.business), a.id) - 1) % 5)::int as d from spread_acc a;
  select array_agg(n order by d) into per from (select d, count(*) n from spread where cs = '00000000-0000-4000-a000-000000000003' group by d) x;
  perform pg_temp.check(per = array[6, 6, 6, 5, 5], '28 clients: 6, 6, 6, 5, 5 over Monday to Friday');
  perform pg_temp.check((select min(d) = date '2027-01-04' and max(d) = date '2027-01-08' from spread), 'only 4 to 8 January');
  perform pg_temp.check((select count(distinct d) from spread where cs = '00000000-0000-4000-a000-000000000004') = 3, '3 clients: 3 different days');
end $$;

-- the reminders' own function is for the server's key only, one row per client however many contacts
select pg_temp.check(pg_temp.run('admin', 'select jsonb_build_object(''status'', count(*)::text) from follow_up_reminder_stats()') like '%permission denied%', 'signed-in people cannot call follow_up_reminder_stats');
select pg_temp.check(pg_temp.run('anon', 'select jsonb_build_object(''status'', count(*)::text) from follow_up_reminder_stats()') like '%permission denied%', 'signed out cannot call follow_up_reminder_stats');
-- 1,200 contacts on one client in the last 45 days (more than the API's 1,000-row limit as plain rows)
insert into follow_ups (account_id, channel, contact_on, summary, author, request_key)
select pg_temp.aid('L'), 'call', current_date - (g % 40), 'made-up bulk ' || g, (select v from ids where k = 'lead'), gen_random_uuid() from generate_series(1, 1200) g;
do $$
declare n int; rows int; total int; l uuid := pg_temp.aid('L'); fr date;
begin
  set local role service_role;
  select count(*), sum(cardinality(recent)) filter (where account_id = l), max(first_reminder) filter (where account_id = l) into rows, n, fr from follow_up_reminder_stats();
  reset role;
  select count(*) into total from accounts;
  perform pg_temp.check(rows = total, 'one row per client (' || rows || ' of ' || total || ')');
  perform pg_temp.check(n = (select count(*) from follow_ups where account_id = pg_temp.aid('L') and removed_at is null and contact_on > current_date - 45), 'every recent contact of the busy client is in its row: ' || n);
  perform pg_temp.check(n >= 1200, 'more than 1,000 contacts all counted');
  perform pg_temp.check(fr is not null, 'its clock comes with it');
  perform pg_temp.check(fr = (select first_reminder from follow_up_clock where account_id = l order by created_at desc, id desc limit 1), 'the latest clock row wins');
end $$;
-- a contact dated after the person's day (logged from another time zone) is in "recent"
insert into follow_ups (account_id, channel, contact_on, summary, author, request_key)
values (pg_temp.aid('A'), 'sms', pg_temp.today() + 1, 'made-up dated tomorrow', (select v from ids where k = 'admin'), gen_random_uuid());
select pg_temp.check(pg_temp.run('admin', format('select jsonb_build_object(''status'', (select (%L::date = any (recent))::text from follow_up_stats(%L) where account_id = %L))', pg_temp.today() + 1, pg_temp.today(), pg_temp.aid('A'))) = 'true', 'a later-dated contact is counted');

-- ---------------------------------------------------------------- 9. nothing reaches the Timeline or notifications
select pg_temp.check((select count(*) from change_log) = (select c from logs_before), 'nothing written to change_log');
select pg_temp.check((select count(*) from notifications) = (select c from notif_before), 'no notifications');

\echo ALL CHECKS PASSED
rollback;
