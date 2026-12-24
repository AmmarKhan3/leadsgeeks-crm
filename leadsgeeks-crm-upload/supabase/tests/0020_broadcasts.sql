-- Role tests for 0020_broadcasts.sql (run as the database owner after the migration; always rolls back).
-- Expected: admins send to active people only (deactivated dropped); the same send key returns the first broadcast;
-- over 500 characters, empty, or only deactivated people is refused; leads, CS, deactivated admins and anon cannot
-- send or read history; nobody signed in can write the tables directly.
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
      values (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'bc-' || u || '@example.com', '{}', '{"name":"BC Test"}', now(), now());
    insert into profiles (id, name, email, role, active) values (u, 'BC Test', 'bc-' || u || '@example.com', 'cs', true) on conflict (id) do update set active = true, role = 'cs';
    insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values (gen_random_uuid(), u, 'bc', 'totp', 'verified', now(), now(), 'X');
    insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (u, u, now(), now(), 'aal2');
  end loop;
  update profiles set role='admin' where id=ad; update profiles set role='lead' where id=ld; update profiles set active=false where id=off;
end $t$;
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin sends to cs + lead + deactivated', 'select existed||''/''||recipients from create_broadcast(''key-00000001'', ''Office closed Friday'', null, ''people'', array[''c0000000-0000-4000-8000-000000000001'',''b0000000-0000-4000-8000-000000000001'',''c0000000-0000-4000-8000-000000000009'']::uuid[])');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin double click (same key)', 'select existed||''/''||recipients from create_broadcast(''key-00000001'', ''Office closed Friday'', null, ''people'', array[''c0000000-0000-4000-8000-000000000001'']::uuid[])');
select pg_temp.t('broadcasts with that key', 'select count(*)::text from broadcasts where send_key=''key-00000001''');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin 501 chars', 'select existed::text from create_broadcast(''key-00000002'', repeat(''x'',501), null, '''', array[''c0000000-0000-4000-8000-000000000001'']::uuid[])');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin empty message', 'select existed::text from create_broadcast(''key-00000003'', ''   '', null, '''', array[''c0000000-0000-4000-8000-000000000001'']::uuid[])');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin only deactivated', 'select existed::text from create_broadcast(''key-00000004'', ''hi'', null, '''', array[''c0000000-0000-4000-8000-000000000009'']::uuid[])');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead sends', 'select existed::text from create_broadcast(''key-00000005'', ''hi'', null, '''', array[''c0000000-0000-4000-8000-000000000001'']::uuid[])');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs sends', 'select existed::text from create_broadcast(''key-00000006'', ''hi'', null, '''', array[''c0000000-0000-4000-8000-000000000001'']::uuid[])');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead reads history', 'select count(*)::text from broadcasts');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs reads own recipient row', 'select count(*)::text from broadcast_recipients');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead direct insert', 'insert into broadcasts(send_key, created_by, message) values (''key-00000007'', auth.uid(), ''x'') returning id::text');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin direct update recipient', 'update broadcast_recipients set status=''sent'' returning status');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin reads history', 'select count(*)::text from broadcast_recipients');
update profiles set active = false where id = 'a0000000-0000-4000-8000-000000000001';
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('deactivated admin reads history', 'select count(*)::text from broadcasts');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('deactivated admin sends', 'select existed::text from create_broadcast(''key-00000008'', ''hi'', null, '''', array[''c0000000-0000-4000-8000-000000000001'']::uuid[])');
set local role anon;
select pg_temp.t('anon reads', 'select count(*)::text from broadcasts');
select pg_temp.t('anon sends', 'select existed::text from create_broadcast(''key-00000009'', ''hi'', null, '''', array[''c0000000-0000-4000-8000-000000000001'']::uuid[])');
do $x$ begin raise exception E'RESULT\n%', (select string_agg(k || ' => ' || v, E'\n' order by n) from _r); end $x$;
