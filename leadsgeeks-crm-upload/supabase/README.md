# Database setup

The schema lives in `migrations/` and is applied to the Supabase project in order. `0001_init.sql` creates every table, the row level security policies and the private `reports` bucket; `0002_hardening.sql` locks down the helper functions and makes the first profile ever created an admin. `0003_new_services_checklist.sql` adds checklist rows for the n8n / AI chat bot / AI receptionist / LeadsGeeks CMS items to existing accounts. `0004_two_step_verification.sql` adds `mfa_ok()` and requires it in every row level security path, so nothing is readable until a session has passed two-step verification. `0005_security_fixes.sql` fixes the findings of the Dec 17, 2026 security test (deactivated people read nothing, people cannot change their own role or active flag, approval and team assignment are enforced by triggers, notifications are written by the server only, note and change-log forgery blocked). `0006_usernames.sql` adds `profiles.username` and `profiles.department` for username logins. `0007_team_admin_tokens.sql` adds one-time tokens for the owner's team admin agent (see `functions/team-admin`).

For the live project these migrations have already been applied. Any future schema change goes in a new numbered file here and is applied to the project the same way (Supabase MCP `apply_migration` or the SQL Editor), so this folder stays the source of truth.

Dashboard settings that are not SQL (see `../SETUP.md` section 2 and 4):

- Authentication → Providers → Email: "Allow new users to sign up" **off**. Admins add people from the CRM's Team page (or the team admin agent does). Even if sign-ups were on, a self-made login starts deactivated.
- Authentication → URL configuration: Site URL = the app URL; add `<app-url>/**` to the redirect list. Reset password email template: see `../SETUP.md` 5a.
- Project Settings → API Keys: project URL, `anon` key and `service_role` key go into the app's environment variables (see `../.env.example`).

## Username logins

Staff sign in with a username (`first.last`). Their Supabase login email is `<username>@users.leadsgeeks.internal`, which never receives mail, so they get a one-time sign-in link from an admin (Team page → Add member / New sign-in link) instead of password-reset emails. Role, username and department are copied into `profiles` from the user's `app_metadata`, which only the server can set.

## Team admin agent (`functions/team-admin`)

Edge Function deployed with JWT checking off; it authenticates with a one-time token instead. To use it (as the database owner, e.g. the Supabase connector):

1. `select public.mint_team_admin_token();` returns a token valid once, for 5 minutes.
2. `POST https://<project-ref>.supabase.co/functions/v1/team-admin` with header `x-team-admin-token: <token>` and JSON body `{ "action": ..., "username": ..., "name"?, "role"?, "department"? }`.

Actions: `create` (needs name, role, department; returns `link`), `update`, `deactivate`, `reactivate`, `password_link` (returns `link`), `reset_2fa`, `delete` (refused while the person is linked to accounts, notes or reports). Roles: admin, lead, cs, backend, sales. Departments: Leadership, Customer Success, Sales, Backend, Development. Answers: 200 done, 400 bad request, 401 bad or used token, 404 no such username, 409 refused (with the reason). Links are returned once and never stored; every change is written to `security_log` as `team admin agent: <action> <username>`.
