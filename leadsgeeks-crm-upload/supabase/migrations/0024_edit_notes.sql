-- 0024: editing the text of a posted note, request or private note, with its history. Additive: the code that is
-- live before this change keeps working with it (it posts, marks done, reopens and pins exactly as before; it never
-- changes a note's text or its private flag).
--
-- 1) notes.edited_at: when the text last changed (null: never). Shown as "Edited" to everyone who can read the note.
-- 2) note_versions: every earlier text, with who wrote it and when, and who replaced it and when. Only the note's
--    author, and admins for a team note, can read them (people also edit to take out something posted by mistake);
--    a private note's versions are for its author only, never admins. Nobody can change or remove a version, not
--    even the server: they go only when the note itself is deleted.
-- 3) note_edit(): the only way to change a note's text. One transaction: it checks the author, the live session and
--    two-step, that they can still open the client and are not Sales, and that a request is still open; it saves
--    the old version, the new text and the edited time, and writes the Timeline line ("Note edited" / "Request
--    edited", never the text; nothing for private notes). It takes the text the person started from, so an edit
--    made meanwhile in another tab is never overwritten by surprise, and the same save sent twice changes nothing
--    the second time. Texts are compared with CRLF and LF line endings treated alike.
-- 4) notes_guard: before, a note's author, and any admin, could change its text directly without a trace, and its
--    private flag. Now the text and edited time change only through note_edit, and the private flag never changes
--    after posting, for everyone (the server's own key too; nothing in the app changed them directly). Mark done,
--    reopen, pin and reply work as before for everyone who could do them.
-- Nothing existing is changed or deleted.

-- ---------------------------------------------------------------- 1. the edited time

alter table notes add column if not exists edited_at timestamptz;

-- ---------------------------------------------------------------- 2. earlier versions

create table note_versions (
  id bigint generated always as identity primary key,
  note_id uuid not null references notes(id) on delete cascade,
  -- the text as it was before an edit
  body text not null,
  -- who wrote that text and when (the note's author; the posting time or the previous edit's time)
  written_by uuid not null references profiles(id),
  written_at timestamptz not null,
  -- who replaced it and when
  replaced_by uuid not null references profiles(id),
  replaced_at timestamptz not null default now()
);
create index note_versions_note on note_versions(note_id, replaced_at);
create index note_versions_written_by on note_versions(written_by);
create index note_versions_replaced_by on note_versions(replaced_by);

alter table note_versions enable row level security;
-- the note's author (if they can still read the note), and admins for a team note; never anyone for someone
-- else's private note
create policy note_versions_read on note_versions for select to authenticated using (
  exists (
    select 1 from notes n
    where n.id = note_versions.note_id
      and n.account_id in (select visible_account_ids())
      and (n.author = (select auth.uid()) or ((not n.is_private) and (select is_admin())))
  )
);
revoke all on note_versions from anon, authenticated, public;
grant select on note_versions to authenticated;

-- A version is never changed. It is removed only together with its note (the note's delete cascades here).
create or replace function note_versions_keep() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'Earlier versions of a note cannot be changed' using errcode = '42501';
  end if;
  -- DELETE: only when the note itself is gone (a cascade from deleting the note or its client)
  if exists (select 1 from notes where id = old.note_id) then
    raise exception 'Earlier versions of a note cannot be removed' using errcode = '42501';
  end if;
  return old;
end $$;
revoke all on function note_versions_keep() from public, anon, authenticated;
create trigger note_versions_keep before update or delete on note_versions for each row execute function note_versions_keep();
create or replace function note_versions_no_truncate() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  raise exception 'Earlier versions of a note cannot be removed' using errcode = '42501';
end $$;
revoke all on function note_versions_no_truncate() from public, anon, authenticated;
create trigger note_versions_no_truncate before truncate on note_versions for each statement execute function note_versions_no_truncate();

-- ---------------------------------------------------------------- 3. editing

-- Changes a note's text. p_from is the text the person started from. Answer:
--   {"status": "saved" | "same" | "repeat", "kind", "is_private", "assignee", "status_now"}
--   saved:  the text changed (a version was kept, the edited time set, the Timeline told for a team note)
--   same:   the new text is the text already there and the person started from it: nothing happened
--   repeat: the new text is already there but they started from an earlier one (the same save sent again, or its
--           reply lost on the way back): nothing happened this time
-- Refused with: 'Not allowed' (42501), 'note_changed' (the text changed since they started), 'request_done' (a
-- finished request must be reopened first), 'empty' (no text).
create or replace function note_edit(p_note uuid, p_from text, p_body text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  n notes;
  me uuid := auth.uid();
  my user_role := my_role(); -- empty without two-step, or for a deactivated person
begin
  if me is null or not session_live() or my is null or my = 'sales' then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_body is null or btrim(p_body) = '' then raise exception 'empty' using errcode = '22023'; end if;
  if length(p_body) > 20000 then raise exception 'too_long' using errcode = '22023'; end if;
  select * into n from notes where id = p_note for update;
  -- the same answer whether the note is missing, someone else's, or on a client they can no longer open
  if not found or n.author is distinct from me or not (n.account_id in (select visible_account_ids())) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  -- texts are compared with line endings made the same: a form sends CRLF, a script or import may have stored LF
  if replace(n.body, E'\r\n', E'\n') = replace(p_body, E'\r\n', E'\n') then
    return jsonb_build_object('status', case when replace(coalesce(p_from, ''), E'\r\n', E'\n') = replace(p_body, E'\r\n', E'\n') then 'same' else 'repeat' end,
      'kind', n.kind, 'is_private', n.is_private, 'assignee', n.assignee, 'status_now', n.status);
  end if;
  if n.kind = 'request' and n.status = 'done' then raise exception 'request_done' using errcode = 'P0001'; end if;
  if p_from is null or replace(p_from, E'\r\n', E'\n') <> replace(n.body, E'\r\n', E'\n') then
    raise exception 'note_changed' using errcode = 'P0001';
  end if;
  insert into note_versions (note_id, body, written_by, written_at, replaced_by)
  values (n.id, n.body, n.author, coalesce(n.edited_at, n.created_at), me);
  -- the guard lets the text and edited time change only while this is set, for this note, in this transaction
  perform set_config('app.note_edit', n.id::text, true);
  update notes set body = p_body, edited_at = now() where id = n.id;
  perform set_config('app.note_edit', '', true);
  if not n.is_private then
    insert into change_log (account_id, by, area, text, from_value, to_value)
    values (n.account_id, me, 'Notes', case when n.kind = 'request' then 'Request edited' else 'Note edited' end, '', '');
  end if;
  return jsonb_build_object('status', 'saved', 'kind', n.kind, 'is_private', n.is_private, 'assignee', n.assignee, 'status_now', n.status);
end $$;
revoke all on function note_edit(uuid, text, text) from public, anon;
grant execute on function note_edit(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------- 4. the guard

create or replace function notes_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- For everyone, the server's own key included (nothing in the app changes these directly): a note stays team or
  -- private as it was posted, and its text and edited time change only through note_edit, which keeps the earlier
  -- version.
  if new.is_private is distinct from old.is_private then
    raise exception 'A note cannot be made private or shared after posting' using errcode = '42501';
  end if;
  if (new.body is distinct from old.body or new.edited_at is distinct from old.edited_at)
     and coalesce(current_setting('app.note_edit', true), '') <> old.id::text then
    raise exception 'A note''s text can only be changed with Edit' using errcode = '42501';
  end if;
  -- the rest as before (0005): the server's key may change anything else
  if coalesce(auth.jwt() ->> 'role', '') <> 'authenticated' then
    return new;
  end if;
  if new.author is distinct from old.author
     or new.account_id is distinct from old.account_id
     or new.created_at is distinct from old.created_at
     or new.id is distinct from old.id then
    raise exception 'A note''s author, account and date cannot change' using errcode = '42501';
  end if;
  if old.author = auth.uid() or is_admin() then
    return new;
  end if;
  -- everyone else on the account may only tick a request done, pin, or reply
  if (to_jsonb(new) - array['status', 'done_at', 'pinned', 'reply'])
     is distinct from (to_jsonb(old) - array['status', 'done_at', 'pinned', 'reply']) then
    raise exception 'Only the author can edit this note' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function notes_guard() from public, anon, authenticated;
