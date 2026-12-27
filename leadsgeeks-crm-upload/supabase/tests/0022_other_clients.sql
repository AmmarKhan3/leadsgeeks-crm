-- Checks for 0022 (Other clients), run against a LOCAL database with the made-up people from the local seed
-- (admin ...01, lead ...02, cs ...03, backend ...05, sales ...07). Everything runs in one transaction that is
-- rolled back at the end, so nothing is left behind. Any failed check stops the run with "FAILED: ...".
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/0022_other_clients_test.sql
-- Never run this against the live project.

begin;

-- ---------------------------------------------------------------- setup (as the database owner)
create temp table ids (k text primary key, v uuid);
insert into ids values
  ('admin', '00000000-0000-4000-a000-000000000001'), ('lead', '00000000-0000-4000-a000-000000000002'),
  ('cs', '00000000-0000-4000-a000-000000000003'), ('backend', '00000000-0000-4000-a000-000000000005'),
  ('sales', '00000000-0000-4000-a000-000000000007');
-- an open session for each, so session_live() is true
insert into auth.sessions (id, user_id) select gen_random_uuid(), v from ids;
create temp table sess as select i.k, s.id as sid, i.v as uid from ids i join auth.sessions s on s.user_id = i.v;
grant select on ids, sess to authenticated;

-- one other client with one login, and the CS person's own client with one login and an open approval
insert into other_clients (id, name, name_key, website) values ('11111111-1111-4111-8111-111111111111', 'Made-up Bakery', 'made-up bakery', 'https://bakery.example.test');
insert into vault_logins (id, other_client_id, name, type, username, has_password) values ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'Hosting panel', 'Hosting', 'baker', true);
insert into vault_secrets (login_id, password_ciphertext) values ('22222222-2222-4222-8222-222222222222', 'made-up-ciphertext');
create temp table cs_acct as select id from accounts where cs_id = (select v from ids where k = 'cs') limit 1;
grant select on cs_acct to authenticated;
insert into vault_logins (id, account_id, name, type, username, has_password) select '33333333-3333-4333-8333-333333333333', id, 'Site admin', 'Website', 'owner', true from cs_acct;
insert into vault_secrets (login_id, password_ciphertext) values ('33333333-3333-4333-8333-333333333333', 'made-up-ciphertext-2');
update login_requests set status = 'ended', ended_at = now(), ended_reason = 'done' where requested_by = (select v from ids where k = 'cs') and status in ('pending', 'approved');
insert into login_requests (account_id, requested_by, reason, status, decided_at, expires_at, decided_by)
  select id, (select v from ids where k = 'cs'), 'made-up reason', 'approved', now(), now() + interval '1 hour', (select v from ids where k = 'admin') from cs_acct;

