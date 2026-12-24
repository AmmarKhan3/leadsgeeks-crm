# LeadsGeeks CRM

Internal CRM for the customer success and backend teams: client accounts, access checklist with a built-in login vault, monthly reports, month-to-month billing, notes and requests, change log. Role-based (Admin, Team Lead, Customer Success, Backend, Sales).

Stack: Next.js (App Router, server actions) · Supabase (Postgres with row level security, Auth, Storage) · Tailwind · Vercel.

This folder (`leadsgeeks-crm-upload`) is the root of the app. Run every command from inside it, and set Vercel's **Root Directory** to `leadsgeeks-crm-upload` when importing the repository.

## Run locally

```bash
cd leadsgeeks-crm-upload
npm install
cp .env.example .env.local   # fill in the Supabase keys and an encryption key
npm run dev
```

## First-time setup

1. **Supabase**: follow `SETUP.md` section 2 (run the migration, turn off public sign-ups, invite the first admin).
2. **Encryption key** for stored client logins: `openssl rand -base64 32` → `VAULT_ENCRYPTION_KEY`. Keep a copy in a password manager first; without it saved passwords cannot be read.
3. **Vercel**: import this GitHub repository with Root Directory set to `leadsgeeks-crm-upload`, add every variable from `.env.example`, deploy. Set `NEXT_PUBLIC_APP_URL` to the deployed URL and add `<url>/**` to Supabase's redirect list (see SETUP.md 5a for the reset-password email template).

## How permissions work

Every table has row level security policies (see `supabase/migrations/0001_init.sql`). The screens hide what a role cannot do, but the database is what enforces it:

- Admin and Team Lead see every account. CS, Backend and Sales see only accounts they are on.
- Billing tables are readable only by admins and the account's CS owner.
- Only an admin can make someone other than an active Customer Success person the CS owner (or anyone but Sales the sales rep), so a team lead cannot give themselves billing access (`accounts_guard`, migration 0008).
- Client logins (`vault_logins`, migration 0016): admins, the client's team lead and its assigned backend people open them; the CS owner sees names and usernames and opens passwords only for one hour after an admin approves a request (`login_requests`); sales and people not on the client see nothing. Passwords and notes are AES-256-GCM ciphertext in `vault_secrets`, which no signed-in user can read directly; the only way in is `vault_reveal()`, which checks the rule and writes `login_reveals` in the same call. The old `checklist_logins` table is unused and empty.
- Private notes are visible only to their author.

## Folder map

- `src/app/(app)/…` signed-in screens (dashboard, accounts, account page with tabs, new account, team, settings, import, inbox)
- `src/app/login`, `src/app/reset-password`, `src/app/auth/callback` sign-in flow
- `src/proxy.ts` session refresh and redirect to login
- `src/lib/constants.ts` industries, statuses, services, checklist groups (mirrors the approved prototype)
- `src/lib/crypto.ts` login encryption
- `supabase/migrations` database schema and policies
