-- LeadsGeeks CRM · staff sign in with a username instead of an email address
--
-- A username login is an ordinary Supabase user whose email is <username>@users.leadsgeeks.internal.
-- That address never receives mail: admins hand out one-time sign-in links instead.
-- Email logins (the owner's) keep working unchanged; their username stays empty.
--
-- Role, username and department are read from app_metadata, which only the server (service role) can set.
-- user_metadata is editable by the user, so trusting it would let anyone who manages to sign up pick
-- their own role. A user created without app_metadata (for example a self sign-up, if sign-ups were ever
-- switched on) starts deactivated, except the very first profile, which becomes the admin.

alter table profiles add column if not exists username text;
alter table profiles add column if not exists department text;

alter table profiles add constraint profiles_username_key unique (username);
alter table profiles add constraint profiles_username_format
  check (username is null or (username ~ '^[a-z0-9]+(\.[a-z0-9]+)*$' and length(username) between 2 and 40));
alter table profiles add constraint profiles_department_check
  check (department is null or department in ('Leadership', 'Customer Success', 'Sales', 'Backend', 'Development'));

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  app jsonb := coalesce(new.raw_app_meta_data, '{}'::jsonb);
  usr jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  first_profile boolean := not exists (select 1 from profiles);
  by_admin boolean := app ? 'role';
begin
  insert into profiles (id, name, email, role, active, username, department)
  values (
    new.id,
    coalesce(nullif(app ->> 'name', ''), nullif(usr ->> 'name', ''), split_part(new.email, '@', 1)),
    new.email,
    case
      when first_profile then 'admin'::user_role
      else coalesce((app ->> 'role')::user_role, 'cs')
    end,
    first_profile or by_admin,
    nullif(lower(app ->> 'username'), ''),
    nullif(app ->> 'department', '')
  )
  on conflict (id) do nothing;
  return new;
end $$;
revoke execute on function handle_new_user() from public, anon, authenticated;
