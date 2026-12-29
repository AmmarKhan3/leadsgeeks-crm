-- Checks for 0024 (editing notes, their earlier versions, and the tighter notes_guard), run against a LOCAL database
-- with the made-up people from the local seed (admin ...01, lead ...02, cs ...03, second cs ...04, backend ...05 on
-- the client, backend ...06 not on it, sales ...07, deactivated cs ...08).
-- Everything runs in one transaction that is rolled back at the end, so nothing is left behind. Any failed check
-- stops the run with "FAILED: ...".
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/0024_edit_notes.sql
-- Never run this against the live project.

begin;

-- ---------------------------------------------------------------- setup (as the database owner)
create temp table ids (k text primary key, v uuid);
insert into ids values
  ('admin', '00000000-0000-4000-a000-000000000001'), ('lead', '00000000-0000-4000-a000-000000000002'),
  ('cs', '00000000-0000-4000-a000-000000000003'), ('cs2', '00000000-0000-4000-a000-000000000004'),
  ('backend', '00000000-0000-4000-a000-000000000005'), ('backend2', '00000000-0000-4000-a000-000000000006'),
  ('sales', '00000000-0000-4000-a000-000000000007'), ('old', '00000000-0000-4000-a000-000000000008');
do $$ begin if (select active from profiles where id = '00000000-0000-4000-a000-000000000008') then raise exception 'FAILED: ...08 should be deactivated'; end if; end $$;
insert into auth.sessions (id, user_id) select gen_random_uuid(), v from ids;
create temp table sess as select i.k, s.id as sid, i.v as uid from ids i join auth.sessions s on s.user_id = i.v;

-- the client: led by lead, CS owner cs, backend on its team, no sales person, not cs2's or backend2's
create temp table acc as
  select a.id from accounts a
  where a.lead_id = (select v from ids where k = 'lead') and a.cs_id = (select v from ids where k = 'cs') and a.sales_id is null
    and exists (select 1 from account_backend b where b.account_id = a.id and b.user_id = (select v from ids where k = 'backend'))
    and not exists (select 1 from account_backend b where b.account_id = a.id and b.user_id = (select v from ids where k = 'backend2'))
  limit 1;
do $$ begin if (select count(*) from acc) <> 1 then raise exception 'FAILED: no suitable made-up client'; end if; end $$;

-- notes by cs: a team note, a private note, an open request to backend, a finished request; one by backend (who is
-- then taken off the client) and one by the deactivated person
create temp table n (k text primary key, v uuid);
insert into n values ('team', gen_random_uuid()), ('priv', gen_random_uuid()), ('req', gen_random_uuid()), ('done', gen_random_uuid()), ('be', gen_random_uuid()), ('old', gen_random_uuid()), ('adm', gen_random_uuid());
insert into notes (id, account_id, author, body, kind, is_private, assignee, status, done_at) values
  ((select v from n where k = 'team'), (select id from acc), (select v from ids where k = 'cs'), 'made-up team note', 'note', false, null, 'open', null),
  ((select v from n where k = 'priv'), (select id from acc), (select v from ids where k = 'cs'), 'made-up private note', 'note', true, null, 'open', null),
  ((select v from n where k = 'req'), (select id from acc), (select v from ids where k = 'cs'), 'made-up request', 'request', false, (select v from ids where k = 'backend'), 'open', null),
  ((select v from n where k = 'done'), (select id from acc), (select v from ids where k = 'cs'), 'made-up finished request', 'request', false, (select v from ids where k = 'backend'), 'done', now()),
  ((select v from n where k = 'be'), (select id from acc), (select v from ids where k = 'backend'), 'made-up backend note', 'note', false, null, 'open', null),
  ((select v from n where k = 'old'), (select id from acc), (select v from ids where k = 'old'), 'made-up note by someone deactivated', 'note', false, null, 'open', null),
  ((select v from n where k = 'adm'), (select id from acc), (select v from ids where k = 'admin'), 'made-up admin private note', 'note', true, null, 'open', null);
create temp table note_files_before as select count(*) as c from note_files;
grant select on ids, sess, acc, n to authenticated, anon;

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
create function pg_temp.nid(k text) returns uuid language sql as $$ select v from n where n.k = $1 $$;
grant execute on function pg_temp.nid(text) to authenticated, anon;

