-- 0015: is the caller's sign-in session still open? Additive only: no rows or policies change.
-- Page renders check the access token's signature locally, which stays valid until the token expires (up to an
-- hour) even after sign-out. Signing out deletes the session in auth.sessions, so the app asks this as well and
-- treats a closed session as signed out, as the earlier getUser() check did.
create or replace function session_live()
returns boolean
language sql stable security definer set search_path = auth, pg_temp as $$
  select exists (
    select 1 from auth.sessions s
    where s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid
      and s.user_id = auth.uid()
      and (s.not_after is null or s.not_after > now())
  )
$$;
revoke all on function session_live() from public, anon;
grant execute on function session_live() to authenticated;
