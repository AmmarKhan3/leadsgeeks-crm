-- Role tests for 0019_crm_channel.sql (run as the database owner after the migration; always rolls back).
-- Expected: admins save the channel id, event switches and webhook switch; bad ids, unknown events or extra keys are
-- refused; team leads cannot save it through the function or write app_settings directly.
create temp table _r (n serial, k text, v text) on commit drop;
create or replace function pg_temp.as_(u uuid) returns void language plpgsql as $f$
begin
  perform set_config('request.jwt.claims', json_build_object('sub',u,'role','authenticated','aal','aal2','session_id',u)::text, true);
  execute 'set local role authenticated';
end $f$;
create or replace function pg_temp.t(k text, q text) returns void language plpgsql as $f$
declare v text;
begin
  begin execute q into v; v := coalesce(v,'null');
  exception when others then v := 'ERR: ' || sqlerrm; end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  insert into _r(k,v) values (k, v);
end $f$;
do $t$
declare ad uuid := 'a0000000-0000-4000-8000-000000000001'; ld uuid := 'b0000000-0000-4000-8000-000000000001'; cs uuid := 'c0000000-0000-4000-8000-000000000001'; off uuid := 'c0000000-0000-4000-8000-000000000009'; u uuid;
begin
  foreach u in array array[ad,ld,cs,off] loop
    insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      values (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ch-' || u || '@example.com', '{}', '{"name":"Ch Test"}', now(), now());
    insert into profiles (id, name, email, role, active) values (u, 'Ch Test', 'ch-' || u || '@example.com', 'cs', true) on conflict (id) do update set active = true, role = 'cs';
    insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values (gen_random_uuid(), u, 'bc', 'totp', 'verified', now(), now(), 'X');
    insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (u, u, now(), now(), 'aal2');
  end loop;
  update profiles set role='admin' where id=ad; update profiles set role='lead' where id=ld; update profiles set active=false where id=off;
end $t$;
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin saves channel', 'select ''saved'' from (select set_app_setting(''crm_channel'', ''{"channel_id":"C0123456789","kinds":{"status_changed":false}}'')) x');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin clears channel', 'select ''saved'' from (select set_app_setting(''crm_channel'', ''{"channel_id":"","kinds":{}}'')) x');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin bad id', 'select set_app_setting(''crm_channel'', ''{"channel_id":"#crm","kinds":{}}'')::text');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin unknown kind', 'select set_app_setting(''crm_channel'', ''{"channel_id":"C0123456789","kinds":{"payment":true}}'')::text');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin extra key', 'select set_app_setting(''crm_channel'', ''{"channel_id":"C0123456789","kinds":{},"token":"x"}'')::text');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin webhook switch', 'select ''saved'' from (select set_app_setting(''slack'', ''{"enabled":false}'')) x');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead saves channel', 'select set_app_setting(''crm_channel'', ''{"channel_id":"C0123456789","kinds":{}}'')::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead direct insert', 'insert into app_settings(key,value) values (''crm_channel'',''{}'') returning key');
do $x$ begin raise exception E'RESULT\n%', (select string_agg(k || ' => ' || v, E'\n' order by n) from _r); end $x$;
