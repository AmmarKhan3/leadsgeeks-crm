-- 0027: a monthly report covers a range of days the backend team picks ("Nov 15 to Dec 15, 2026"), not a calendar
-- month. Adds only: the code live before this keeps working with it (report_put and report_remove are unchanged).
--
-- * reports.period_start / period_end: the days the report covers. Both empty (a report saved by month, as every
--   report before this one; they keep showing their month) or both set, with start on or before end. Existing rows
--   are not filled in.
-- * reports.month stays the internal slot and keeps its one-report-per-slot rule: the slot of the report due in
--   month M is M-1, as before, so "uploaded", "late" and the reminders are unchanged. The app works out the slot
--   from the To date and the client's report day; these functions check it is the first report day on or after To,
--   the one just before, or one more either side (the person may move it by one), never anything else.
-- * report_put_range(): report_put() with the dates. Same people (can_upload_report), live session and two-step,
--   one change per client and slot at a time (the same lock as report_put, so old and new code never overlap), the
--   file the person saw (report_changed), the same call again recognised first ('repeat'), the file must be there,
--   and a file recorded for another slot is never taken over.
-- * report_set_dates(): correct a report's dates without uploading it again. It names the file and the dates the
--   person saw, so a report changed meanwhile is refused (report_changed); it never moves onto a slot that already
--   has a report (slot_taken); the same call again changes nothing. "Report dates changed" in the change log.
-- * report_delete(): report_remove() with the Timeline naming the report by its dates (or its month).
-- Nothing existing is changed or deleted.

alter table reports add column if not exists period_start date;
alter table reports add column if not exists period_end date;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'reports_period_ck') then
    alter table reports add constraint reports_period_ck
      check ((period_start is null) = (period_end is null) and (period_start is null or period_start <= period_end));
  end if;
end $$;

-- Is this range, saved into this slot, acceptable for this client? Raises when not. Internal: not callable by users.
create or replace function report_range_check(p_account uuid, p_slot date, p_start date, p_end date)
returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  d int;
  next_due date;
  next_slot date;
  s date := date_trunc('month', p_slot)::date;
begin
  if p_start is null or p_end is null then raise exception 'Enter both dates' using errcode = '22023'; end if;
  if p_start > p_end then raise exception 'bad_range' using errcode = '22023'; end if;
  -- not after today, US Central
  if p_end > (now() at time zone 'America/Chicago')::date then raise exception 'bad_range' using errcode = '22023'; end if;
  if p_end - p_start > 92 then raise exception 'bad_range' using errcode = '22023'; end if;
  select case when a.report_due_day between 1 and 28 then a.report_due_day else 5 end into d from accounts a where a.id = p_account;
  if d is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  -- the first report day on or after To, and its slot (the month before)
  next_due := case when extract(day from p_end) <= d then date_trunc('month', p_end)::date else (date_trunc('month', p_end) + interval '1 month')::date end;
  next_slot := (next_due - interval '1 month')::date;
  -- the app picks next_slot or the one before it, and the person may move that by one either way
  if s < (next_slot - interval '2 months')::date or s > (next_slot + interval '1 month')::date then
    raise exception 'bad_slot' using errcode = '22023';
  end if;
end $$;
revoke all on function report_range_check(uuid, date, date, date) from public, anon, authenticated;

-- Records an uploaded report for a range of days, in a slot. Answer as report_put: {"status": "saved" | "repeat",
-- "old": the file the slot pointed at before, to be removed by the app, or null}.
create or replace function report_put_range(p_account uuid, p_month date, p_start date, p_end date, p_path text, p_name text, p_expect text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  r reports;
  m date := date_trunc('month', p_month)::date;
  ym text := to_char(date_trunc('month', p_month), 'YYYY-MM');
  span text := to_char(p_start, 'YYYY-MM-DD') || '/' || to_char(p_end, 'YYYY-MM-DD');
begin
  if not session_live() or not can_upload_report(p_account) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform report_range_check(p_account, m, p_start, p_end);
  p_name := left(regexp_replace(coalesce(p_name, ''), '[\x00-\x1f\x7f]', '', 'g'), 200);
  if p_name = '' then p_name := ym || '.pdf'; end if;
  if p_path is null or p_path not like p_account::text || '/%' or p_path like '%..%' then raise exception 'Bad path' using errcode = '22023'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'reports' and o.name = p_path) then
    raise exception 'The file is not there' using errcode = 'P0002';
  end if;
  -- one change per client and slot at a time (the same lock as report_put and report_remove)
  perform pg_advisory_xact_lock(hashtextextended('report:' || p_account::text || ':' || ym, 0));
  select * into r from reports where account_id = p_account and month = m for update;
  if found then
    -- the same call again (a retry, or the first reply was lost): already done, change nothing
    if r.file_path = p_path then return jsonb_build_object('status', 'repeat', 'old', null); end if;
    if r.file_path is distinct from p_expect then raise exception 'report_changed' using errcode = 'P0001'; end if;
    if exists (select 1 from reports x where x.file_path = p_path) then raise exception 'Bad path' using errcode = '22023'; end if;
    update reports set file_path = p_path, file_name = p_name, period_start = p_start, period_end = p_end, uploaded_by = auth.uid(), uploaded_at = now() where id = r.id;
    insert into change_log (account_id, by, area, text, from_value, to_value) values (p_account, auth.uid(), 'Reports', 'Report replaced', '', span);
    if exists (select 1 from reports x where x.file_path = r.file_path) then return jsonb_build_object('status', 'saved', 'old', null); end if;
    return jsonb_build_object('status', 'saved', 'old', r.file_path);
  end if;
  if p_expect is not null then raise exception 'report_changed' using errcode = 'P0001'; end if;
  if exists (select 1 from reports x where x.file_path = p_path) then raise exception 'Bad path' using errcode = '22023'; end if;
  insert into reports (account_id, month, period_start, period_end, file_path, file_name, uploaded_by, uploaded_at) values (p_account, m, p_start, p_end, p_path, p_name, auth.uid(), now());
  insert into change_log (account_id, by, area, text, from_value, to_value) values (p_account, auth.uid(), 'Reports', 'Report uploaded', '', span);
  return jsonb_build_object('status', 'saved', 'old', null);
