-- LeadsGeeks CRM · one-time tokens for the owner's Claude agent (crm-team-admin)
--
-- The agent works through the Supabase connector: it can run SQL as the database owner, but it has no
-- service-role key and cannot sign in. To change a staff login it
--   1. runs  select public.mint_team_admin_token();   -> a random token, valid once, for 5 minutes
--   2. calls the team-admin Edge Function with header  x-team-admin-token: <token>
-- Only the token's sha256 is stored. Nobody but the database owner can mint one: the function is not
-- callable through the API (anon, authenticated and service_role have no EXECUTE), and the table has
-- row level security on with no policies.
--
-- security_log keeps its rows when a user is deleted (user_id becomes empty), so "team admin agent:
-- delete <username>" stays in the record.

create table if not exists team_admin_tokens (
  token_hash text primary key,
  expires_at timestamptz not null,
  used_at timestamptz
);
alter table team_admin_tokens enable row level security;
revoke all on team_admin_tokens from anon, authenticated;

create or replace function public.mint_team_admin_token() returns text
language plpgsql volatile security definer set search_path = public, extensions as $$
declare
  token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  delete from team_admin_tokens where expires_at < now() - interval '1 day';
  insert into team_admin_tokens (token_hash, expires_at)
  values (encode(extensions.digest(token, 'sha256'), 'hex'), now() + interval '5 minutes');
  return token;
end $$;
revoke execute on function public.mint_team_admin_token() from public, anon, authenticated, service_role;

alter table security_log alter column user_id drop not null;
alter table security_log drop constraint if exists security_log_user_id_fkey;
alter table security_log add constraint security_log_user_id_fkey
  foreign key (user_id) references auth.users (id) on delete set null;
