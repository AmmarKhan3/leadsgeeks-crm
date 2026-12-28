-- Checks for 0023 (report uploads by team leads, replace and delete, files on notes and requests), run against a
-- LOCAL database with the made-up people from the local seed (admin ...01, lead ...02, cs ...03, second cs ...04,
-- backend ...05 on the client, backend ...06 not on it, sales ...07, backend ...11 made a second lead here).
-- Everything runs in one transaction that is rolled back at the end, so nothing is left behind. Any failed check
-- stops the run with "FAILED: ...".
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/0023_team_feedback.sql
-- Never run this against the live project.

begin;

-- ---------------------------------------------------------------- setup (as the database owner)
create temp table ids (k text primary key, v uuid);
insert into ids values
  ('admin', '00000000-0000-4000-a000-000000000001'), ('lead', '00000000-0000-4000-a000-000000000002'),
  ('cs', '00000000-0000-4000-a000-000000000003'), ('cs2', '00000000-0000-4000-a000-000000000004'),
  ('backend', '00000000-0000-4000-a000-000000000005'), ('backend2', '00000000-0000-4000-a000-000000000006'),
  ('sales', '00000000-0000-4000-a000-000000000007'), ('lead2', '00000000-0000-4000-a000-000000000011');
-- a second team lead, who does not lead the client below
update profiles set role = 'lead' where id = (select v from ids where k = 'lead2');
insert into auth.sessions (id, user_id) select gen_random_uuid(), v from ids;
create temp table sess as select i.k, s.id as sid, i.v as uid from ids i join auth.sessions s on s.user_id = i.v;

-- the client: led by lead, CS owner cs, backend on its team, no sales person
create temp table acc as
  select a.id from accounts a
  where a.lead_id = (select v from ids where k = 'lead') and a.cs_id = (select v from ids where k = 'cs') and a.sales_id is null
    and exists (select 1 from account_backend b where b.account_id = a.id and b.user_id = (select v from ids where k = 'backend'))
    and not exists (select 1 from account_backend b where b.account_id = a.id and b.user_id in (select v from ids where k in ('backend2', 'lead2')))
  limit 1;
do $$ begin if (select count(*) from acc) <> 1 then raise exception 'FAILED: no suitable made-up client'; end if; end $$;
create temp table f (k text primary key, v text);
insert into f select 'acc', id::text from acc;
-- stored files (rows in storage.objects stand for uploads): two report files, and note files
insert into f values
  ('rep1', (select v from f where k = 'acc') || '/2026-10-' || gen_random_uuid() || '.pdf'),
  ('rep2', (select v from f where k = 'acc') || '/2026-10-' || gen_random_uuid() || '.pdf'),
  ('rep3', (select v from f where k = 'acc') || '/2026-09-' || gen_random_uuid() || '.pdf');
insert into storage.objects (bucket_id, name) select 'reports', v from f where k like 'rep%';
grant select on ids, sess, acc, f to authenticated, anon;

-- a team note and a private note by cs, each with one file
create temp table n (k text primary key, v uuid);
insert into n values ('team', gen_random_uuid()), ('priv', gen_random_uuid());
insert into notes (id, account_id, author, body, kind, is_private) values
  ((select v from n where k = 'team'), (select id from acc), (select v from ids where k = 'cs'), 'made-up team note', 'note', false),
  ((select v from n where k = 'priv'), (select id from acc), (select v from ids where k = 'cs'), 'made-up private note', 'note', true);
create temp table nf (k text primary key, v uuid, path text);
insert into nf values
  ('team', gen_random_uuid(), (select id from acc) || '/' || gen_random_uuid() || '.png'),
  ('priv', gen_random_uuid(), (select id from acc) || '/' || gen_random_uuid() || '.pdf');
insert into note_files (id, account_id, note_id, uploaded_by, path, name, size, mime, state)
  select nf.v, (select id from acc), n.v, (select v from ids where k = 'cs'), nf.path, 'made-up ' || nf.k, 100, 'image/png', 'ready'
  from nf join n using (k);