end $$;

-- Corrects a report's dates (and, with them, its slot) without a new upload. p_month, p_expect, p_expect_start and
-- p_expect_end are the report as the person saw it. Answer: {"status": "saved" | "repeat"}.
create or replace function report_set_dates(p_account uuid, p_month date, p_expect text, p_expect_start date, p_expect_end date, p_start date, p_end date, p_new_month date)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  r reports;
  t reports;
  m date := date_trunc('month', p_month)::date;
  nm date := date_trunc('month', p_new_month)::date;
  was text;
begin
  if not session_live() or not can_upload_report(p_account) then raise exception 'Not allowed' using errcode = '42501'; end if;
  perform report_range_check(p_account, nm, p_start, p_end);
  if p_expect is null then raise exception 'report_changed' using errcode = 'P0001'; end if;
  -- both slots, always in the same order, so two corrections at once cannot block each other
  perform pg_advisory_xact_lock(hashtextextended('report:' || p_account::text || ':' || to_char(least(m, nm), 'YYYY-MM'), 0));
  if nm <> m then perform pg_advisory_xact_lock(hashtextextended('report:' || p_account::text || ':' || to_char(greatest(m, nm), 'YYYY-MM'), 0)); end if;
  -- the same call again: the report is already where and as asked
  select * into t from reports where account_id = p_account and month = nm for update;
  if found and t.file_path = p_expect and t.period_start = p_start and t.period_end = p_end then
    return jsonb_build_object('status', 'repeat');
  end if;
  select * into r from reports where account_id = p_account and month = m for update;
  if not found or r.file_path is distinct from p_expect or r.period_start is distinct from p_expect_start or r.period_end is distinct from p_expect_end then
    raise exception 'report_changed' using errcode = 'P0001';
  end if;
  if nm <> m and t.id is not null then raise exception 'slot_taken' using errcode = 'P0001'; end if;
  -- a report saved by month reads as its month ("October 2026")
  was := case when r.period_start is null then to_char(r.month, 'FMMonth YYYY') else to_char(r.period_start, 'YYYY-MM-DD') || '/' || to_char(r.period_end, 'YYYY-MM-DD') end;
  update reports set month = nm, period_start = p_start, period_end = p_end where id = r.id;
  insert into change_log (account_id, by, area, text, from_value, to_value)
    values (p_account, auth.uid(), 'Reports', 'Report dates changed', was, to_char(p_start, 'YYYY-MM-DD') || '/' || to_char(p_end, 'YYYY-MM-DD'));
  return jsonb_build_object('status', 'saved');
end $$;

-- Deletes a report as report_remove does (same people, the file the person saw, the row first, one change per slot
-- at a time), but the Timeline names the report by its dates, or its month for one saved by month, not by its slot.
create or replace function report_delete(p_account uuid, p_month date, p_expect text)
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
  insert into change_log (account_id, by, area, text, from_value, to_value) values (p_account, auth.uid(), 'Reports', 'Report deleted', '',
    case when r.period_start is null then to_char(r.month, 'FMMonth YYYY') else to_char(r.period_start, 'YYYY-MM-DD') || '/' || to_char(r.period_end, 'YYYY-MM-DD') end);
  if exists (select 1 from reports x where x.file_path = r.file_path) then return null; end if;
  return r.file_path;
end $$;

revoke all on function report_put_range(uuid, date, date, date, text, text, text), report_set_dates(uuid, date, text, date, date, date, date, date), report_delete(uuid, date, text) from public, anon;
grant execute on function report_put_range(uuid, date, date, date, text, text, text), report_set_dates(uuid, date, text, date, date, date, date, date), report_delete(uuid, date, text) to authenticated;
