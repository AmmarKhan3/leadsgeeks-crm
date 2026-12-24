-- 0021: daily reminders (part 3B). Adds only.
--
-- * reminder_log: one row per message or once-only notice sent by /api/cron/reminders. Its key is unique
--   ("digest:<person>:<day>" for the day's message, "late:<client>:<month>:<person>" for the one late notice to
--   a team lead or CS owner), so a retry or a second run in the same hour never sends twice. Server only: nobody
--   signed in can read or write it.
-- * set_app_setting() also accepts "reminders" ({"enabled": true|false}). Missing means off: reminders ship off.
-- Payment reminders stay off: their schedule is removed from vercel.json and their route no longer sends.

create table if not exists reminder_log (
  key text primary key check (char_length(key) between 8 and 200),
  user_id uuid not null references profiles (id) on delete cascade,
  kind text not null check (kind in ('digest', 'late')),
  sent_on date not null,
  created_at timestamptz not null default now()
);
create index if not exists reminder_log_sent_on on reminder_log (sent_on);
alter table reminder_log enable row level security;
revoke all on reminder_log from public, anon, authenticated;

create or replace function set_app_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare k text;
begin
  if not coalesce(is_admin(), false) or my_role() is null then
    raise exception 'Only admins change this setting' using errcode = '42501';
  end if;
  if p_key = 'counting_from' then
    if jsonb_typeof(p_value) <> 'string' or (p_value #>> '{}') !~ '^20[2-9][0-9]-(0[1-9]|1[0-2])$' then
      raise exception 'Use a month like 2027-01';
    end if;
  elsif p_key = 'crm_channel' then
    if jsonb_typeof(p_value) <> 'object' or jsonb_typeof(p_value -> 'channel_id') <> 'string'
       or (p_value ->> 'channel_id') !~ '^([CG][A-Z0-9]{8,20})?$'
       or jsonb_typeof(coalesce(p_value -> 'kinds', '{}')) <> 'object' then
      raise exception 'Use a Slack channel id like C0123456789';
    end if;
    for k in select jsonb_object_keys(coalesce(p_value -> 'kinds', '{}')) loop
      if k not in ('account_created','account_approved','account_rejected','team_changed','report_uploaded','status_changed','request_sent','request_done','password_request','password_decision')
         or jsonb_typeof(p_value -> 'kinds' -> k) <> 'boolean' then
        raise exception 'Unknown channel event';
      end if;
    end loop;
    if exists (select 1 from jsonb_object_keys(p_value) x where x not in ('channel_id', 'kinds')) then
      raise exception 'Unknown channel setting';
    end if;
  elsif p_key = 'reminders' then
    if jsonb_typeof(p_value) <> 'object' or jsonb_typeof(p_value -> 'enabled') <> 'boolean'
       or exists (select 1 from jsonb_object_keys(p_value) x where x not in ('enabled')) then
      raise exception 'Unknown reminders setting';
    end if;
  elsif p_key = 'slack' then
    if jsonb_typeof(p_value) <> 'object' or jsonb_typeof(p_value -> 'enabled') <> 'boolean'
       or exists (select 1 from jsonb_object_keys(p_value) x where x not in ('enabled')) then
      raise exception 'Unknown Slack setting';
    end if;
  else
    raise exception 'Unknown setting';
  end if;
  insert into app_settings (key, value, updated_by, updated_at) values (p_key, p_value, auth.uid(), now())
    on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
end $$;
revoke all on function set_app_setting(text, jsonb) from public, anon;
grant execute on function set_app_setting(text, jsonb) to authenticated;