-- try an edit as someone; returns the answer's status, or the error text
create function pg_temp.try_edit(who text, note text, p_from text, p_body text, aal text default 'aal2', live boolean default true) returns text language plpgsql as $$
declare r jsonb;
begin
  perform pg_temp.act(who, aal, live);
  set local role authenticated;
  begin
    r := note_edit(pg_temp.nid(note), p_from, p_body);
    reset role;
    return r ->> 'status';
  exception when others then
    reset role;
    return sqlerrm;
  end;
end $$;
create function pg_temp.body(note text) returns text language sql as $$ select body from notes where id = pg_temp.nid($1) $$;
create function pg_temp.vcount(note text) returns int language sql as $$ select count(*)::int from note_versions where note_id = pg_temp.nid($1) $$;
create function pg_temp.logs(t text) returns int language sql as $$ select count(*)::int from change_log where account_id = (select id from acc) and area = 'Notes' and text = $1 $$;

-- ---------------------------------------------------------------- 1. who may edit
do $$
declare r text;
begin
  -- not the author: admin, lead, assigned backend, unassigned backend, other cs, sales
  foreach r in array array['admin', 'lead', 'backend', 'backend2', 'cs2', 'sales'] loop
    perform pg_temp.check(pg_temp.try_edit(r, 'team', 'made-up team note', 'rewritten by ' || r) = 'Not allowed', r || ' cannot edit cs''s team note');
    perform pg_temp.check(pg_temp.try_edit(r, 'req', 'made-up request', 'rewritten by ' || r) = 'Not allowed', r || ' cannot edit cs''s request');
  end loop;
  perform pg_temp.check(pg_temp.try_edit('admin', 'priv', 'made-up private note', 'x') = 'Not allowed', 'admin cannot edit a private note');
  -- the author, but two-step not finished, or a session that has ended
  perform pg_temp.check(pg_temp.try_edit('cs', 'team', 'made-up team note', 'x', 'aal1') = 'Not allowed', 'cs without two-step');
  perform pg_temp.check(pg_temp.try_edit('cs', 'team', 'made-up team note', 'x', 'aal2', false) = 'Not allowed', 'cs with an ended session');
  -- deactivated author
  perform pg_temp.check(pg_temp.try_edit('old', 'old', 'made-up note by someone deactivated', 'x') = 'Not allowed', 'deactivated author');
  perform pg_temp.check(pg_temp.body('team') = 'made-up team note' and pg_temp.vcount('team') = 0, 'nothing changed by refused edits');
end $$;

-- signed out (anon) cannot call it at all
do $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  begin
    perform note_edit(pg_temp.nid('team'), 'made-up team note', 'x');
    raise exception 'FAILED: anon ran note_edit';
  exception when insufficient_privilege then null;
  end;
  reset role;
end $$;

-- the author who was taken off the client
do $$
begin
  perform pg_temp.check(pg_temp.try_edit('backend', 'be', 'made-up backend note', 'backend edit while on the team') = 'saved', 'backend edits own note while on the team');
  create temp table kept_backend as select * from account_backend where account_id = (select id from acc) and user_id = (select v from ids where k = 'backend');
  delete from account_backend where account_id = (select id from acc) and user_id = (select v from ids where k = 'backend');
  perform pg_temp.check(pg_temp.try_edit('backend', 'be', 'backend edit while on the team', 'after removal') = 'Not allowed', 'author taken off the client');
end $$;

