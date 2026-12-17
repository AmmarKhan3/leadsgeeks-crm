-- LeadsGeeks CRM · email logins, welcome email, Slack direct messages
--
--   1. profiles.slack_user_id     the person's Slack member id (U…/W…), found with users.lookupByEmail on first
--                                 need and cached, or set / cleared by an admin on the Team page.
--      profiles.slack_checked_at  when a lookup last found nobody, so the app does not ask Slack again every time.
--      profiles.welcomed_at       when the one-time "Welcome to LeadsGeeks CRM" email went out.
--      profiles.notify_prefs      the person's own Slack settings: "slack" (master switch) and the four groups
--                                 tags, assignments, approvals, reports. A missing key means on.
--   2. profiles_guard: people may now change their own name AND notify_prefs (nothing else, as before).
--   3. payment_reminders: one row per account per billing cycle, so the daily overdue job reminds once.
--      Server-only (row level security on, no policies).
--   4. A login's email change (by an admin, or confirmed by the person) is copied to profiles.email.

-- ---------------------------------------------------------------- 1
alter table profiles add column if not exists slack_user_id text;
alter table profiles add column if not exists slack_checked_at timestamptz;
alter table profiles add column if not exists welcomed_at timestamptz;
alter table profiles add column if not exists notify_prefs jsonb not null default '{}'::jsonb;

alter table profiles drop constraint if exists profiles_slack_user_id_format;
alter table profiles add constraint profiles_slack_user_id_format
  check (slack_user_id is null or slack_user_id ~ '^[UW][A-Z0-9]{2,20}$');
alter table profiles drop constraint if exists profiles_notify_prefs_object;
alter table profiles add constraint profiles_notify_prefs_object check (jsonb_typeof(notify_prefs) = 'object');

-- ---------------------------------------------------------------- 2
create or replace function profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'authenticated' or is_admin() then
    return new;
  end if;
  -- everything except the name and the person's own notification settings must stay as it is
  if (to_jsonb(new) - 'name' - 'notify_prefs') is distinct from (to_jsonb(old) - 'name' - 'notify_prefs') then
    raise exception 'Only an admin can change that' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function profiles_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------- 3
create table if not exists payment_reminders (
  account_id uuid not null references accounts (id) on delete cascade,
  cycle date not null,               -- first day of the billing month
  sent_at timestamptz not null default now(),
  primary key (account_id, cycle)
);
alter table payment_reminders enable row level security;

-- ---------------------------------------------------------------- 4
create or replace function handle_user_email_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is distinct from old.email and new.email is not null then
    update profiles set email = lower(new.email) where id = new.id;
  end if;
  return new;
end $$;
revoke execute on function handle_user_email_change() from public, anon, authenticated;
drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row execute function handle_user_email_change();