insert into storage.objects (bucket_id, name) select 'note-files', path from nf;
grant select on n, nf to authenticated, anon;

-- act as someone: claims for their session (aal2 unless told), then the signed-in role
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

-- ---------------------------------------------------------------- 1. who may upload reports
create function pg_temp.uploads(who text, may boolean, aal text default 'aal2') returns void language plpgsql as $$
declare ok boolean; s int;
begin
  perform pg_temp.act(who, aal);
  set local role authenticated;
  perform pg_temp.check(can_upload_report((select id from acc)) = may, who || ' can_upload_report');
  -- straight to the table
  begin
    insert into reports (account_id, month, file_path, file_name) values ((select id from acc), '2025-01-01', (select id from acc) || '/x.pdf', 'x.pdf');
    ok := true;
  exception when others then ok := false;
  end;
  perform pg_temp.check(ok = may, who || ' direct insert into reports');
  -- straight to the bucket
  begin
    insert into storage.objects (bucket_id, name) values ('reports', (select id from acc) || '/direct-' || who || '.pdf');
    ok := true;
  exception when others then ok := false;
  end;
  perform pg_temp.check(ok = may, who || ' direct upload to the reports bucket');
  -- through report_put
  begin
    perform report_put((select id from acc), '2026-09-01', (select v from f where k = 'rep3'), 'Sept.pdf', null);
    ok := true;
  exception when others then ok := false;
  end;
  perform pg_temp.check(ok = may, who || ' report_put');
  reset role;
  -- undo for the next person
  delete from reports where account_id = (select id from acc) and month in ('2025-01-01', '2026-09-01');
  delete from storage.objects where bucket_id = 'reports' and name like '%/direct-%';
end $$;
select pg_temp.uploads('admin', true);
select pg_temp.uploads('lead', true);
select pg_temp.uploads('backend', true);
select pg_temp.uploads('lead2', true);   -- any active team lead, not only the client's own
select pg_temp.uploads('backend2', false);
select pg_temp.uploads('cs', false);
select pg_temp.uploads('cs2', false);
select pg_temp.uploads('sales', false);
select pg_temp.uploads('lead', false, 'aal1'); -- two-step not finished
select set_config('request.jwt.claims', '', true);
update profiles set active = false where id = (select v from ids where k = 'lead');
select pg_temp.uploads('lead', false); -- deactivated
select set_config('request.jwt.claims', '', true);
update profiles set active = true where id = (select v from ids where k = 'lead');
-- signed out
set local role anon;
do $$ declare ok boolean; begin
  begin perform can_upload_report((select id from acc)); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'anon can_upload_report');
  begin perform report_put((select id from acc), '2026-09-01', 'x', 'x', null); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'anon report_put');
  begin perform count(*) from note_files; ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'anon reads note_files');
end $$;
reset role;

