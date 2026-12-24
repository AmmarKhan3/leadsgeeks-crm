-- 0020: "Send notification" (part 3C). Adds only.
--
-- * broadcasts: one message an admin sent (up to 500 characters), an optional client for the "Open in CRM"
--   button, who it was meant for (a description), and a send key from the browser so a double click or a retry
--   makes one broadcast, not two.
-- * broadcast_recipients: one row per person, with how delivery went: sending, sent (Slack and the bell),
--   not_on_slack (the bell only), failed (Slack failed; the bell is there; "Try again" retries Slack only).
-- Admins only, in the database too: only active admins with two-step passed can read them, and nobody signed in
-- can write them directly. create_broadcast() checks the same rule, keeps only active people, and returns the
-- existing broadcast when the send key was already used. The server records delivery results with its own key.

create table if not exists broadcasts (
  id uuid primary key default gen_random_uuid(),
  send_key text not null unique check (char_length(send_key) between 8 and 100),
  created_by uuid not null references profiles (id),
  message text not null check (char_length(btrim(message)) between 1 and 500),
  account_id uuid references accounts (id) on delete set null,
  audience text not null default '' check (char_length(audience) <= 200),
  created_at timestamptz not null default now()
);
create index if not exists broadcasts_created on broadcasts (created_at desc);

create table if not exists broadcast_recipients (
  broadcast_id uuid not null references broadcasts (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  status text not null default 'sending' check (status in ('sending', 'sent', 'not_on_slack', 'failed')),
  attempts int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (broadcast_id, user_id)
);
create index if not exists broadcast_recipients_user on broadcast_recipients (user_id);

alter table broadcasts enable row level security;
alter table broadcast_recipients enable row level security;
revoke all on broadcasts, broadcast_recipients from public, anon, authenticated;
grant select on broadcasts, broadcast_recipients to authenticated;
drop policy if exists broadcasts_read on broadcasts;
create policy broadcasts_read on broadcasts for select to authenticated using ((select is_admin()) and (select my_role()) is not null);
drop policy if exists broadcast_recipients_read on broadcast_recipients;
create policy broadcast_recipients_read on broadcast_recipients for select to authenticated using ((select is_admin()) and (select my_role()) is not null);

-- Create a broadcast for the given people (only active ones are kept). Returns its id and whether it already
-- existed (same send key): then nothing new is created and the caller must not deliver again.
create or replace function create_broadcast(p_key text, p_message text, p_account uuid, p_audience text, p_users uuid[])
returns table (id uuid, existed boolean, recipients int)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare b uuid; n int;
begin
  if not coalesce(is_admin(), false) or my_role() is null then
    raise exception 'Only admins send notifications' using errcode = '42501';
  end if;
  if p_message is null or char_length(btrim(p_message)) = 0 then raise exception 'Write a message'; end if;
  if char_length(p_message) > 500 then raise exception 'Keep the message to 500 characters'; end if;
  if coalesce(array_length(p_users, 1), 0) = 0 then raise exception 'Pick at least one person'; end if;
  if array_length(p_users, 1) > 1000 then raise exception 'Too many people'; end if;
  select x.id into b from broadcasts x where x.send_key = p_key;
  if b is not null then
    return query select b, true, (select count(*)::int from broadcast_recipients r where r.broadcast_id = b);
    return;
  end if;
  if p_account is not null and not exists (select 1 from accounts a where a.id = p_account) then
    raise exception 'That client does not exist';
  end if;
  insert into broadcasts (send_key, created_by, message, account_id, audience)
    values (p_key, auth.uid(), btrim(p_message), p_account, left(coalesce(p_audience, ''), 200))
    on conflict (send_key) do nothing
    returning broadcasts.id into b;
  if b is null then -- a second click won the race by a moment
    select x.id into b from broadcasts x where x.send_key = p_key;
    return query select b, true, (select count(*)::int from broadcast_recipients r where r.broadcast_id = b);
    return;
  end if;
  insert into broadcast_recipients (broadcast_id, user_id)
    select b, p.id from profiles p where p.id = any (p_users) and p.active;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'None of those people are active'; end if;
  return query select b, false, n;
end $$;
revoke all on function create_broadcast(text, text, uuid, text, uuid[]) from public, anon;
grant execute on function create_broadcast(text, text, uuid, text, uuid[]) to authenticated;