-- ---------------------------------------------------------------- 2. editing by the author
do $$
declare logs0 int := pg_temp.logs('Note edited');
begin
  -- empty, unchanged
  perform pg_temp.check(pg_temp.try_edit('cs', 'team', 'made-up team note', '   ') = 'empty', 'empty text refused');
  perform pg_temp.check(pg_temp.try_edit('cs', 'team', 'made-up team note', 'made-up team note') = 'same', 'unchanged text does nothing');
  perform pg_temp.check(pg_temp.vcount('team') = 0 and (select edited_at from notes where id = pg_temp.nid('team')) is null and pg_temp.logs('Note edited') = logs0, 'unchanged: no mark, no version, no Timeline line');
  -- a real edit
  perform pg_temp.check(pg_temp.try_edit('cs', 'team', 'made-up team note', 'made-up team note, v2') = 'saved', 'cs edits own team note');
  perform pg_temp.check(pg_temp.body('team') = 'made-up team note, v2', 'new text saved');
  perform pg_temp.check((select edited_at from notes where id = pg_temp.nid('team')) is not null, 'edited time set');
  perform pg_temp.check((select body = 'made-up team note' and written_by = (select v from ids where k = 'cs') and replaced_by = written_by from note_versions where note_id = pg_temp.nid('team')), 'old version kept with who');
  perform pg_temp.check(pg_temp.logs('Note edited') = logs0 + 1, 'one Timeline line');
  perform pg_temp.check((select from_value = '' and to_value = '' from change_log where account_id = (select id from acc) and text = 'Note edited' order by at desc limit 1), 'Timeline line carries no text');
  -- the same save sent twice, and a save from a second tab that started before
  perform pg_temp.check(pg_temp.try_edit('cs', 'team', 'made-up team note', 'made-up team note, v2') = 'repeat', 'the same save again succeeds quietly');
  perform pg_temp.check(pg_temp.vcount('team') = 1 and pg_temp.logs('Note edited') = logs0 + 1, 'repeat: still one version and one line');
  perform pg_temp.check(pg_temp.try_edit('cs', 'team', 'made-up team note', 'second tab text') = 'note_changed', 'second tab refused');
  perform pg_temp.check(pg_temp.body('team') = 'made-up team note, v2', 'second tab changed nothing');
  -- position, pin, kind and the rest stay
  perform pg_temp.check((select kind = 'note' and not is_private and author = (select v from ids where k = 'cs') from notes where id = pg_temp.nid('team')), 'kind, privacy and author stay');
  -- requests: open can be edited, finished cannot until reopened
  perform pg_temp.check(pg_temp.try_edit('cs', 'req', 'made-up request', 'made-up request, v2') = 'saved', 'open request edited');
  perform pg_temp.check(pg_temp.logs('Request edited') >= 1, 'Request edited line');
  perform pg_temp.check((select assignee = (select v from ids where k = 'backend') and status = 'open' from notes where id = pg_temp.nid('req')), 'assignee and status stay');
  perform pg_temp.check(pg_temp.try_edit('cs', 'done', 'made-up finished request', 'x') = 'request_done', 'finished request refused');
  -- private: edited, no Timeline line
  perform pg_temp.check(pg_temp.try_edit('cs', 'priv', 'made-up private note', 'made-up private note, v2') = 'saved', 'private note edited');
  perform pg_temp.check(not exists (select 1 from change_log where account_id = (select id from acc) and to_value like '%private%' or from_value like '%private note%'), 'no text of the private note anywhere in change_log');
  perform pg_temp.check(pg_temp.try_edit('admin', 'adm', 'made-up admin private note', 'admin private v2') = 'saved', 'admin edits own private note');