-- ---------------------------------------------------------------- 2. replace and delete; two people at once
select pg_temp.act('lead');
set local role authenticated;
do $$ declare old text; r jsonb; ok boolean; c int; begin
  -- first upload, then a replace naming the file seen
  r := report_put((select id from acc), '2026-10-01', (select v from f where k = 'rep1'), 'Oct.pdf', null);
  perform pg_temp.check(r->>'status' = 'saved' and r->>'old' is null, 'first upload: saved, nothing to remove');
  -- the real repeat of a first upload: same path, the same (original) expectation of no file
  r := report_put((select id from acc), '2026-10-01', (select v from f where k = 'rep1'), 'Oct.pdf', null);
  perform pg_temp.check(r->>'status' = 'repeat' and r->>'old' is null, 'repeated first upload: repeat, nothing to remove');
  r := report_put((select id from acc), '2026-10-15', (select v from f where k = 'rep2'), 'Oct v2.pdf', (select v from f where k = 'rep1'));
  old := r->>'old';
  perform pg_temp.check(r->>'status' = 'saved' and old = (select v from f where k = 'rep1'), 'replace returns the old file to remove');
  -- the real repeat of a replacement (or its reply lost after the save): same path, ORIGINAL expectation
  r := report_put((select id from acc), '2026-10-01', (select v from f where k = 'rep2'), 'Oct v2.pdf', (select v from f where k = 'rep1'));
  perform pg_temp.check(r->>'status' = 'repeat' and r->>'old' is null, 'repeated replace: repeat, the live file is not offered for removal');
  perform pg_temp.check((select file_path from reports where account_id = (select id from acc) and month = '2026-10-01') = (select v from f where k = 'rep2'), 'row points at the new file');
  -- the second of two people (who saw the old file) is refused, for replace and for delete
  begin perform report_put((select id from acc), '2026-10-01', (select v from f where k = 'rep3'), 'late.pdf', (select v from f where k = 'rep1')); ok := true; exception when others then ok := sqlerrm <> 'report_changed'; end;
  perform pg_temp.check(not ok, 'stale replace is refused with report_changed');
  begin perform report_remove((select id from acc), '2026-10-01', (select v from f where k = 'rep1')); ok := true; exception when others then ok := sqlerrm <> 'report_changed'; end;
  perform pg_temp.check(not ok, 'stale delete is refused with report_changed');
  -- an "upload" for a month someone filled meanwhile is refused too (it would replace without warning)
  begin perform report_put((select id from acc), '2026-10-01', (select v from f where k = 'rep3'), 'x.pdf', null); ok := true; exception when others then ok := sqlerrm <> 'report_changed'; end;
  perform pg_temp.check(not ok, 'upload over a month filled meanwhile is refused');
  -- a file that is not in storage is refused
  begin perform report_put((select id from acc), '2026-08-01', (select id from acc) || '/2026-08-missing.pdf', 'x.pdf', null); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'a missing file is refused');
  -- a path in another client's folder is refused
  begin perform report_put((select id from acc), '2026-08-01', '00000000-0000-4000-a000-000000000099/x.pdf', 'x.pdf', null); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'a path in another folder is refused');
  -- the row still points at the replacement after all the repeats and refusals
  perform pg_temp.check((select file_path from reports where account_id = (select id from acc) and month = '2026-10-01') = (select v from f where k = 'rep2'), 'repeats changed nothing');
  -- a file already recorded for one month cannot be recorded for another
  begin perform report_put((select id from acc), '2026-07-01', (select v from f where k = 'rep2'), 'x.pdf', null); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'a file in use for another month is refused');
  -- delete: the row goes, the file is returned for removal, and the month is not uploaded any more
  old := report_remove((select id from acc), '2026-10-01', (select v from f where k = 'rep2'));
  perform pg_temp.check(old = (select v from f where k = 'rep2'), 'delete returns the file');
  perform pg_temp.check(not exists (select 1 from reports where account_id = (select id from acc) and month = '2026-10-01'), 'month not uploaded after delete');
  select count(*) into c from change_log where account_id = (select id from acc) and area = 'Reports' and to_value = '2026-10' and text in ('Report uploaded', 'Report replaced', 'Report deleted');
  perform pg_temp.check(c = 3, 'timeline has uploaded, replaced and deleted, and no line for a repeat (' || c || ')');
  perform pg_temp.check((select bool_and(by = auth.uid()) from change_log where account_id = (select id from acc) and area = 'Reports' and to_value = '2026-10'), 'timeline says who');
  -- deleting again: refused, nothing half-done
  begin perform report_remove((select id from acc), '2026-10-01', (select v from f where k = 'rep2')); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'second delete is refused');
end $$;
-- removing report files stays with the server
do $$ declare c int; begin
  delete from storage.objects where bucket_id = 'reports' and name = (select v from f where k = 'rep3');
  get diagnostics c = row_count;
  perform pg_temp.check(c = 0, 'a lead cannot delete report files directly');
