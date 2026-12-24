-- Role tests for 0021_reminders.sql (run as the database owner after the migration; always rolls back).
-- Expected: only admins switch reminders on or off; nobody signed in reads or writes reminder_log; the key is unique.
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
      values (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rm-' || u || '@example.com', '{}', '{"name":"Rm Test"}', now(), now());
    insert into profiles (id, name, email, role, active) values (u, 'Rm Test', 'rm-' || u || '@example.com', 'cs', true) on conflict (id) do update set active = true, role = 'cs';
    insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values (gen_random_uuid(), u, 'bc', 'totp', 'verified', now(), now(), 'X');
    insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (u, u, now(), now(), 'aal2');
  end loop;
  update profiles set role='admin' where id=ad; update profiles set role='lead' where id=ld; update profiles set active=false where id=off;
end $t$;
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin switches on', 'select ''saved'' from (select set_app_setting(''reminders'', ''{"enabled":true}'')) x');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin bad value', 'select set_app_setting(''reminders'', ''{"enabled":"yes"}'')::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead switches', 'select set_app_setting(''reminders'', ''{"enabled":false}'')::text');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs switches', 'select set_app_setting(''reminders'', ''{"enabled":false}'')::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead direct app_settings', 'update app_settings set value=''{"enabled":false}'' where key=''reminders'' returning key');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin reads reminder_log', 'select count(*)::text from reminder_log');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin writes reminder_log', 'insert into reminder_log(key,user_id,kind,sent_on) values (''digest:x:2027-01-04'', auth.uid(), ''digest'', ''2027-01-04'') returning key');
select pg_temp.t('server writes once', 'insert into reminder_log(key,user_id,kind,sent_on) values (''digest:a:2027-01-04'', ''c0000000-0000-4000-8000-000000000001'', ''digest'', ''2027-01-04'') returning key');
select pg_temp.t('server writes twice', 'insert into reminder_log(key,user_id,kind,sent_on) values (''digest:a:2027-01-04'', ''c0000000-0000-4000-8000-000000000001'', ''digest'', ''2027-01-04'') on conflict (key) do nothing returning key');
select pg_temp.t('setting value', 'select value::text from app_settings where key=''reminders''');
do $x$ begin raise exception E'RESULT\n%', (select string_agg(k || ' => ' || v, E'\n' order by n) from _r); end $x$;
