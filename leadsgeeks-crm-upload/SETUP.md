# Going live: what to create, in order

Do these in order. Never paste a key or password into chat; every secret goes into Vercel's environment variables (Project → Settings → Environment Variables).

## 1. GitHub (code home) — done

The code lives in the private repository `AmmarKhan3/leadsgeeks-crm`. The app itself sits in the `leadsgeeks-crm-upload` folder of that repository (remember this folder name for step 4). Changes are made and pushed from Claude cloud sessions; nothing needs to be installed on your Mac.

## 2. Supabase (database, logins, report files)

Already done through the Supabase connection: the project `leadsgeeks-crm` exists (US East) and every migration in `supabase/migrations` has been applied, so every table, permission rule and the private `reports` bucket are in place. Staff sign in with their **work email** (a username is optional). An admin adds them on the Team page; they get an invitation email, choose their own password, and reset it themselves with **Forgot password?** (see `supabase/README.md`).

Still to do in the Supabase dashboard (https://supabase.com/dashboard, project `leadsgeeks-crm`):

1. Authentication → Sign In / Providers → Email: turn **off** "Allow new users to sign up". Save.
2. Authentication → Users → Add user → Send invitation → your own email. Open the email and set a password. You are now the admin.
3. Project Settings → API Keys: you will copy the `anon` (public) key and the `service_role` (secret) key into Vercel in step 4. The project URL is `https://jhsjmlpsylqusxhbiohi.supabase.co`.

## 3. Encryption key for stored client logins

You need 32 random bytes encoded as base64 (a string of 44 characters ending in `=`). No Terminal needed: in the Supabase SQL Editor run this and copy the single value it returns:

```sql
select encode(gen_random_bytes(32), 'base64');
```

Copy the output into a password manager first, then paste it into Vercel as `VAULT_ENCRYPTION_KEY` (Vercel cannot show it again). If it is lost, every saved client password becomes unreadable. Until it is set, saving logins is switched off with the message "Saving logins is not switched on yet." (The older `LOGIN_ENCRYPTION_KEY` is no longer used.)

## 4. Vercel (hosting) — done

Live at https://crm.leadsgeeks.ai (the old https://leadsgeeks-crm.vercel.app still works) on the LeadsGeeks Vercel account (Pro plan). The project builds from the `leadsgeeks-crm-upload` folder of the GitHub repository and redeploys automatically on every push to `main`.

Environment variables are set in Vercel → Project → Settings → Environment Variables. The Supabase integration manages the Supabase URL and keys; `VAULT_ENCRYPTION_KEY` and `NEXT_PUBLIC_APP_URL` are added by hand. Supabase → Authentication → URL Configuration: Site URL `https://crm.leadsgeeks.ai`, redirect URL `https://crm.leadsgeeks.ai/**`. The `team-admin` Edge Function uses its `APP_URL` secret (falls back to `https://crm.leadsgeeks.ai`).

## 5. Custom domain — done (Dec 17, 2026)

Vercel → Project → Settings → Domains → add `crm.leadsgeeks.ai`, then add the CNAME it shows at your DNS provider. Update `NEXT_PUBLIC_APP_URL` and the Supabase Site URL to the new address.

## 5a. Email templates (invitation, password reset, email change) — needs you

The branded HTML is in `supabase/templates/` and below. Supabase → **Authentication** → **Emails** (Email Templates). For each box: set the subject, replace the whole message body with the HTML, **Save**. `{{ .SiteURL }}` is the Site URL (`https://crm.leadsgeeks.ai`). Each link opens a CRM page with a **Continue** button, so email security scanners that open links can't use the link up.

**Invite user** (subject: `You're invited to LeadsGeeks CRM`). This is the "set your password" welcome a new person gets when you add them:

```html
<!doctype html><html><body style="margin:0;padding:0;background:#f4f4f2;font-family:Helvetica,Arial,sans-serif;color:#131313">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f2;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td style="background:#131313;padding:18px 28px;color:#f8f9fa;font-size:18px;font-weight:bold">Leads<span style="color:#FF5F1F">Geeks</span> <span style="font-weight:normal;color:#b9b9b9;font-size:14px">CRM</span></td></tr>
<tr><td style="height:4px;background:#FF5F1F;line-height:4px;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#131313">Welcome to LeadsGeeks CRM</h1>
<p style="margin:0 0 14px;font-size:15px;line-height:1.55">You've been given a login to the LeadsGeeks CRM, where the team keeps every client, their access, reports and billing in one place.</p>
<p style="margin:0 0 14px;font-size:15px;line-height:1.55">Click below to choose your password. Next you'll set up two-step verification with Google Authenticator (free on the App Store and Google Play), so have your phone ready.</p>
<p style="margin:24px 0"><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite" style="display:inline-block;background:#FF5F1F;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:6px">Set your password</a></p>
<p style="margin:0 0 14px;font-size:15px;line-height:1.55">The link works once. If it has expired, go to <a href="{{ .SiteURL }}" style="color:#FF5F1F">crm.leadsgeeks.ai</a> and click <b>Forgot password?</b></p>
<p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:#777">Button not working? Copy this address into your browser:<br><span style="word-break:break-all">{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite</span></p>
</td></tr>
<tr><td style="padding:16px 28px;background:#fafafa;color:#777;font-size:12px;line-height:1.5">LeadsGeeks internal CRM · <a href="{{ .SiteURL }}" style="color:#777">crm.leadsgeeks.ai</a></td></tr>
</table></td></tr></table></body></html>
```

**Reset password**. This box does double duty: for someone who was invited but whose login was already confirmed (for example Ammar Khan, whose email an admin set), **Resend invitation** sends this email worded as the invitation. The CRM marks those people with a wording-only flag (`crm_invite`) and removes it when they choose a password, so everyone who has signed in before gets the ordinary reset email. The link is the same kind in both cases. Paste this into **Subject** exactly as is (the braces are Supabase's template syntax):

```
{{ if .Data.crm_invite }}You're invited to LeadsGeeks CRM{{ else }}Reset your LeadsGeeks CRM password{{ end }}
```

and this as the message body:

```html
<!doctype html><html><body style="margin:0;padding:0;background:#f4f4f2;font-family:Helvetica,Arial,sans-serif;color:#131313">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f2;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td style="background:#131313;padding:18px 28px;color:#f8f9fa;font-size:18px;font-weight:bold">Leads<span style="color:#FF5F1F">Geeks</span> <span style="font-weight:normal;color:#b9b9b9;font-size:14px">CRM</span></td></tr>
<tr><td style="height:4px;background:#FF5F1F;line-height:4px;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#131313">{{ if .Data.crm_invite }}Welcome to LeadsGeeks CRM{{ else }}Reset your LeadsGeeks CRM password{{ end }}</h1>
{{ if .Data.crm_invite }}<p style="margin:0 0 14px;font-size:15px;line-height:1.55">You've been given a login to the LeadsGeeks CRM, where the team keeps every client, their access, reports and billing in one place.</p>
<p style="margin:0 0 14px;font-size:15px;line-height:1.55">Click below to choose your password. Next you'll set up two-step verification with Google Authenticator (free on the App Store and Google Play), so have your phone ready.</p>{{ else }}<p style="margin:0 0 14px;font-size:15px;line-height:1.55">Click the link below to choose a new password. It works once, and only the newest reset email works.</p>{{ end }}
<p style="margin:24px 0"><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery{{ if .Data.crm_invite }}&welcome=1{{ end }}" style="display:inline-block;background:#FF5F1F;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:6px">{{ if .Data.crm_invite }}Set your password{{ else }}Choose a new password{{ end }}</a></p>
{{ if .Data.crm_invite }}<p style="margin:0 0 14px;font-size:15px;line-height:1.55">The link works once. If it has expired, go to <a href="{{ .SiteURL }}" style="color:#FF5F1F">crm.leadsgeeks.ai</a> and click <b>Forgot password?</b></p>{{ else }}<p style="margin:0 0 14px;font-size:15px;line-height:1.55">If you didn't ask for this, ignore this email.</p>{{ end }}
<p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:#777">Button not working? Copy this address into your browser:<br><span style="word-break:break-all">{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery{{ if .Data.crm_invite }}&welcome=1{{ end }}</span></p>
</td></tr>
<tr><td style="padding:16px 28px;background:#fafafa;color:#777;font-size:12px;line-height:1.5">LeadsGeeks internal CRM · <a href="{{ .SiteURL }}" style="color:#777">crm.leadsgeeks.ai</a></td></tr>
</table></td></tr></table></body></html>
```

**Change email address** (subject: `Confirm your new LeadsGeeks CRM email`). Only used if someone changes their own email; when an admin changes it on the Team page it takes effect at once and no email is sent:

```html
<!doctype html><html><body style="margin:0;padding:0;background:#f4f4f2;font-family:Helvetica,Arial,sans-serif;color:#131313">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f2;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td style="background:#131313;padding:18px 28px;color:#f8f9fa;font-size:18px;font-weight:bold">Leads<span style="color:#FF5F1F">Geeks</span> <span style="font-weight:normal;color:#b9b9b9;font-size:14px">CRM</span></td></tr>
<tr><td style="height:4px;background:#FF5F1F;line-height:4px;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#131313">Confirm your new email address</h1>
<p style="margin:0 0 14px;font-size:15px;line-height:1.55">Someone asked to change the email of your LeadsGeeks CRM login from {{ .Email }} to <b>{{ .NewEmail }}</b>.</p>
<p style="margin:24px 0"><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email_change" style="display:inline-block;background:#FF5F1F;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:6px">Confirm the new address</a></p>
<p style="margin:0 0 14px;font-size:15px;line-height:1.55">If this wasn't you, don't click, and tell an admin.</p>
<p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:#777">Button not working? Copy this address into your browser:<br><span style="word-break:break-all">{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email_change</span></p>
</td></tr>
<tr><td style="padding:16px 28px;background:#fafafa;color:#777;font-size:12px;line-height:1.5">LeadsGeeks internal CRM · <a href="{{ .SiteURL }}" style="color:#777">crm.leadsgeeks.ai</a></td></tr>
</table></td></tr></table></body></html>
```

## 6. Slack private messages (CRM bot) — needs you

Each person gets their own notifications as a private Slack message from a "LeadsGeeks CRM" bot, with an **Open in CRM** button to the exact account: being @tagged in a note, a request assigned to them or done, being put on an account (CS owner, team lead, backend, sales rep), new accounts and approvals, the monthly report, and overdue payments (no amounts, never client passwords). The same notifications always show in the CRM's inbox. People choose which groups they get under Settings → Notifications.

1. https://api.slack.com/apps → **Create New App** → **From a manifest** → pick the LeadsGeeks workspace → paste this (YAML) → **Create**:

```yaml
display_information:
  name: LeadsGeeks CRM
  description: Private notifications from crm.leadsgeeks.ai
  background_color: "#131313"
features:
  bot_user:
    display_name: LeadsGeeks CRM
    always_online: true
oauth_config:
  scopes:
    bot:
      - chat:write
      - im:write
      - users:read
      - users:read.email
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

2. In the app: **Install to Workspace** → **Allow**. Then **OAuth & Permissions** → copy the **Bot User OAuth Token** (starts with `xoxb-`). Don't paste it into chat.
3. Vercel → project `leadsgeeks-crm` → Settings → Environment Variables → add `SLACK_BOT_TOKEN` = that token (Production, Sensitive) → Save → Redeploy.

People are matched to Slack by their CRM email the first time they have a notification. If someone's Slack email is different: Team → pencil next to them → **Slack member ID** → **Find by email**, or paste their member ID (Slack → their profile → ⋯ → **Copy member ID**).

Shared channel "crm": create a channel named `crm` in Slack, invite the CRM board app to it (`/invite @<app name>` in the channel; the app needs the `chat:write` scope it already has), then open the channel's name → About, copy the Channel ID (starts with C) and paste it in CRM → Settings → Slack → Channel id. Until it is set nothing is posted. Admins switch each kind of post on or off there. Posts never include passwords, usernames, amounts, billing, note or request text, or private notes.

Old company webhook (optional): `SLACK_WEBHOOK_URL` still posts "new account created", but only while the shared channel is not posting new accounts, so nothing is posted twice.

## 6a. Daily reminders — needs you (1 variable, then a switch)

Monday to Friday, each person gets one message (bell, and Slack when they are on it) with what they need to do that day: reports to upload, named by their due date (4 days before, 1 day before, on the report day, then each working day while late), a late report (the team lead and CS owner hear once), and access waiting on the client for 3 or more days (CS owner). Admins also get a summary on Mondays. Nothing to do means no message. Default time: 10:00 am US Central (the company's time) for everyone, backend included; each person can change theirs in Settings → Notifications (US Central, US Eastern or Pakistan time). Dates and times in the CRM are US Central.

Vercel runs `/api/cron/reminders` every hour (the Pro plan allows that); a person gets their message on the first run at or after their time. To switch it on: Vercel → Environment Variables → add `CRON_SECRET` = any long random text (32+ characters from your password manager's generator), Production → Save → Redeploy. Then in the CRM: Admin → Reminders → turn on "Send daily reminders" and Save. The same page previews who would get what today, without sending anything.

Payment reminders are off and stay off, even with `CRON_SECRET` set: their schedule was removed and their route sends nothing.

## 7. Import your clients

In the CRM go to Admin → Import → **Download template**. The spreadsheet is generated by the CRM itself, so its dropdowns (services, platforms, checklist items, your team's names) always match the app. Fill in one row per client (team names must match the people you added), then upload it on the same page. Use a freshly downloaded template rather than an old copy.

## 8. Two-step verification (required for everyone) — mostly done

Done for you: everyone must now enter a code from Google Authenticator after their password. The first time each person signs in, the CRM shows a QR code to scan, then gives them 8 backup codes to save. The database itself refuses to show any data to a session that has not passed this step, so it can't be skipped by going around the screens. The secret it needs (`MFA_TRUST_SECRET`) is already set in Vercel; don't change or delete it.

What you do:

1. **Sign in yourself first** at https://crm.leadsgeeks.ai. Have your phone ready with Google Authenticator installed (free, App Store or Google Play). Scan the QR code, type the 6-digit code, then **save your 8 backup codes** in your password manager. These are how you get in if you lose your phone.
2. **Tell the team** before they next sign in: install Google Authenticator, and save their backup codes when shown.
3. **If someone loses their phone and their backup codes:** Team → click the pencil next to them → **Reset**. They set it up again at their next sign-in. (If *you* are locked out and no other admin exists, ask Claude to reset you from the database.)

## 9. Email through Resend (invitations, password resets, welcome email, sign-in codes) — needs you

Supabase's built-in email sends only a few messages an hour and from a Supabase address, so all CRM email goes through Resend from `crm@leadsgeeks.ai`. Your website and your Fastmail mailboxes are not affected: Resend only adds its own records (on a `send.` / `resend._domainkey` name).

1. Create an account at https://resend.com (your work email).
2. Resend → **Domains** → **Add domain** → `leadsgeeks.ai` (region US East). Resend shows 3–4 DNS records (an MX and a TXT on `send.leadsgeeks.ai`, a TXT on `resend._domainkey`, maybe a DMARC TXT).
3. Netlify → **Domains** → `leadsgeeks.ai` → **DNS settings** → **Add new record** for each one Resend shows, exactly as shown. Add them; don't edit or delete any existing record (your website and the Fastmail MX/SPF/DKIM records stay as they are). If Resend suggests a DMARC record and one already exists, skip it.
4. Back in Resend → **Verify DNS records**. It can take up to an hour.
5. Resend → **API Keys** → **Create API key** (permission: Sending access, domain leadsgeeks.ai) → copy it. Don't paste it into chat.
6. **The app's own emails** (welcome email, sign-in codes): Vercel → Environment Variables → add `RESEND_API_KEY` = the key (Production, Sensitive). Optional: `CRM_EMAIL_FROM` if you want another sender than `LeadsGeeks CRM <crm@leadsgeeks.ai>` (its domain must be verified in Resend). Save → Redeploy.
7. **Supabase's emails** (invitations, password resets): Supabase → **Authentication** → **Emails** → **SMTP Settings** → turn on **Custom SMTP**: Sender email `crm@leadsgeeks.ai`, Sender name `LeadsGeeks CRM`, Host `smtp.resend.com`, Port `465`, Username `resend`, Password = the same Resend API key. Save.
8. Supabase → **Authentication** → **Rate Limits** → "Rate limit for sending emails": set it to 60 per hour (enough to invite the whole team at once).
9. Paste the email templates (section 5a).

Without `RESEND_API_KEY`, invitations and resets still go out through Supabase's own mailer (slowly, from a Supabase address); the welcome email and emailed sign-in codes are simply skipped.

## 10. Supabase plan — done

The Supabase organization is on Pro, so the database never pauses.

## 11. Adding the team

Once sections 5a, 6, 6a and 9 are done: Team → **Add member** → name, **work email**, optional username, department, role → **Send invitation**. They get the "Welcome to LeadsGeeks CRM" invitation, choose a password, set up Google Authenticator and save their backup codes; the CRM then emails them a short welcome with what their role can do. If the email doesn't arrive: **Resend invitation** on their row, or **New sign-in link** to send privately.

For someone who has never signed in (Ammar Khan included), **Resend invitation** always sends the invitation ("You're invited to LeadsGeeks CRM"), never a password-reset email.
