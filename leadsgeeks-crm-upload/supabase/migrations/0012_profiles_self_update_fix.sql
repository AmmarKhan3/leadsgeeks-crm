-- Fix for 0011: people could not update their own profile (e.g. notification settings) any more.
-- profiles_self_update checked "role = (select role from profiles where id = auth.uid())". Postgres refuses
-- ("infinite recursion detected in policy") to expand a profiles policy inside a profiles policy once the inner
-- read policy contains a subquery, which 0011's "(select mfa_ok())" is. own_role() reads the same value without
-- going through the profiles policies. The rule is unchanged: you may update your own row only, only with 2FA,
-- and not change your own role.

create or replace function own_role() returns user_role
language sql stable security definer set search_path = public, pg_temp as $$
  select role from profiles where id = auth.uid()
$$;
revoke all on function own_role() from public, anon;
grant execute on function own_role() to authenticated;

drop policy if exists profiles_self_update on profiles;
create policy profiles_self_update on profiles for update to authenticated
  using (id = (select auth.uid()) and (select mfa_ok()))
  with check (id = (select auth.uid()) and (select mfa_ok()) and role = (select own_role()));