end $$;
-- private edits write no Timeline line: count lines made by this run (team + request edit + backend's edit only)
do $$ begin
  perform pg_temp.check((select count(*) from change_log where account_id = (select id from acc) and area = 'Notes' and text in ('Note edited', 'Request edited') and at >= (select min(replaced_at) from note_versions)) = 3, 'three Timeline lines: no line for the private edits');
end $$;

-- line endings: a form sends CRLF, a script or import may have stored LF; they count as the same text
do $$
declare lf uuid := gen_random_uuid(); crlf uuid := gen_random_uuid(); v0 int;
begin
  insert into n values ('lf', lf), ('crlf', crlf);
  insert into notes (id, account_id, author, body) values
    (lf, (select id from acc), (select v from ids where k = 'cs'), E'line one\nline two'),
    (crlf, (select id from acc), (select v from ids where k = 'cs'), E'line one\r\nline two');
  -- stored LF, started from (and sent) CRLF: the same text, not "changed somewhere else"
  perform pg_temp.check(pg_temp.try_edit('cs', 'lf', E'line one\r\nline two', E'line one\r\nline two') = 'same', 'LF stored, CRLF sent unchanged: same');
  perform pg_temp.check(pg_temp.try_edit('cs', 'crlf', E'line one\nline two', E'line one\nline two') = 'same', 'CRLF stored, LF sent unchanged: same');
  perform pg_temp.check(pg_temp.vcount('lf') = 0 and pg_temp.vcount('crlf') = 0 and (select count(*) from notes where id in (lf, crlf) and edited_at is not null) = 0, 'no version or mark for a line-ending difference');
  -- an LF note can be edited from the CRLF the box sends
  perform pg_temp.check(pg_temp.try_edit('cs', 'lf', E'line one\r\nline two', E'line one\r\nline two\r\nline three') = 'saved', 'LF note edited from CRLF');
  perform pg_temp.check(pg_temp.body('lf') = E'line one\r\nline two\r\nline three' and pg_temp.vcount('lf') = 1, 'saved once');
  -- the same save again, from the old text, with the other line ending: repeat
  perform pg_temp.check(pg_temp.try_edit('cs', 'lf', E'line one\nline two', E'line one\nline two\nline three') = 'repeat', 'repeat across line endings');
  perform pg_temp.check(pg_temp.vcount('lf') = 1, 'still one version');
  -- a real change from a stale start is still refused
  perform pg_temp.check(pg_temp.try_edit('cs', 'lf', E'line one\nline two', E'something else') = 'note_changed', 'stale start still refused');
  -- a trailing space is a different text for the database; the app trims before sending (tested in the browser)
  v0 := pg_temp.vcount('crlf');
  perform pg_temp.check(pg_temp.try_edit('cs', 'crlf', E'line one\r\nline two', E'line one\r\nline two') = 'same' and pg_temp.vcount('crlf') = v0, 'unchanged CRLF: same');
end $$;

-- ---------------------------------------------------------------- 3. who can read earlier versions
create function pg_temp.sees(who text, note text) returns int language plpgsql as $$
declare c int;
begin
  perform pg_temp.act(who);
  set local role authenticated;
  select count(*) into c from note_versions where note_id = pg_temp.nid(note);
  reset role;
  return c;
end $$;
do $$
declare r text;
begin
  perform pg_temp.check(pg_temp.sees('cs', 'team') = 1, 'author reads team versions');
  perform pg_temp.check(pg_temp.sees('admin', 'team') = 1, 'admin reads team versions');
  foreach r in array array['lead', 'backend', 'backend2', 'cs2', 'sales', 'old'] loop
    perform pg_temp.check(pg_temp.sees(r, 'team') = 0, r || ' cannot read team versions');
  end loop;
  perform pg_temp.check(pg_temp.sees('cs', 'priv') = 1, 'author reads private versions');
  perform pg_temp.check(pg_temp.sees('admin', 'priv') = 0, 'admin cannot read someone''s private versions');
  perform pg_temp.check(pg_temp.sees('admin', 'adm') = 1, 'admin reads own private versions');
  perform pg_temp.check(pg_temp.sees('cs', 'adm') = 0, 'cs cannot read the admin''s private versions');
  -- the author's two-step not finished
  perform pg_temp.act('cs', 'aal1');
  set local role authenticated;
  perform pg_temp.check((select count(*) from note_versions) = 0, 'no versions without two-step');
  reset role;
  -- the author taken off the client no longer reads theirs
  perform pg_temp.check(pg_temp.sees('backend', 'be') = 0, 'author taken off the client cannot read versions');
end $$;
do $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  begin
    perform count(*) from note_versions;
    raise exception 'FAILED: anon read note_versions';
  exception when insufficient_privilege then null;
  end;
  reset role;
end $$;

-- ---------------------------------------------------------------- 4. nobody changes or removes versions
create function pg_temp.blocked(who text, sql text) returns boolean language plpgsql as $$
begin
  perform pg_temp.act(who);
  set local role authenticated;
  begin
    execute sql;
    reset role;
    return false;
  exception when others then
    reset role;
    return true;
  end;
end $$;
do $$
declare r text;
begin
  foreach r in array array['cs', 'admin'] loop
    perform pg_temp.check(pg_temp.blocked(r, 'update note_versions set body = ''x'''), r || ' cannot change versions');
    perform pg_temp.check(pg_temp.blocked(r, 'delete from note_versions'), r || ' cannot remove versions');
    perform pg_temp.check(pg_temp.blocked(r, format('insert into note_versions (note_id, body, written_by, written_at, replaced_by) values (%L, ''fake'', %L, now(), %L)', pg_temp.nid('team'), (select v from ids where k = r), (select v from ids where k = r))), r || ' cannot add versions');
  end loop;
end $$;
-- not even the database owner (the server's key)
do $$
begin
  begin update note_versions set body = 'x'; raise exception 'FAILED: owner changed a version'; exception when insufficient_privilege then null; end;
  begin delete from note_versions where note_id = pg_temp.nid('team'); raise exception 'FAILED: owner removed a version'; exception when insufficient_privilege then null; end;
  begin truncate note_versions; raise exception 'FAILED: owner emptied versions'; exception when insufficient_privilege then null; end;
  perform pg_temp.check(pg_temp.vcount('team') = 1, 'version still there');
end $$;

-- ---------------------------------------------------------------- 5. direct changes to notes
do $$
declare r text;
begin
  foreach r in array array['cs', 'admin'] loop
    perform pg_temp.check(pg_temp.blocked(r, format('update notes set body = ''sneaky'' where id = %L', pg_temp.nid('team'))), r || ' cannot change text directly');
    perform pg_temp.check(pg_temp.blocked(r, format('update notes set edited_at = null where id = %L', pg_temp.nid('team'))), r || ' cannot change the edited time directly');
    perform pg_temp.check(pg_temp.blocked(r, format('update notes set is_private = true where id = %L', pg_temp.nid('team'))), r || ' cannot make a team note private');
  end loop;
  perform pg_temp.check(pg_temp.blocked('cs', format('update notes set is_private = false where id = %L', pg_temp.nid('priv'))), 'cs cannot share a private note');
  -- the server's key too
  begin update notes set body = 'by the server' where id = pg_temp.nid('team'); raise exception 'FAILED: owner changed text directly'; exception when insufficient_privilege then null; end;
  begin update notes set is_private = true where id = pg_temp.nid('team'); raise exception 'FAILED: owner changed privacy'; exception when insufficient_privilege then null; end;
  perform pg_temp.check(pg_temp.body('team') = 'made-up team note, v2', 'text unchanged by direct attempts');
end $$;

-- mark done, reopen, pin and reply still work for those who can do them today
create function pg_temp.works(who text, sql text) returns boolean language plpgsql as $$
declare c int;
begin
  perform pg_temp.act(who);
  set local role authenticated;
  execute sql;
  get diagnostics c = row_count;
  reset role;
  return c = 1;
end $$;
do $$
begin
  -- backend was taken off the client above; put them back
  insert into account_backend select * from kept_backend;
  perform pg_temp.check(pg_temp.works('backend', format('update notes set status = ''done'', done_at = now() where id = %L', pg_temp.nid('req'))), 'assignee marks done');
  perform pg_temp.check(pg_temp.works('cs', format('update notes set status = ''open'', done_at = null where id = %L', pg_temp.nid('req'))), 'author reopens');
  perform pg_temp.check(pg_temp.works('lead', format('update notes set status = ''done'', done_at = now() where id = %L', pg_temp.nid('req'))), 'lead marks done');
  perform pg_temp.check(pg_temp.works('admin', format('update notes set status = ''open'', done_at = null where id = %L', pg_temp.nid('req'))), 'admin reopens');
  perform pg_temp.check(pg_temp.works('lead', format('update notes set pinned = true where id = %L', pg_temp.nid('team'))), 'lead pins');
  perform pg_temp.check(pg_temp.works('cs', format('update notes set pinned = false where id = %L', pg_temp.nid('team'))), 'author unpins');
  perform pg_temp.check(pg_temp.works('cs', format('update notes set pinned = true where id = %L', pg_temp.nid('priv'))), 'author pins own private note');
  perform pg_temp.check(pg_temp.works('backend', format('update notes set reply = ''made-up reply'' where id = %L', pg_temp.nid('req'))), 'backend replies');
  perform pg_temp.check(pg_temp.blocked('sales', format('update notes set pinned = true where id = %L', pg_temp.nid('team'))) or not pg_temp.works('sales', format('update notes set pinned = true where id = %L', pg_temp.nid('team'))), 'sales still cannot pin');
  perform pg_temp.check(pg_temp.body('req') = 'made-up request, v2' and (select reply from notes where id = pg_temp.nid('req')) = 'made-up reply', 'request text kept through done, reopen and reply');
end $$;

-- ---------------------------------------------------------------- 6. versions go with their note
do $$
begin
  perform pg_temp.check(pg_temp.vcount('team') = 1, 'version before delete');
  delete from notes where id = pg_temp.nid('team');
  perform pg_temp.check(pg_temp.vcount('team') = 0, 'versions removed with the note');
  perform pg_temp.check((select count(*) from note_files) = (select c from note_files_before), 'no files touched');
end $$;

\echo ALL CHECKS PASSED
rollback;
