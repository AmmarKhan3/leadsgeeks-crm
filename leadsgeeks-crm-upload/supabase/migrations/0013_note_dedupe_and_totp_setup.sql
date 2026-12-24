-- 0013: stop double-saved notes, and let two-step setup keep the same QR code across reloads and retries.
-- Additive only: no existing rows are changed or deleted, and no read/write policy changes.

-- 1) Notes: the same text by the same person on the same account (same kind, same private/team view) within
--    10 seconds is a double submit, not a new note. The insert is skipped (0 rows), so the app can tell and
--    sends no second notification. The advisory lock makes requests that arrive at the same moment queue up,
--    so they cannot all pass the check together.
create or replace function notes_dedupe() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('note:' || new.author::text || ':' || new.account_id::text, 0));
  if exists (
    select 1 from notes n
    where n.account_id = new.account_id and n.author = new.author and n.body = new.body
      and n.kind = new.kind and n.is_private = new.is_private
      and n.created_at > now() - interval '10 seconds'
  ) then
    return null;
  end if;
  return new;
end $$;
revoke all on function notes_dedupe() from public, anon, authenticated;

drop trigger if exists notes_dedupe on notes;
create trigger notes_dedupe before insert on notes for each row execute function notes_dedupe();

-- 2) Two-step setup: the setup page reuses a person's unfinished authenticator instead of making a new one on
--    every visit. It needs that factor's key to draw the same QR code again. Only the server (service role)
--    may call this; signed-in users and the public cannot. Verified factors are never returned.
create or replace function pending_totp(p_user uuid)
returns table (factor_id uuid, secret text, created_at timestamptz)
language sql stable security definer set search_path = auth, pg_temp as $$
  select f.id, f.secret, f.created_at from auth.mfa_factors f
  where f.user_id = p_user and f.factor_type = 'totp' and f.status = 'unverified'
  order by f.created_at desc
  limit 1
$$;
revoke all on function pending_totp(uuid) from public, anon, authenticated;
grant execute on function pending_totp(uuid) to service_role;
