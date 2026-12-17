// team-admin · lets the owner's Claude agent (crm-team-admin) manage staff logins without the service-role key.
//
// The agent runs, through the Supabase connector (as the database owner):
//     select public.mint_team_admin_token();
// and calls this function within 5 minutes with that token in the header  x-team-admin-token.
// Each token works once. Body (JSON):  { action, email?, username?, name?, role?, department? }
//
// The person is found by `username` if given, else by `email`.
//
//   create         email, name, role, department required; username optional. Supabase emails them an invitation
//                  to set their password  -> { invited: email }
//   update         any of name, role, department; and `email` (with `username` to find them) changes the address
//                  they sign in with (confirmed at once, no email sent)
//   resend_invite  email the invitation again (worded as the invitation for anyone who never signed in or never
//                  chose a password; the ordinary reset email for someone who has signed in before)  -> { sent }
//   deactivate     switch the login off (they keep nothing: the database stops serving them at once)
//   reactivate     switch it back on
//   password_link  -> { link }  one-time link to forward privately (they can also use "Forgot password?")
//   reset_2fa      remove their authenticator and backup codes; they set it up again at next sign-in
//   delete         only when they own no accounts, notes or reports (otherwise deactivate)
//
// The function never leaves the CRM without an active admin who has two-step verification set up (while no
// admin has set it up yet, it only refuses to remove, deactivate or demote the last active admin).
// Every change is written to security_log as "team admin agent: <action> <username or email>". Links are never stored.
import { createClient } from "npm:@supabase/supabase-js@2";

const APP_URL = (Deno.env.get("APP_URL") ?? "https://crm.leadsgeeks.ai").replace(/\/+$/, "");
const DOMAIN = "users.leadsgeeks.internal"; // old username-only logins; new logins use real emails
const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;
const ROLES = ["admin", "lead", "cs", "backend", "sales"];
const DEPARTMENTS = ["Leadership", "Customer Success", "Sales", "Backend", "Development"];
const ACTIONS = ["create", "update", "resend_invite", "deactivate", "reactivate", "password_link", "reset_2fa", "delete"];
const USERNAME_RE = /^[a-z0-9]+(\.[a-z0-9]+)*$/;
// Display-only user_metadata flag: while set, the "Reset password" email reads as the invitation (see
// supabase/templates). Wording only, never access. Set on invite, cleared by the app when they choose a password.
const INVITE_FLAG = "crm_invite";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type Profile = { id: string; name: string; email: string; role: string; active: boolean; username: string | null; department: string | null };

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function sha256hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Marks the token used in one UPDATE (only if unexpired and unused), so it can never be used twice. */
async function useToken(token: string) {
  if (!/^[0-9a-f]{64}$/.test(token)) return false;
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("team_admin_tokens")
    .update({ used_at: now })
    .eq("token_hash", await sha256hex(token))
    .is("used_at", null)
    .gt("expires_at", now)
    .select("token_hash");
  return !error && (data?.length ?? 0) === 1;
}

async function signInLink(email: string) {
  const { data, error } = await admin.auth.admin.generateLink({
    type: "recovery",
    email,
    options: { redirectTo: `${APP_URL}/auth/callback?next=/reset-password` },
  });
  const hashed = data?.properties?.hashed_token;
  if (error || !hashed) throw new Error(error?.message ?? "could not make a sign-in link");
  return `${APP_URL}/auth/confirm?token_hash=${encodeURIComponent(hashed)}&type=recovery`;
}

async function hasTotp(userId: string) {
  const { data } = await admin.auth.admin.mfa.listFactors({ userId });
  return (data?.factors ?? []).some((f) => f.factor_type === "totp" && f.status === "verified");
}

/** null when allowed, else why not. */
async function lastAdminCheck(target: Profile, change: { removesAdmin: boolean; removesFactor: boolean }) {
  const { data } = await admin.from("profiles").select("id").eq("role", "admin").eq("active", true);
  const active = (data ?? []).map((r) => r.id as string);
  const secured: string[] = [];
  for (const id of active) if (await hasTotp(id)) secured.push(id);
  const afterActive = change.removesAdmin ? active.filter((id) => id !== target.id) : active;
  const afterSecured = change.removesAdmin || change.removesFactor ? secured.filter((id) => id !== target.id) : secured;
  if (secured.length > 0 && afterSecured.length === 0) {
    return "Refused: this would leave no active admin with two-step verification set up. Secure another admin first.";
  }
  if (afterActive.length === 0) return "Refused: this would leave the CRM with no active admin. Make someone else an admin first.";
  return null;
}

async function log(userId: string | null, action: string, username: string) {
  await admin.from("security_log").insert({ user_id: userId, by: null, text: `team admin agent: ${action} ${username}` });
}

