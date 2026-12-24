-- Role tests for 0016_logins_vault.sql. Run as the database owner (SQL Editor or the Supabase connector) after the
-- migration. Everything happens in one transaction that always ends with an error (RESULT ...), so nothing is kept:
-- the made-up people, logins and requests are rolled back. The RESULT text lists each case and what happened.
-- Expected: admin, lead on the client and assigned backend open passwords; CS owner sees the row but gets
-- "Needs approval" until an admin approves; approvals stop at 60 minutes, on "I'm done", decline, reassignment,
-- deactivation or role change; sales, unassigned people, CS without two-step and anon get nothing; nobody signed in
-- can read vault_secrets directly.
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
  ad uuid := 'a0000000-0000-4000-8000-000000000001'; ad2 uuid := 'a0000000-0000-4000-8000-000000000002';
  cs1 uuid := 'c0000000-0000-4000-8000-000000000001'; cs2 uuid := 'c0000000-0000-4000-8000-000000000002';
  csb uuid := 'c0000000-0000-4000-8000-000000000003'; csn uuid := 'c0000000-0000-4000-8000-000000000004';
  ldon uuid := 'b0000000-0000-4000-8000-000000000001'; ldoff uuid := 'b0000000-0000-4000-8000-000000000002';
  beon uuid := 'b0000000-0000-4000-8000-000000000003'; beoff uuid := 'b0000000-0000-4000-8000-000000000004';
  sl uuid := 'd0000000-0000-4000-8000-000000000001';
  A uuid; B uuid; L uuid; LB uuid; rq uuid; u uuid; r record;
begin
  -- made-up people (rolled back at the end), each with a verified authenticator and an open aal2 session
  foreach u in array array[ad,ad2,cs1,cs2,csb,csn,ldon,ldoff,beon,beoff,sl] loop
    insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      values (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'vt-' || u || '@example.com', '{}', '{"name":"Vault Test"}', now(), now());
    insert into profiles (id, name, email, role, active) values (u, 'Vault Test', 'vt-' || u || '@example.com', 'cs', true)
      on conflict (id) do update set active = true, role = 'cs';
    if u <> csn then
      insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values (gen_random_uuid(), u, 'vt', 'totp', 'verified', now(), now(), 'X');
    end if;
    insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (u, u, now(), now(), 'aal2');
  end loop;
  update profiles set role = 'admin' where id in (ad, ad2);
  update profiles set role = 'lead' where id in (ldon, ldoff);
  update profiles set role = 'backend' where id in (beon, beoff);
  update profiles set role = 'sales' where id = sl;
  select id into A from accounts order by business limit 1;
  select id into B from accounts order by business offset 1 limit 1;
  update accounts set cs_id = cs1, lead_id = ldon, sales_id = sl where id = A;
  update accounts set cs_id = cs2, lead_id = ldoff where id = B;
  delete from account_backend where account_id in (A, B);
  delete from checklist_items where account_id = A and item_key = 'gbp';
  insert into account_backend (account_id, user_id, specialty) values (A, beon, 'SEO'), (A, csb, 'SEO');
  insert into vault_logins (account_id, name, type, login_url, username, has_password) values (A, 'WP admin', 'Website', 'https://a.example/wp-admin', 'admin@a', true) returning id into L;
  insert into vault_secrets (login_id, password_ciphertext, note_ciphertext) values (L, 'CIPHER-A', 'NOTE-A');
  insert into vault_logins (account_id, name, type, username, has_password) values (B, 'GHL', 'GoHighLevel', 'b@b', true) returning id into LB;
  insert into vault_secrets (login_id, password_ciphertext) values (LB, 'CIPHER-B');
  create temp table _ids on commit drop as select A a, B b, L l, LB lb;
  grant select on _ids to authenticated, anon;
end $t$;
-- ---- who sees which logins (rows) and who may open the password
select pg_temp.as_(id), pg_temp.t('see rows: '||lbl, 'select string_agg(name, '','' order by name) from vault_logins where id in (select l from _ids union select lb from _ids)') from (values
 ('a0000000-0000-4000-8000-000000000001'::uuid,'admin'),('c0000000-0000-4000-8000-000000000001','cs1 owner of A'),('c0000000-0000-4000-8000-000000000002','cs2 owner of B'),
 ('c0000000-0000-4000-8000-000000000003','cs role, backend on A'),('c0000000-0000-4000-8000-000000000004','cs no two-step'),('b0000000-0000-4000-8000-000000000001','lead on A'),
 ('b0000000-0000-4000-8000-000000000002','lead on B only'),('b0000000-0000-4000-8000-000000000003','backend on A'),('b0000000-0000-4000-8000-000000000004','backend unassigned'),
 ('d0000000-0000-4000-8000-000000000001','sales on A')) v(id,lbl);
