-- Role tests for 0018_timeline_read_only.sql (run as the database owner after the migration; always rolls back).
-- Expected: nobody signed in can update, delete or truncate change_log or touch login_reveals; people still log
-- their own edits; vault_reveal() still writes its row; private notes reach only their author through row-level
-- security, and the Timeline's query (is_private = false) returns none even to the author.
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
declare ad uuid := 'a0000000-0000-4000-8000-000000000001'; cs uuid := 'c0000000-0000-4000-8000-000000000001'; ld uuid := 'b0000000-0000-4000-8000-000000000001'; A uuid; u uuid; L uuid;
begin
  foreach u in array array[ad,cs,ld] loop
    insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      values (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tt-' || u || '@example.com', '{}', '{"name":"TL Test"}', now(), now());
    insert into profiles (id, name, email, role, active) values (u, 'TL Test', 'tt-' || u || '@example.com', 'cs', true) on conflict (id) do update set active = true, role = 'cs';
    insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values (gen_random_uuid(), u, 'tt', 'totp', 'verified', now(), now(), 'X');
    insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (u, u, now(), now(), 'aal2');
  end loop;
  update profiles set role='admin' where id=ad; update profiles set role='lead' where id=ld;
  select id into A from accounts order by business limit 1;
  update accounts set cs_id = cs, lead_id = ld where id = A;
  insert into notes (account_id, author, body, is_private) values (A, cs, 'PRIVATE-SECRET-NOTE', true);
  insert into change_log (account_id, by, area, text) values (A, cs, 'Details', 'TL test row');
  insert into vault_logins (account_id, name, type) values (A, 'TL login', 'Other') returning id into L;
  create temp table _ids on commit drop as select A a, L l;
  grant select on _ids to authenticated;
end $t$;
select pg_temp.as_(id), pg_temp.t(lbl||' update change_log', 'with x as (update change_log set text=''x'' where account_id=(select a from _ids) returning 1) select count(*)::text from x') from (values ('a0000000-0000-4000-8000-000000000001'::uuid,'admin'),('c0000000-0000-4000-8000-000000000001','cs')) v(id,lbl);
select pg_temp.as_(id), pg_temp.t(lbl||' delete change_log', 'with x as (delete from change_log where account_id=(select a from _ids) returning 1) select count(*)::text from x') from (values ('a0000000-0000-4000-8000-000000000001'::uuid,'admin'),('b0000000-0000-4000-8000-000000000001','lead')) v(id,lbl);
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin truncate change_log', 'truncate change_log');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin insert login_reveals', 'insert into login_reveals(account_id,user_id,action) values ((select a from _ids), auth.uid(), ''revealed the password'') returning ''inserted''');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin delete login_reveals', 'with x as (delete from login_reveals returning 1) select count(*)::text from x');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs logs own change still works', 'insert into change_log(account_id,area,text) values ((select a from _ids),''Details'',''ok'') returning ''inserted''');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('vault_reveal still logs', 'select coalesce(username,''-'') from vault_reveal((select l from _ids), ''copied the username'')');
select pg_temp.t('reveal rows', 'select count(*)::text from login_reveals where login_id=(select l from _ids)');
select pg_temp.as_(id), pg_temp.t(lbl||' sees private note (rls)', 'select count(*)::text from notes where body like ''PRIVATE-SECRET%''') from (values ('a0000000-0000-4000-8000-000000000001'::uuid,'admin'),('b0000000-0000-4000-8000-000000000001','lead'),('c0000000-0000-4000-8000-000000000001','author cs')) v(id,lbl);
select pg_temp.as_(id), pg_temp.t(lbl||' timeline notes query (is_private=false)', 'select count(*)::text from notes where body like ''PRIVATE-SECRET%'' and is_private = false') from (values ('a0000000-0000-4000-8000-000000000001'::uuid,'admin'),('c0000000-0000-4000-8000-000000000001','author cs')) v(id,lbl);
select pg_temp.t('change_log rows kept', 'select count(*)::text from change_log where account_id=(select a from _ids) and text in (''TL test row'',''ok'')');
do $x$ begin raise exception E'RESULT\n%', (select string_agg(k || ' => ' || v, E'\n' order by n) from _r); end $x$;