end $$;
reset role;
-- cs cannot replace or delete
select pg_temp.act('cs');
set local role authenticated;
do $$ declare ok boolean; begin
  begin perform report_remove((select id from acc), '2026-09-01', 'x'); ok := true; exception when others then ok := sqlerrm = 'report_changed'; end;
  perform pg_temp.check(not ok, 'cs report_remove refused as not allowed');
end $$;
reset role;

-- ---------------------------------------------------------------- 3. files: who sees them
create function pg_temp.sees(who text, team boolean, priv boolean, aal text default 'aal2') returns void language plpgsql as $$
declare c int;
begin
  perform pg_temp.act(who, aal);
  set local role authenticated;
  select count(*) into c from note_files where id = (select v from nf where k = 'team');
  perform pg_temp.check((c = 1) = team, who || ' sees the team file row: ' || c);
  select count(*) into c from storage.objects where bucket_id = 'note-files' and name = (select path from nf where k = 'team');
  perform pg_temp.check((c = 1) = team, who || ' sees the team stored file: ' || c);
  select count(*) into c from note_files where id = (select v from nf where k = 'priv');
  perform pg_temp.check((c = 1) = priv, who || ' sees the private file row: ' || c);
  select count(*) into c from storage.objects where bucket_id = 'note-files' and name = (select path from nf where k = 'priv');
  perform pg_temp.check((c = 1) = priv, who || ' sees the private stored file: ' || c);
  reset role;
end $$;
select pg_temp.sees('cs', true, true);          -- the author: both
select pg_temp.sees('admin', true, false);      -- admins: never a private note's file
select pg_temp.sees('lead', true, false);
select pg_temp.sees('backend', true, false);
select pg_temp.sees('lead2', true, false);      -- leads see every client, like the notes
select pg_temp.sees('cs2', false, false);       -- another CS: not their client
select pg_temp.sees('backend2', false, false);  -- backend not on the client
select pg_temp.sees('sales', false, false);
select pg_temp.sees('cs', false, false, 'aal1');
select set_config('request.jwt.claims', '', true);
update profiles set active = false where id = (select v from ids where k = 'cs');
select pg_temp.sees('cs', false, false);        -- deactivated
select set_config('request.jwt.claims', '', true);
update profiles set active = true where id = (select v from ids where k = 'cs');

-- nobody signed in writes the table or the bucket directly
select pg_temp.act('cs');
set local role authenticated;
do $$ declare ok boolean; c int; begin
  begin
    insert into note_files (account_id, uploaded_by, path, name, size, mime) values ((select id from acc), auth.uid(), (select id from acc) || '/' || gen_random_uuid() || '.png', 'x', 1, 'image/png');
    ok := true;
  exception when others then ok := false;
  end;
  perform pg_temp.check(not ok, 'direct insert into note_files');
  begin update note_files set name = 'renamed' where id = (select v from nf where k = 'team'); get diagnostics c = row_count; ok := c > 0; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'direct update of note_files');
  begin delete from note_files where id = (select v from nf where k = 'team'); get diagnostics c = row_count; ok := c > 0; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'direct delete of note_files');
  begin insert into storage.objects (bucket_id, name) values ('note-files', (select id from acc) || '/direct.png'); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'direct upload to note-files');
  begin delete from storage.objects where bucket_id = 'note-files' and name = (select path from nf where k = 'team'); get diagnostics c = row_count; ok := c > 0; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'direct delete from note-files');
  begin perform note_files_stale(10); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'signed-in user runs the tidy-up');
  -- attaching to a note that is already posted
  begin perform note_files_attach((select v from n where k = 'team'), array[(select v from nf where k = 'team')]); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'attach to an older note');
end $$;
reset role;