select pg_temp.as_(id), pg_temp.t('reveal A pw: '||lbl, 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')') from (values
 ('a0000000-0000-4000-8000-000000000001'::uuid,'admin'),('c0000000-0000-4000-8000-000000000001','cs1 no request'),('c0000000-0000-4000-8000-000000000003','cs role backend on A'),
 ('b0000000-0000-4000-8000-000000000001','lead on A'),('b0000000-0000-4000-8000-000000000002','lead off A'),('b0000000-0000-4000-8000-000000000003','backend on A'),
 ('b0000000-0000-4000-8000-000000000004','backend unassigned'),('d0000000-0000-4000-8000-000000000001','sales'),('c0000000-0000-4000-8000-000000000004','cs no two-step')) v(id,lbl);
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 copy username (no approval needed)', 'select username from vault_reveal((select l from _ids), ''copied the username'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 direct select vault_secrets', 'select count(*)::text from vault_secrets');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin direct select vault_secrets', 'select count(*)::text from vault_secrets');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 direct insert vault_logins', 'insert into vault_logins(account_id,name,type) values ((select a from _ids),''x'',''Other'') returning name');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 direct insert login_requests', 'insert into login_requests(account_id,reason) values ((select a from _ids),''x'') returning status');
-- ---- requests
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 request A empty reason', 'select vault_request((select a from _ids), ''  '')::text');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 request A 201 chars', 'select vault_request((select a from _ids), repeat(''x'',201))::text');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 request B (not owner)', 'select vault_request((select b from _ids), ''need'')::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead request A', 'select vault_request((select a from _ids), ''need'')::text');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 request A', 'select ''made'' from (select vault_request((select a from _ids), ''Fix the contact form'')) x');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 second open request A', 'select vault_request((select a from _ids), ''again'')::text');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 reveal while pending', 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 self-approve', 'select status from vault_decide((select id from login_requests where account_id=(select a from _ids)), true)');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead approve', 'select status from vault_decide((select id from login_requests limit 1), true)');
select pg_temp.as_('c0000000-0000-4000-8000-000000000002'), pg_temp.t('cs2 sees cs1 request', 'select count(*)::text from login_requests');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin approves', 'select status||'' already=''||already||'' mins=''||round(extract(epoch from expires_at-decided_at)/60) from vault_decide((select id from login_requests limit 1), true)');
select pg_temp.as_('a0000000-0000-4000-8000-000000000002'), pg_temp.t('second admin declines after', 'select status||'' already=''||already from vault_decide((select id from login_requests limit 1), false)');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 reveal approved', 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 note approved', 'select note_ciphertext from vault_reveal((select l from _ids), ''revealed the note'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 approval A used on B', 'select password_ciphertext from vault_reveal((select lb from _ids), ''revealed the password'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000002'), pg_temp.t('cs2 uses cs1 approval on A', 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000003'), pg_temp.t('cs-role backend on A uses nothing', 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')');
-- 59 and 61 minutes
update login_requests set decided_at = now() - interval '59 minutes', expires_at = now() + interval '1 minute' where status='approved';
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 at 59 min', 'select password_ciphertext from vault_reveal((select l from _ids), ''copied the password'')');
update login_requests set decided_at = now() - interval '61 minutes', expires_at = now() - interval '1 minute' where status='approved';
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 at 61 min', 'select password_ciphertext from vault_reveal((select l from _ids), ''copied the password'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 "I am done" after expiry', 'select vault_end_request((select id from login_requests limit 1))');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 new request after expiry', 'select ''made'' from (select vault_request((select a from _ids), ''again please'')) x');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin declines new', 'select status from vault_decide((select id from login_requests where status=''pending''), false)');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 reveal after decline', 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')');
-- ended early
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 request 3', 'select ''made'' from (select vault_request((select a from _ids), ''third'')) x');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 cancels pending', 'select vault_end_request((select id from login_requests where status=''pending''))');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 request 4', 'select ''made'' from (select vault_request((select a from _ids), ''fourth'')) x');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin approves 4', 'select status from vault_decide((select id from login_requests where status=''pending''), true)');
select pg_temp.as_('c0000000-0000-4000-8000-000000000002'), pg_temp.t('cs2 ends cs1 approval', 'select vault_end_request((select id from login_requests where status=''approved''))');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 I am done', 'select vault_end_request((select id from login_requests where status=''approved''))');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 reveal after done', 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')');
-- reassigned, deactivated, role change, while approved
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 request 5', 'select ''made'' from (select vault_request((select a from _ids), ''fifth'')) x');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin approves 5', 'select status from vault_decide((select id from login_requests where status=''pending''), true)');
update accounts set cs_id = 'c0000000-0000-4000-8000-000000000002' where id = (select a from _ids);
update accounts set cs_id = 'c0000000-0000-4000-8000-000000000001' where id = (select a from _ids);
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 reveal after reassign and back', 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 request 6', 'select ''made'' from (select vault_request((select a from _ids), ''sixth'')) x');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin approves 6', 'select status from vault_decide((select id from login_requests where status=''pending''), true)');
update profiles set active = false where id = 'c0000000-0000-4000-8000-000000000001';
update profiles set active = true where id = 'c0000000-0000-4000-8000-000000000001';
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 reveal after deactivate and back', 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 request 7', 'select ''made'' from (select vault_request((select a from _ids), ''seventh'')) x');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin approves 7', 'select status from vault_decide((select id from login_requests where status=''pending''), true)');
update profiles set active = false where id = 'c0000000-0000-4000-8000-000000000001';
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 reveal while deactivated', 'select password_ciphertext from vault_reveal((select l from _ids), ''revealed the password'')');
update profiles set active = true where id = 'c0000000-0000-4000-8000-000000000001';
-- saving: CS replaces a password without seeing it; checklist item set to have; import retry
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 replaces password', 'select vault_save((select l from _ids), (select a from _ids), ''WP admin'', ''Website'', ''https://a.example/wp-admin'', ''admin@a'', null, ''CIPHER-NEW'', null)::text');
select pg_temp.t('secret after replace (superuser view)', 'select password_ciphertext||''/''||note_ciphertext from vault_secrets where login_id=(select l from _ids)');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 saves login on B', 'select vault_save(null, (select b from _ids), ''x'', ''Other'', '''', '''', null, null, null)::text');
select pg_temp.as_('d0000000-0000-4000-8000-000000000001'), pg_temp.t('sales saves login on A', 'select vault_save(null, (select a from _ids), ''x'', ''Other'', '''', '''', null, null, null)::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000003'), pg_temp.t('backend saves linked login', 'select ''saved'' from (select vault_save(null, (select a from _ids), ''GBP'', ''Google'', ''https://business.google.com'', ''g@a'', ''gbp'', ''C'', '''', null, ''Google Business Profile'')) x');
select pg_temp.t('checklist gbp now', 'select status::text from checklist_items where account_id=(select a from _ids) and item_key=''gbp''');
select pg_temp.as_('b0000000-0000-4000-8000-000000000003'), pg_temp.t('bad url', 'select vault_save(null, (select a from _ids), ''x'', ''Other'', ''javascript:alert(1)'', '''', null, null, null)::text');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('import twice same key', 'select count(distinct x)::text from (select vault_save(null, (select a from _ids), ''Imp'', ''Hosting'', '''', ''h@a'', null, ''C'', '''', ''import-key-0001'') x union all select vault_save(null, (select a from _ids), ''Imp'', ''Hosting'', '''', ''h@a'', null, ''C'', '''', ''import-key-0001'')) q');
select pg_temp.as_('c0000000-0000-4000-8000-000000000001'), pg_temp.t('cs1 delete login', 'select vault_delete((select l from _ids))::text');
select pg_temp.as_('b0000000-0000-4000-8000-000000000001'), pg_temp.t('lead on A delete login', 'select ''deleted'' from (select vault_delete((select l from _ids))) x');
select pg_temp.t('reveal rows logged', 'select string_agg(action||'':''||left(user_id::text,2), '', '' order by id) from login_reveals where login_id in (select l from _ids)');
select pg_temp.t('change_log rows', 'select string_agg(area||''|''||text||''|''||to_value, '' ; '' order by id) from change_log where account_id in (select a from _ids union select b from _ids) and at > now() - interval ''1 minute''');
select pg_temp.t('requests', 'select string_agg(status||coalesce(''/''||ended_reason,''''), '','' order by requested_at) from login_requests');
-- more cases: unknown action, CS without two-step asking, a username copy carries no secret, role change closes an approval
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('unknown action', 'select password_ciphertext from vault_reveal((select lb from _ids), ''looked at it'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000004'), pg_temp.t('cs no two-step request', 'select vault_request((select a from _ids), ''need'')::text');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('copy username returns no secret', 'select coalesce(password_ciphertext, ''none'') from vault_reveal((select lb from _ids), ''copied the username'')');
select pg_temp.as_('c0000000-0000-4000-8000-000000000002'), pg_temp.t('cs2 request B', 'select ''made'' from (select vault_request((select b from _ids), ''role change case'')) x');
select pg_temp.as_('a0000000-0000-4000-8000-000000000001'), pg_temp.t('admin approves cs2', 'select status from vault_decide((select id from login_requests where status=''pending''), true)');
update profiles set role = 'backend' where id = 'c0000000-0000-4000-8000-000000000002';
select pg_temp.t('cs2 request after role change', 'select string_agg(status||''/''||coalesce(ended_reason,''-''), '','') from login_requests where requested_by=''c0000000-0000-4000-8000-000000000002''');
update profiles set role = 'cs' where id = 'c0000000-0000-4000-8000-000000000002';
set local role anon;
select pg_temp.t('anon reveal', 'select password_ciphertext from vault_reveal((select lb from _ids), ''revealed the password'')');
do $x$ begin raise exception E'RESULT\n%', (select string_agg(k || ' => ' || v, E'\n' order by n) from _r); end $x$;
