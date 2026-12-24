-- Role tests for 0017_report_days.sql. Run as the database owner after the migration. One transaction that always
-- ends with an error (RESULT ...), so the made-up people and changes are rolled back.
set statement_timeout='55s'; set lock_timeout='5s';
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
declare
  ad uuid := 'a0000000-0000-4000-8000-000000000001'; ld uuid := 'b0000000-0000-4000-8000-000000000001';
  cs uuid := 'c0000000-0000-4000-8000-000000000001'; be uuid := 'b0000000-0000-4000-8000-000000000003';
  A uuid; B uuid; u uuid;
begin
  foreach u in array array[ad,ld,cs,be] loop
    insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      values (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rt-' || u || '@example.com', '{}', '{"name":"Report Test"}', now(), now());
    insert into profiles (id, name, email, role, active) values (u, 'Report Test', 'rt-' || u || '@example.com', 'cs', true)
      on conflict (id) do update set active = true, role = 'cs';
    insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values (gen_random_uuid(), u, 'rt', 'totp', 'verified', now(), now(), 'X');
    insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (u, u, now(), now(), 'aal2');
  end loop;
  update profiles set role = 'admin' where id = ad;
  update profiles set role = 'lead' where id = ld;
  update profiles set role = 'backend' where id = be;
  select id into A from accounts order by business limit 1;
  select id into B from accounts order by business offset 1 limit 1;
  update accounts set cs_id = cs, report_due_day = 5 where id = A;
  update accounts set report_due_day = 5 where id = B;
  delete from account_backend where account_id = A;
  insert into account_backend (account_id, user_id, specialty) values (A, be, 'SEO');
  create temp table _ids on commit drop as select A a, B b;
  grant select on _ids to authenticated, anon;
end $t$;
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin sets day 10 on A and B', 'select set_report_due_day(array[(select a from _ids),(select b from _ids)], 10)::text');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin sets same day again (no change)', 'select set_report_due_day(array[(select a from _ids)], 10)::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead sets day 28 on A', 'select set_report_due_day(array[(select a from _ids)], 28)::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead sets day 29', 'select set_report_due_day(array[(select a from _ids)], 29)::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead sets day 0', 'select set_report_due_day(array[(select a from _ids)], 0)::text');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs owner calls function', 'select set_report_due_day(array[(select a from _ids)], 3)::text');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs owner direct update', 'update accounts set report_due_day = 3 where id = (select a from _ids) returning report_due_day::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000003'), pg_temp.t('backend direct update', 'update accounts set report_due_day = 3 where id = (select a from _ids) returning report_due_day::text');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs owner edits another field still works', 'update accounts set phone = phone where id = (select a from _ids) returning ''ok''');
select pg_temp.t('days now', 'select (select report_due_day from accounts where id=(select a from _ids))||''/''||(select report_due_day from accounts where id=(select b from _ids))');
select pg_temp.t('change_log rows', 'select string_agg(area||''|''||text||''|''||from_value||''->''||to_value, '' ; '' order by id) from change_log where account_id in (select a from _ids union select b from _ids) and at > now() - interval ''1 minute''');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs reads counting_from', 'select value #>> ''{}'' from app_settings where key=''counting_from''');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead sets counting_from', 'select set_app_setting(''counting_from'', ''"2026-01"'')::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead writes app_settings directly', 'update app_settings set value = ''"2026-01"'' returning key');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin sets bad month', 'select set_app_setting(''counting_from'', ''"2027-13"'')::text');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin sets unknown key', 'select set_app_setting(''anything'', ''1'')::text');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin sets counting_from', 'select ''set'' from (select set_app_setting(''counting_from'', ''"2027-02"'')) x');
select pg_temp.t('counting_from now', 'select value #>> ''{}'' from app_settings where key=''counting_from''');
set local role anon;
select pg_temp.t('anon reads app_settings', 'select count(*)::text from app_settings');
select pg_temp.t('anon calls function', 'select set_report_due_day(array[(select a from _ids)], 3)::text');
do $x$ begin raise exception E'RESULT\n%', (select string_agg(k || ' => ' || v, E'\n' order by n) from _r); end $x$;
