-- 0019: settings for the shared Slack channel (part 3D). Replaces set_app_setting() so admins can also save
-- "crm_channel" (the channel id and which events post) and "slack" (the old new-account webhook switch, whose
-- Settings form had nowhere to save). Adds only: no row is changed.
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