-- ---------------------------------------------------------------- 4. posting with files
-- uploads waiting to be posted (the server makes these): cs has 7 ready and 1 pending; backend has 1 ready
create temp table up (k text primary key, v uuid);
insert into up select 'r' || g, gen_random_uuid() from generate_series(1, 7) g;
insert into up values ('pending', gen_random_uuid()), ('theirs', gen_random_uuid());
insert into note_files (id, account_id, uploaded_by, path, name, size, mime, state)
  select v, (select id from acc), case when k = 'theirs' then (select v from ids where k = 'backend') else (select v from ids where k = 'cs') end,
    (select id from acc) || '/' || gen_random_uuid() || '.txt', 'made-up.txt', 10, 'text/plain', case when k = 'pending' then 'pending' else 'ready' end
  from up;
grant select on up to authenticated;

select pg_temp.act('cs');
set local role authenticated;
do $$ declare nid uuid; ok boolean; c int; begin
  -- a pending (unchecked) file, someone else's file, six files: the post is refused and nothing is saved
  begin perform note_post((select id from acc), 'with pending', 'note', null, null, false, array[(select v from up where k = 'pending')]); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'unchecked file');
  begin perform note_post((select id from acc), 'with theirs', 'note', null, null, false, array[(select v from up where k = 'theirs')]); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'someone else''s upload');
  begin perform note_post((select id from acc), 'six files', 'note', null, null, false, (select array_agg(v) from up where k in ('r1', 'r2', 'r3', 'r4', 'r5', 'r6'))); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'a sixth file');
  perform pg_temp.check(not exists (select 1 from notes where body in ('with pending', 'with theirs', 'six files')), 'refused posts saved no note');
  -- a request with two files
  nid := note_post((select id from acc), 'made-up request with files', 'request', (select v from ids where k = 'backend'), current_date + 3, false, array[(select v from up where k = 'r1'), (select v from up where k = 'r2')]);
  perform pg_temp.check(nid is not null, 'request posted');
  select count(*) into c from note_files where note_id = nid;
  perform pg_temp.check(c = 2, 'two files attached');
  -- a true double click (the same text and the same files, already on the first copy): quietly nothing
  perform pg_temp.check(note_post((select id from acc), 'made-up request with files', 'request', (select v from ids where k = 'backend'), current_date + 3, false, array[(select v from up where k = 'r1'), (select v from up where k = 'r2')]) is null, 'double click returns null without an error');
  -- the same text again within seconds with OTHER files: refused, so the files are not silently dropped
  begin perform note_post((select id from acc), 'made-up request with files', 'request', (select v from ids where k = 'backend'), current_date + 3, false, array[(select v from up where k = 'r3')]); ok := true; exception when others then ok := sqlerrm <> 'same_message'; end;
  perform pg_temp.check(not ok, 'same text with other files is refused with same_message');
  -- also when one of the files is already on the first copy and another is not
  begin perform note_post((select id from acc), 'made-up request with files', 'request', (select v from ids where k = 'backend'), current_date + 3, false, array[(select v from up where k = 'r1'), (select v from up where k = 'r3')]); ok := true; exception when others then ok := sqlerrm <> 'same_message'; end;
  perform pg_temp.check(not ok, 'same text with one new file is refused with same_message');
  perform pg_temp.check((select note_id from note_files where id = (select v from up where k = 'r3')) is null, 'the new file is still waiting, not attached');
  -- the same text with no files: quietly nothing, as before
  perform pg_temp.check(note_post((select id from acc), 'made-up request with files', 'request', (select v from ids where k = 'backend'), current_date + 3, false, array[]::uuid[]) is null, 'same text without files returns null');
  select count(*) into c from notes where body = 'made-up request with files';
  perform pg_temp.check(c = 1, 'one request');
  -- the same file cannot be posted twice
  begin perform note_post((select id from acc), 'reuse a posted file', 'note', null, null, false, array[(select v from up where k = 'r1')]); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(not ok, 'posted file reused');
  -- a private note with a file
  nid := note_post((select id from acc), 'made-up private with file', 'note', null, null, true, array[(select v from up where k = 'r4')]);
  perform pg_temp.check((select count(*) from note_files where note_id = nid) = 1, 'private note file attached');