-- act as someone: claims for their session, then the signed-in role
create function pg_temp.act(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', 'authenticated', 'aal', 'aal2', 'session_id', s.sid)::text, true)
  from sess s where s.k = who;
end $$;
grant execute on function pg_temp.act(text) to authenticated;

-- what one person can see and do with the other client; raises if anything is wrong
create function pg_temp.expect(who text, may boolean) returns void language plpgsql as $$
declare n int; ok boolean;
begin
  select count(*) into n from other_clients;
  if (n > 0) <> may then raise exception 'FAILED: % sees % other clients', who, n; end if;
  select count(*) into n from vault_logins where other_client_id is not null;
  if (n > 0) <> may then raise exception 'FAILED: % sees % other-client logins', who, n; end if;
  select count(*) into n from other_client_log;
  if not may and n > 0 then raise exception 'FAILED: % sees the other-client record', who; end if;
  begin
    perform * from vault_reveal('22222222-2222-4222-8222-222222222222', 'revealed the password'); ok := true;
  exception when others then ok := false;
  end;
  if ok <> may then raise exception 'FAILED: % reveal allowed=%', who, ok; end if;
  begin
    perform vault_save_other(null, '11111111-1111-4111-8111-111111111111', 'x', 'Other', '', 'u', '', ''); ok := true;
  exception when others then ok := false;
  end;
  if ok <> may then raise exception 'FAILED: % add allowed=%', who, ok; end if;
end $$;
grant execute on function pg_temp.expect(text, boolean) to authenticated;

-- ---------------------------------------------------------------- nobody but admins by default
set local role authenticated;
select pg_temp.act('lead');    select pg_temp.expect('lead', false);
select pg_temp.act('backend'); select pg_temp.expect('backend', false);
select pg_temp.act('sales');   select pg_temp.expect('sales', false);
-- CS with an approved request for their own client: that client's password opens, the other client's does not
select pg_temp.act('cs');      select pg_temp.expect('cs', false);
do $$ begin perform * from vault_reveal('33333333-3333-4333-8333-333333333333', 'revealed the password'); end $$;
select pg_temp.act('admin');   select pg_temp.expect('admin', true);

-- nobody but admins makes other clients, moves logins or manages access
select pg_temp.act('lead');
do $$ begin
  begin perform vault_other_client('Sneaky'); raise exception 'FAILED: lead made an other client'; exception when insufficient_privilege then null; end;
  begin perform vault_add_opener((select v from ids where k = 'lead')); raise exception 'FAILED: lead added themselves'; exception when insufficient_privilege then null; end;
  begin perform vault_move_login('22222222-2222-4222-8222-222222222222', (select id from cs_acct), null); raise exception 'FAILED: lead moved a login'; exception when insufficient_privilege then null; end;
end $$;

-- ---------------------------------------------------------------- a picked person gets access, and loses it
select pg_temp.act('admin');
do $$ begin
  begin perform vault_add_opener((select v from ids where k = 'cs')); raise exception 'FAILED: CS could be added'; exception when invalid_parameter_value then null; end;
  begin perform vault_add_opener((select v from ids where k = 'sales')); raise exception 'FAILED: Sales could be added'; exception when invalid_parameter_value then null; end;
end $$;
select vault_add_opener((select v from ids where k = 'backend'));
select vault_add_opener((select v from ids where k = 'lead'));
select pg_temp.act('backend'); select pg_temp.expect('backend', true);
select pg_temp.act('lead');    select pg_temp.expect('lead', true);
-- the opener list is admins' business only
do $$ begin if exists (select 1 from other_client_openers) then raise exception 'FAILED: lead reads the opener list'; end if; end $$;

-- removed: access ends at once
select pg_temp.act('admin');   select vault_remove_opener((select v from ids where k = 'backend'));
select pg_temp.act('backend'); select pg_temp.expect('backend', false);

-- deactivated: access ends, and coming back does not restore it
select pg_temp.act('admin');
reset role;
update profiles set active = false where id = (select v from ids where k = 'lead');
update profiles set active = true where id = (select v from ids where k = 'lead');
set local role authenticated;
select pg_temp.act('lead'); select pg_temp.expect('lead', false);

-- role changed: access ends
select pg_temp.act('admin'); select vault_add_opener((select v from ids where k = 'backend'));
select pg_temp.act('admin');
reset role;
update profiles set role = 'lead' where id = (select v from ids where k = 'backend');
set local role authenticated;
select pg_temp.act('backend'); select pg_temp.expect('backend', false);
select pg_temp.act('admin');
reset role;
update profiles set role = 'backend' where id = (select v from ids where k = 'backend');
set local role authenticated;

-- ---------------------------------------------------------------- names, retries and moves
select pg_temp.act('admin');
do $$
declare a uuid; b uuid; l1 uuid; l2 uuid; n int;
begin
  a := vault_other_client('  Made-up   BAKERY ');
  if a <> '11111111-1111-4111-8111-111111111111' then raise exception 'FAILED: same name made a second other client'; end if;
  b := vault_other_client('Brand New Plumbing', 'https://plumb.example.test');
  if b = a then raise exception 'FAILED: different names share an entry'; end if;
  -- the same upload row twice: one login
  l1 := vault_save_other(null, b, 'cPanel', 'Hosting', '', 'p1', 'ct', '', 'made-up-import-key-0001');
  l2 := vault_save_other(null, b, 'cPanel', 'Hosting', '', 'p1', 'ct', '', 'made-up-import-key-0001');
  if l1 <> l2 then raise exception 'FAILED: a retried upload row was saved twice'; end if;
  select count(*) into n from vault_logins where other_client_id = b;
  if n <> 1 then raise exception 'FAILED: % logins after a retry', n; end if;
  -- an other client's login can't be changed through the CRM client save
  begin
    perform vault_save(l1, (select id from cs_acct), 'x', 'Other', '', '', null, null, null);
    raise exception 'FAILED: vault_save changed an other client login';
  exception when no_data_found then null;
  end;
  -- move to a CRM client and back; the id stays, and the CRM client's record never names the other client
  perform vault_move_login(l1, (select id from cs_acct), null);
  if not exists (select 1 from vault_logins where id = l1 and account_id = (select id from cs_acct) and other_client_id is null) then raise exception 'FAILED: move to client'; end if;
  perform vault_move_login(l1, null, b);
  if not exists (select 1 from vault_logins where id = l1 and other_client_id = b and account_id is null) then raise exception 'FAILED: move back'; end if;
  if exists (select 1 from change_log where text || from_value || to_value ilike '%Plumbing%' or text || from_value || to_value ilike '%Bakery%') then
    raise exception 'FAILED: a CRM client record names an other client';
  end if;
  select count(*) into n from other_client_log where login_id = l1;
  if n < 3 then raise exception 'FAILED: moves not recorded (% rows)', n; end if;
  -- every record row is free of secrets
  if exists (select 1 from other_client_log where detail ilike '%ciphertext%' or detail ilike '%made-up-ciphertext%') then raise exception 'FAILED: a secret in the record'; end if;
  -- removal is recorded
  perform vault_delete(l1);
  if not exists (select 1 from other_client_log where login_id = l1 and action = 'Login removed') then raise exception 'FAILED: removal not recorded'; end if;
end $$;

-- nobody writes the record or the tables directly
do $$ begin
  begin insert into other_client_log (action) values ('fake'); raise exception 'FAILED: direct write to the record'; exception when insufficient_privilege then null; end;
  begin update other_client_log set detail = 'x'; raise exception 'FAILED: direct edit of the record'; exception when insufficient_privilege then null; end;
  begin insert into other_clients (name, name_key) values ('x', 'x'); raise exception 'FAILED: direct write to other clients'; exception when insufficient_privilege then null; end;
  begin perform * from vault_secrets; raise exception 'FAILED: secrets readable'; exception when insufficient_privilege then null; end;
end $$;

-- other clients never show up as accounts
do $$ begin if exists (select 1 from accounts where business ilike 'Made-up Bakery' or business ilike 'Brand New Plumbing') then raise exception 'FAILED: an other client became an account'; end if; end $$;

select 'ALL CHECKS PASSED' as result;
rollback;
