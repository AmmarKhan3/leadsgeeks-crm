-- 0023: from the team's first day of testing. Additive: the code that is live before this change keeps working
-- with it (it uploads, views and writes notes exactly as before).
--
-- 1) Who may upload, replace and delete a client's monthly report: admins, every active team lead (leads already
--    see and edit every client), and the backend people on the client's team (can_upload_report). Before, only
--    admins and the backend team. The
--    report rules on the table and on the "reports" storage bucket use it. CS and Sales stay view-only.
-- 2) Replacing and deleting a report (report_put, report_remove). A replacement is uploaded to a NEW path, checked,
--    and only then does the row switch to it; the old file is removed after that by the app. Each call states the
--    file it expects to find, so two people acting on the same month at once cannot overwrite or delete each
--    other's file by surprise: the second is told the report changed. The same call sent again (a retry, or a
--    reply lost on the way back) is recognised first and changes nothing. A row never points at a missing file.
-- 3) Files on notes and requests (note_files, the private "note-files" bucket): a file is exactly as visible as
--    its note. Private notes' files only to their author, not even admins. Nobody writes to the table or the
--    bucket directly: uploads go through one-time tickets the app hands out after its own checks, files are
--    attached in the same transaction that posts the note (note_post), and removed through note_file_remove.
-- Nothing existing is changed or deleted.

-- ---------------------------------------------------------------- 1. who may upload a report

-- my_role() is empty for a deactivated person or one without two-step, so they can do none of it
create or replace function can_upload_report(acc uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select is_admin()), false)
    or coalesce((select my_role()) = 'lead' and exists (select 1 from accounts a where a.id = acc), false)
    or coalesce((select my_role()) = 'backend' and exists (select 1 from account_backend b where b.account_id = acc and b.user_id = (select auth.uid())), false)
$$;
revoke all on function can_upload_report(uuid) from public, anon;
grant execute on function can_upload_report(uuid) to authenticated;

-- the same people as before, plus team leads
drop policy if exists reports_insert on reports;
create policy reports_insert on reports for insert to authenticated
  with check ((select can_upload_report(account_id)) and file_path like account_id::text || '/%');
drop policy if exists reports_update on reports;
create policy reports_update on reports for update to authenticated
  using ((select can_upload_report(account_id)))
  with check ((select can_upload_report(account_id)) and file_path like account_id::text || '/%');
drop policy if exists reports_delete on reports;
create policy reports_delete on reports for delete to authenticated
  using ((select can_upload_report(account_id)));

drop policy if exists reports_bucket_write on storage.objects;
create policy reports_bucket_write on storage.objects for insert to authenticated
  with check (bucket_id = 'reports' and public.can_upload_report((storage.foldername(name))[1]::uuid));
drop policy if exists reports_bucket_update on storage.objects;
create policy reports_bucket_update on storage.objects for update to authenticated
  using (bucket_id = 'reports' and public.can_upload_report((storage.foldername(name))[1]::uuid))
  with check (bucket_id = 'reports' and public.can_upload_report((storage.foldername(name))[1]::uuid));
-- removing report files stays with the app (it removes a file only after no row points at it)

-- ---------------------------------------------------------------- 2. replace and delete

-- Records an uploaded report for a month. p_expect is the file the person saw for that month (null: none).
-- If the month already points at p_path, this is the same call again: nothing changes (no second Timeline line)
-- and the answer says 'repeat'. Otherwise, if the month's file is not p_expect any more, nothing changes and
-- 'report_changed' is raised. Answer: {"status": "saved" | "repeat", "old": the file the month pointed at
-- before, to be removed by the app, or null}.
create or replace function report_put(p_account uuid, p_month date, p_path text, p_name text, p_expect text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  r reports;
  m date := date_trunc('month', p_month)::date;
  ym text := to_char(date_trunc('month', p_month), 'YYYY-MM');
begin
  if not session_live() or not can_upload_report(p_account) then raise exception 'Not allowed' using errcode = '42501'; end if;
  p_name := left(regexp_replace(coalesce(p_name, ''), '[\x00-\x1f\x7f]', '', 'g'), 200);
  if p_name = '' then p_name := ym || '.pdf'; end if;
  if p_path is null or p_path not like p_account::text || '/%' or p_path like '%..%' then raise exception 'Bad path' using errcode = '22023'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'reports' and o.name = p_path) then
    raise exception 'The file is not there' using errcode = 'P0002';
  end if;
  -- one change per client and month at a time
  perform pg_advisory_xact_lock(hashtextextended('report:' || p_account::text || ':' || ym, 0));
  select * into r from reports where account_id = p_account and month = m for update;
  if found then
    -- the same call again (a retry, or the first reply was lost): already done, change nothing
    if r.file_path = p_path then return jsonb_build_object('status', 'repeat', 'old', null); end if;
    if r.file_path is distinct from p_expect then raise exception 'report_changed' using errcode = 'P0001'; end if;
    update reports set file_path = p_path, file_name = p_name, uploaded_by = auth.uid(), uploaded_at = now() where id = r.id;
    insert into change_log (account_id, by, area, text, from_value, to_value) values (p_account, auth.uid(), 'Reports', 'Report replaced', '', ym);
    -- the old file goes only when no other row uses it
    if exists (select 1 from reports x where x.file_path = r.file_path) then return jsonb_build_object('status', 'saved', 'old', null); end if;
    return jsonb_build_object('status', 'saved', 'old', r.file_path);
  end if;
  if p_expect is not null then raise exception 'report_changed' using errcode = 'P0001'; end if;
  -- a file already recorded for another month is never taken over
  if exists (select 1 from reports x where x.file_path = p_path) then raise exception 'Bad path' using errcode = '22023'; end if;
  insert into reports (account_id, month, file_path, file_name, uploaded_by, uploaded_at) values (p_account, m, p_path, p_name, auth.uid(), now());
  insert into change_log (account_id, by, area, text, from_value, to_value) values (p_account, auth.uid(), 'Reports', 'Report uploaded', '', ym);
  return jsonb_build_object('status', 'saved', 'old', null);