end $$;
reset role;
-- the request's files are seen by the backend person; the new private note's file is not
select pg_temp.act('backend');
set local role authenticated;
do $$ begin
  perform pg_temp.check((select count(*) from note_files f join notes x on x.id = f.note_id where x.body = 'made-up request with files') = 2, 'backend sees the request files');
  perform pg_temp.check(not exists (select 1 from note_files where id = (select v from up where k = 'r4')), 'backend does not see the private file');
end $$;
reset role;

-- ---------------------------------------------------------------- 5. removing a posted file
create function pg_temp.removes(who text, file text, may boolean) returns void language plpgsql as $$
declare ok boolean;
begin
  perform pg_temp.act(who);
  set local role authenticated;
  begin perform note_file_remove((select v from nf where k = file)); ok := true; exception when others then ok := false; end;
  perform pg_temp.check(ok = may, who || ' removes the ' || file || ' file');
  reset role;
end $$;
select pg_temp.removes('backend', 'team', false); -- not the author, not an admin
select pg_temp.removes('lead', 'team', false);
select pg_temp.removes('cs2', 'team', false);
select pg_temp.removes('sales', 'team', false);
select pg_temp.removes('admin', 'priv', false);   -- admins never reach a private note's file
select pg_temp.removes('lead', 'priv', false);
select pg_temp.removes('admin', 'team', true);    -- an admin, on a team note
do $$ begin
  perform pg_temp.check(not exists (select 1 from note_files where id = (select v from nf where k = 'team')), 'team file row gone');
  perform pg_temp.check(exists (select 1 from change_log where account_id = (select id from acc) and area = 'Notes' and text = 'File removed from a note' and from_value = '' and to_value = ''), 'timeline says a file was removed, no name');
end $$;
select pg_temp.removes('cs', 'priv', true);       -- the author, on the private note: no timeline trace
do $$ begin
  perform pg_temp.check((select count(*) from change_log where account_id = (select id from acc) and area = 'Notes') = 1, 'private removal leaves no trace');
end $$;
-- the author removes one of their own request files
select pg_temp.act('cs');
set local role authenticated;
do $$ begin
  perform note_file_remove((select v from up where k = 'r1'));
  perform pg_temp.check(exists (select 1 from change_log where area = 'Notes' and text = 'File removed from a request'), 'request file removal logged');
end $$;
reset role;

-- ---------------------------------------------------------------- 6. the tidy-up
-- an upload left for 13 hours goes; a fresh one and posted files stay; report files are never returned
update note_files set created_at = now() - interval '13 hours' where id = (select v from up where k = 'r5');
insert into storage.objects (bucket_id, name, created_at) values ('note-files', (select id from acc) || '/orphan.png', now() - interval '2 hours');
insert into storage.objects (bucket_id, name, created_at) values ('reports', (select id from acc) || '/2020-01-old.pdf', now() - interval '2 days');
set local role service_role;
create temp table stale as select * from note_files_stale(100) as p;
reset role;
do $$ begin
  perform pg_temp.check(exists (select 1 from stale where p like '%/orphan.png'), 'orphan stored file returned');
  perform pg_temp.check(not exists (select 1 from note_files where id = (select v from up where k = 'r5')), 'old pending row removed');
  perform pg_temp.check(exists (select 1 from note_files where id = (select v from up where k = 'r6')), 'fresh pending row kept');
  perform pg_temp.check(exists (select 1 from note_files where id = (select v from up where k = 'r2')), 'posted file kept');
  perform pg_temp.check(not exists (select 1 from stale where p like '%2020-01-old.pdf'), 'report files never returned');
  perform pg_temp.check(not exists (select 1 from stale s join note_files x on x.path = s.p), 'nothing returned that a row still uses');
end $$;

select 'ALL CHECKS PASSED' as result;
rollback;
