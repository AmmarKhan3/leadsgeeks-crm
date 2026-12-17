# Database setup

The schema lives in `migrations/` and is applied to the Supabase project in order. `0001_init.sql` creates every table, the row level security policies and the private `reports` bucket; `0002_hardening.sql` locks down the helper functions and makes the first profile ever created an admin. `0003_new_services_checklist.sql` adds checklist rows for the n8n / AI chat bot / AI receptionist / LeadsGeeks CMS items to existing accounts. `0004_two_step_verification.sql` adds `mfa_ok()` and requires it in every row level security path, so nothing is readable until a session has passed two-step verification. `0005_security_fixes.sql` fixes the findings of the Dec 17, 2026 security test (deactivated people read nothing, people cannot change their own role or active flag, approval and team assignment are enforced by triggers, notifications are written by the server only, note and change-log forgery blocked). `0006_usernames.sql` adds `profiles.username` and `profiles.department` for username logins. `0007_team_admin_tokens.sql` adds one-time tokens for the owner's team admin agent (see `functions/team-admin`). `0008` repairs owner roles. `0009_email_logins_slack.sql` adds `profiles.slack_user_id`, `slack_checked_at`, `welcomed_at` and `notify_prefs` (people may change their own `notify_prefs`), the server-only `payment_reminders` table (one overdue reminder per account per billing month), and copies a login's email change into `profiles.email`.

For the live project these migrations have already been applied. Any future schema change goes in a new numbered file here and is applied to the project the same way (Supabase MCP `apply_migration` or the SQL Editor), so this folder stays the source of truth.

Dashboard settings that are not SQL (see `../SETUP.md` section 2 and 4):

- Authentication → Providers → Email: "Allow new users to sign up" **off**. Admins add people from the CRM's Team page (or the team admin agent does). Even if sign-ups were on, a self-made login starts deactivated.
- Authentication → URL configuration: Site URL = the app URL; add `<app-url>/**` to the redirect list. Email templates (Invite user, Reset password, Change email address; subjects in `*.subject.txt`): `templates/` and `../SETUP.md` 5a. The Reset password template reads `{{ .Data.crm_invite }}` (a wording-only user_metadata flag) to word the email as the invitation for people who never chose a password. Custom SMTP through Resend: `../SETUP.md` 9.
- Project Settings → API Keys: project URL, `anon` key and `service_role` key go into the app's environment variables (see `../.env.example`).

## Staff logins (email)

Staff sign in with their work email; `profiles.username` is an optional alias that the login form also accepts. Admins add people on the Team page: the app calls `auth.admin.inviteUserByEmail`, then writes the profile (role, name, department, active) with the service role. The invitation link goes to `/auth/confirm?token_hash=…&type=invite` → Continue → choose a password → two-step setup. People reset their own password with **Forgot password?** (`type=recovery`). Role, username and department are also copied into the user's `app_metadata`, which only the server can set. Old username-only logins used `<username>@users.leadsgeeks.internal` (never receives mail); an admin gives them a real email on the Team page (or the agent's `update`).

## Team admin agent (`functions/team-admin`)

Edge Function deployed with JWT checking off; it authenticates with a one-time token instead. To use it (as the database owner, e.g. the Supabase connector):

1. `select public.mint_team_admin_token();` returns a token valid once, for 5 minutes.
2. `POST https://<project-ref>.supabase.co/functions/v1/team-admin` with header `x-team-admin-token: <token>` and JSON body `{ "action": ..., "email"?: ..., "username"?: ..., "name"?, "role"?, "department"? }`. The person is found by `username` if given, else by `email`.

Actions: `create` (needs email, name, role, department; username optional; emails the invitation, returns `invited`), `update` (name, role, department; with `username` + `email`, changes their email, confirmed at once), `resend_invite`, `deactivate`, `reactivate`, `password_link` (returns `link`), `reset_2fa`, `delete` (refused while the person is linked to accounts, notes or reports). Roles: admin, lead, cs, backend, sales. Departments: Leadership, Customer Success, Sales, Backend, Development. Answers: 200 done, 400 bad request, 401 bad or used token, 404 no such person, 409 refused (with the reason). Links are returned once and never stored; every change is written to `security_log` as `team admin agent: <action> <username or email>`.