end $$;

-- Deletes a month's report if it is still the file the person saw. Returns the file to remove (null when another
-- row still uses it). The row goes first, so a row never points at a missing file.
create or replace function report_remove(p_account uuid, p_month date, p_expect text)
returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  r reports;
  m date := date_trunc('month', p_month)::date;
  ym text := to_char(date_trunc('month', p_month), 'YYYY-MM');
begin
  if not session_live() or not can_upload_report(p_account) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('report:' || p_account::text || ':' || ym, 0));
  select * into r from reports where account_id = p_account and month = m for update;
  if not found or r.file_path is distinct from p_expect then raise exception 'report_changed' using errcode = 'P0001'; end if;
  delete from reports where id = r.id;
  insert into change_log (account_id, by, area, text, from_value, to_value) values (p_account, auth.uid(), 'Reports', 'Report deleted', '', ym);
  if exists (select 1 from reports x where x.file_path = r.file_path) then return null; end if;
  return r.file_path;
end $$;

revoke all on function report_put(uuid, date, text, text, text), report_remove(uuid, date, text) from public, anon;
grant execute on function report_put(uuid, date, text, text, text), report_remove(uuid, date, text) to authenticated;

-- ---------------------------------------------------------------- 3. files on notes and requests

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('note-files', 'note-files', false, 10485760, array[
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/heic', 'application/pdf',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'text/csv', 'text/plain'
])
on conflict (id) do nothing;