const clean = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : undefined);

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "Use POST." });
  if (!(await useToken(req.headers.get("x-team-admin-token") ?? ""))) {
    return json(401, { error: "Token missing, wrong, expired or already used. Run select public.mint_team_admin_token(); and call again within 5 minutes." });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "The body must be JSON: { action, email?, username?, name?, role?, department? }" });
  }
  const action = String(body?.action ?? "");
  if (!ACTIONS.includes(action)) return json(400, { error: `Unknown action "${action}". Use one of: ${ACTIONS.join(", ")}.` });
  const username = String(body.username ?? "").trim().toLowerCase() || null;
  if (username && (!USERNAME_RE.test(username) || username.length < 2 || username.length > 40)) {
    return json(400, { error: "username must be lowercase letters and digits joined by dots, like sara.ali" });
  }
  const email = String(body.email ?? "").trim().toLowerCase() || null;
  if (email && (!EMAIL_RE.test(email) || email.length > 200 || email.endsWith(`@${DOMAIN}`))) {
    return json(400, { error: "email must be a real email address" });
  }
  if (!username && !email) return json(400, { error: "Give the person's email (or username)." });
  const who = username ?? email!;
  const name = clean(body.name);
  const role = clean(body.role)?.toLowerCase();
  const department = clean(body.department);
  if (name !== undefined && (!name || name.length > 80)) return json(400, { error: "name must be 1-80 characters" });
  if (role !== undefined && !ROLES.includes(role)) return json(400, { error: `role must be one of: ${ROLES.join(", ")}` });
  if (department !== undefined && !DEPARTMENTS.includes(department)) return json(400, { error: `department must be one of: ${DEPARTMENTS.join(", ")}` });

  try {
    const cols = "id, name, email, role, active, username, department";
    const { data: found } = username
      ? await admin.from("profiles").select(cols).eq("username", username).maybeSingle()
      : await admin.from("profiles").select(cols).eq("email", email!).maybeSingle();
    const p = found as Profile | null;

    if (action === "create") {
      if (!email) return json(400, { error: "create needs the person's email." });
      if (p) return json(409, { error: `${who} already exists.` });
      const { data: sameEmail } = await admin.from("profiles").select("id").eq("email", email).maybeSingle();
      if (sameEmail) return json(409, { error: `${email} already has a login.` });
      if (!name || !role || !department) return json(400, { error: "create needs name, role and department." });
      const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
        data: { name, username, department, [INVITE_FLAG]: true },
        redirectTo: `${APP_URL}/auth/recover`,
      });
      if (error || !data.user) return json(409, { error: `Could not invite ${email}: ${error?.message ?? "unknown error"}` });
      // the invitation cannot carry app_metadata, so the trigger that makes the profile cannot see the role.
      // Write the profile here and stop (undoing the login) if that fails.
      const { error: pErr } = await admin
        .from("profiles")
        .upsert({ id: data.user.id, name, email, role, username, department, active: true }, { onConflict: "id" });
      if (pErr) {
        const { error: dErr } = await admin.auth.admin.deleteUser(data.user.id);
        return json(500, {
          error: `Could not set up ${email}'s profile: ${pErr.message}. ${dErr ? `A half-made login is left (${dErr.message}); delete it before trying again.` : "The login was removed again (the invitation email may already be out: tell them to ignore it)."}`,
        });
      }
      await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { name, username, department, role } });
      await log(data.user.id, action, who);
      return json(200, { ok: true, action, email, username, name, role, department, invited: email });
    }

    if (!p) return json(404, { error: `No login with ${username ? "the username" : "the email"} ${who}.` });

    if (action === "resend_invite") {
      if (!p.active) return json(409, { error: `${who} is deactivated; reactivate first.` });
      if (p.email.endsWith(`@${DOMAIN}`)) return json(409, { error: `${who} has no real email yet: update with { username, email } first.` });
      // Never signed in (or never chose a password): the invitation. Supabase re-sends its "Invite user" email only
      // while the login is unconfirmed; for a confirmed one the "Reset password" email goes out with the invitation
      // flag set, so it reads as the invitation (its recovery link is what works for a confirmed login).
      // Someone who has signed in before gets the ordinary reset email.
      const { data: au } = await admin.auth.admin.getUserById(p.id);
      const invitation = !au.user?.last_sign_in_at || au.user?.user_metadata?.[INVITE_FLAG] === true;
      let sent: "invite" | "reset_as_invite" | "reset" = "reset";
      if (invitation) {
        const { error } = await admin.auth.admin.inviteUserByEmail(p.email, { data: { name: p.name, username: p.username, department: p.department, [INVITE_FLAG]: true }, redirectTo: `${APP_URL}/auth/recover` });
        if (!error) sent = "invite";
        else {
          const { error: fErr } = await admin.auth.admin.updateUserById(p.id, { user_metadata: { [INVITE_FLAG]: true } });
          if (fErr) return json(500, { error: fErr.message });
          sent = "reset_as_invite";
        }
      }
      if (sent !== "invite") {
        const anon = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false, autoRefreshToken: false, flowType: "implicit" } });
        const r = await anon.auth.resetPasswordForEmail(p.email, { redirectTo: `${APP_URL}/auth/recover` });
        if (r.error) return json(r.error.status === 429 ? 429 : 500, { error: r.error.message });
      }
      await log(p.id, action, who);
      return json(200, { ok: true, action, email: p.email, sent });
    }

    if (action === "update") {
      const patch: Record<string, string> = {};
      if (name !== undefined) patch.name = name;
      if (role !== undefined) patch.role = role;
      if (department !== undefined) patch.department = department;
      const newEmail = username && email && email !== p.email.toLowerCase() ? email : null;
      if (!Object.keys(patch).length && !newEmail) return json(400, { error: "update needs at least one of name, role, department, or username + a new email." });
      if (newEmail) {
        const { data: taken } = await admin.from("profiles").select("id").eq("email", newEmail).neq("id", p.id).maybeSingle();
        if (taken) return json(409, { error: `${newEmail} already has a login.` });
        const { error: eErr } = await admin.auth.admin.updateUserById(p.id, { email: newEmail, email_confirm: true });
        if (eErr) return json(500, { error: `Could not change the email: ${eErr.message}` });
        await admin.from("profiles").update({ email: newEmail, slack_checked_at: null }).eq("id", p.id);
        await log(p.id, `${action} email`, who);
        if (!Object.keys(patch).length) return json(200, { ok: true, action, username, email: newEmail });
      }
      if (p.role === "admin" && patch.role && patch.role !== "admin") {
        const why = await lastAdminCheck(p, { removesAdmin: true, removesFactor: false });
        if (why) return json(409, { error: why });
      }
      const { error } = await admin.from("profiles").update(patch).eq("id", p.id);
      if (error) return json(500, { error: error.message });
      await log(p.id, action, who);
      // keep the login's app_metadata in step with the profile (the profile is what the database checks)
      const { error: mErr } = await admin.auth.admin.updateUserById(p.id, {
        app_metadata: { name: patch.name ?? p.name, username: p.username, role: patch.role ?? p.role, department: patch.department ?? p.department },
      });
      if (mErr) return json(500, { error: `The profile was updated, but the login's app_metadata could not be: ${mErr.message}` });
      return json(200, { ok: true, action, username: p.username, ...(newEmail ? { email: newEmail } : {}), ...patch });
    }

    if (action === "deactivate" || action === "reactivate") {
      const active = action === "reactivate";
      if (!active && p.role === "admin") {
        const why = await lastAdminCheck(p, { removesAdmin: true, removesFactor: false });
        if (why) return json(409, { error: why });
      }
      const { error } = await admin.from("profiles").update({ active }).eq("id", p.id);
      if (error) return json(500, { error: error.message });
      if (!active) await admin.from("mfa_session_passes").delete().eq("user_id", p.id);
      await log(p.id, action, who);
      return json(200, { ok: true, action, who, active });
    }

    if (action === "password_link") {
      const link = await signInLink(p.email);
      await log(p.id, action, who);
      return json(200, { ok: true, action, who, link });
    }

    if (action === "reset_2fa") {
      if (p.role === "admin" && p.active) {
        const why = await lastAdminCheck(p, { removesAdmin: false, removesFactor: true });
        if (why) return json(409, { error: why });
      }
      const { data } = await admin.auth.admin.mfa.listFactors({ userId: p.id });
      for (const f of data?.factors ?? []) {
        const { error } = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId: p.id });
        if (error) return json(500, { error: error.message });
      }
      await Promise.all([
        admin.from("mfa_backup_codes").delete().eq("user_id", p.id),
        admin.from("mfa_email_codes").delete().eq("user_id", p.id),
        admin.from("mfa_session_passes").delete().eq("user_id", p.id),
      ]);
      await log(p.id, action, who);
      await admin.from("notifications").insert({ user_id: p.id, type: "security", text: "An admin reset your two-step verification. You'll set it up again at your next sign-in." });
      return json(200, { ok: true, action, who });
    }

    // delete
    if (p.role === "admin" && p.active) {
      const why = await lastAdminCheck(p, { removesAdmin: true, removesFactor: true });
      if (why) return json(409, { error: why });
    }
    const id = p.id;
    const count = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;
    const [accounts, backend, notes, reports] = await Promise.all([
      count(admin.from("accounts").select("id", { count: "exact", head: true })
        .or(`cs_id.eq.${id},lead_id.eq.${id},sales_id.eq.${id},created_by.eq.${id},approval_requested_by.eq.${id},approval_decided_by.eq.${id}`)),
      count(admin.from("account_backend").select("account_id", { count: "exact", head: true }).eq("user_id", id)),
      count(admin.from("notes").select("id", { count: "exact", head: true }).or(`author.eq.${id},assignee.eq.${id}`)),
      count(admin.from("reports").select("id", { count: "exact", head: true }).eq("uploaded_by", id)),
    ]);
    if (accounts + backend + notes + reports > 0) {
      return json(409, {
        error: `Refused: ${who} is linked to ${accounts + backend} account(s), ${notes} note(s) and ${reports} report(s). Reassign those, or deactivate the login instead.`,
      });
    }
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) {
      return json(409, { error: `Could not delete ${who}: ${error.message}. They have history in the CRM (change log, login opens, payments); deactivate the login instead.` });
    }
    await log(null, action, who); // the user is gone, so the row belongs to nobody; admins still see it
    return json(200, { ok: true, action, who, deleted: true });
  } catch (e) {
    return json(500, { error: (e as Error).message });
  }
});