-- One row per file. Pending until the app has checked its content, then ready; attached when the note is posted.
-- The path is <client id>/<random id>.<extension>: nothing in it comes from the file's name.
create table note_files (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  note_id uuid references notes(id) on delete cascade,
  uploaded_by uuid not null references profiles(id),
  path text not null unique check (path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{2,5}$'),
  name text not null check (length(name) between 1 and 200),
  size int not null check (size between 1 and 10485760),
  mime text not null check (length(mime) between 3 and 120),
  state text not null default 'pending' check (state in ('pending', 'ready')),
  created_at timestamptz not null default now(),
  check (note_id is null or state = 'ready'),
  check (path like account_id::text || '/%')
);
create index note_files_note on note_files(note_id) where note_id is not null;
create index note_files_pending on note_files(created_at) where note_id is null;
create index note_files_account on note_files(account_id);
create index note_files_uploaded_by on note_files(uploaded_by);

alter table note_files enable row level security;
-- exactly the note's own read rule (notes_read): can open the client, and a private note only for its author
create policy note_files_read on note_files for select to authenticated using (
  note_id is not null and exists (
    select 1 from notes n
    where n.id = note_files.note_id
      and n.account_id in (select visible_account_ids())
      and ((not n.is_private) or n.author = (select auth.uid()))
  )
);
revoke all on note_files from anon, authenticated, public;
grant select on note_files to authenticated;

-- reading a file (and making a link to it) needs a readable row above; no writes from signed-in users at all
create policy note_files_bucket_read on storage.objects for select to authenticated
  using (bucket_id = 'note-files' and exists (select 1 from public.note_files f where f.path = storage.objects.name));

-- Attaches checked uploads to a note its author is posting right now (the same transaction): never to an older
-- note, never someone else's upload, at most 5 per note, all of the same client.
create or replace function note_files_attach(p_note uuid, p_files uuid[]) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  n notes;
  want int := coalesce(cardinality(p_files), 0);
  got int;
begin
  if want = 0 then return; end if;
  if want > 5 or (select count(distinct x) from unnest(p_files) x) <> want then raise exception 'Up to 5 files per message' using errcode = '22023'; end if;
  select * into n from notes where id = p_note;
  if not found or n.author is distinct from auth.uid() or n.created_at <> now() then raise exception 'Not allowed' using errcode = '42501'; end if;
  update note_files set note_id = p_note
  where id = any(p_files) and uploaded_by = auth.uid() and note_id is null and state = 'ready' and account_id = n.account_id;
  get diagnostics got = row_count;
  if got <> want then raise exception 'files_missing' using errcode = 'P0002'; end if;
  if (select count(*) from note_files where note_id = p_note) > 5 then raise exception 'Up to 5 files per message' using errcode = '22023'; end if;
end $$;
revoke all on function note_files_attach(uuid, uuid[]) from public, anon;
grant execute on function note_files_attach(uuid, uuid[]) to authenticated;

-- Whether any of these is the signed-in person's own upload, not yet on a note (definer: such rows are not
-- readable to anyone signed in). Used by note_post below.
create or replace function note_files_unposted(p_files uuid[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from note_files where id = any(p_files) and uploaded_by = auth.uid() and note_id is null)
$$;
revoke all on function note_files_unposted(uuid[]) from public, anon;
grant execute on function note_files_unposted(uuid[]) to authenticated;

-- Posts a note or request with its files in one go, as the signed-in person: the notes rules and the double-click
-- guard (notes_dedupe) apply as for any note. Returns the new note's id, or null when it was a double submit
-- whose files are already on the first copy (nothing is attached twice). If the guard skipped the note but some of
-- its files are not on any note (the same text again with other files), 'same_message' is raised so the person
-- keeps their text and files. If attaching fails, the note is not saved either.
create or replace function note_post(
  p_account uuid, p_body text, p_kind note_kind, p_assignee uuid, p_due date, p_private boolean, p_files uuid[] default '{}'
) returns uuid
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare nid uuid;
begin
  insert into notes (account_id, author, body, kind, is_private, assignee, due_on, status)
  values (
    p_account, auth.uid(), p_body, p_kind, coalesce(p_private, false),
    case when p_kind = 'request' then p_assignee end, case when p_kind = 'request' then p_due end,
    case when p_kind = 'request' then 'open'::request_status end
  )
  returning id into nid;
  if nid is not null then
    perform note_files_attach(nid, p_files);
  elsif coalesce(cardinality(p_files), 0) > 0 and note_files_unposted(p_files) then
    raise exception 'same_message' using errcode = 'P0001';
  end if;
  return nid;
end $$;
revoke all on function note_post(uuid, text, note_kind, uuid, date, boolean, uuid[]) from public, anon;
grant execute on function note_post(uuid, text, note_kind, uuid, date, boolean, uuid[]) to authenticated;

-- Removing one file from a note: the note's author, or an admin for a team note (never a private note's file).
-- The Timeline says a file was removed, never its name; private notes leave no trace there. Returns the path for
-- the app to remove from storage (the row is gone first, so no row points at a missing file).
create or replace function note_file_remove(p_file uuid) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  f note_files;
  n notes;
begin
  if not session_live() then raise exception 'Not signed in' using errcode = '42501'; end if;
  select * into f from note_files where id = p_file and note_id is not null for update;
  if not found then raise exception 'No such file' using errcode = 'P0002'; end if;
  select * into n from notes where id = f.note_id;
  if not (n.account_id in (select visible_account_ids())) then raise exception 'No such file' using errcode = 'P0002'; end if;
  if n.is_private then
    if n.author is distinct from auth.uid() then raise exception 'No such file' using errcode = 'P0002'; end if;
  elsif n.author is distinct from auth.uid() and not is_admin() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  delete from note_files where id = f.id;
  if not n.is_private then
    insert into change_log (account_id, by, area, text, from_value, to_value)
    values (n.account_id, auth.uid(), 'Notes', 'File removed from a ' || n.kind::text, '', '');
  end if;
  return f.path;
end $$;
revoke all on function note_file_remove(uuid) from public, anon;
grant execute on function note_file_remove(uuid) to authenticated;

-- For the app's tidy-up only (service role): uploads never posted within 12 hours (their rows are removed here and
-- their paths returned; a message box left open that long asks for the file again), and stored files that no row
-- points at any more and are over an hour old (their note or client was deleted, or the upload was abandoned).
-- Only the "note-files" bucket: report files are never touched.
create or replace function note_files_stale(p_limit int default 200) returns setof text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  return query
  with gone as (
    delete from note_files
    where id in (select id from note_files where note_id is null and created_at < now() - interval '12 hours' order by created_at limit p_limit)
    returning path
  )
  select path from gone
  union
  select o.name from storage.objects o
  where o.bucket_id = 'note-files' and o.created_at < now() - interval '1 hour'
    and not exists (select 1 from note_files f where f.path = o.name)
  limit p_limit;
end $$;
revoke all on function note_files_stale(int) from public, anon, authenticated;
grant execute on function note_files_stale(int) to service_role;
