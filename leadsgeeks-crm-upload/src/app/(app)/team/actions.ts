"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ROLES } from "@/lib/constants";
import { DEPARTMENTS, isInternalEmail, validUsername } from "@/lib/usernames";
import { logSecurity, resetMfa } from "@/lib/mfa";
import { notify, requireAdmin } from "@/lib/session";
import { EMAIL_RE, inviteByEmail, needsInvitation, sendInvitationAgain, sendPasswordEmail, signInLink } from "@/lib/signin-link";
import { slackDmEnabled } from "@/lib/slack";
import { resolveSlackId } from "@/lib/notify-core";

// Every action here checks requireAdmin(): signed in, active, admin, and a session that passed two-step
// verification. Several then use the service role (invitations, sign-in links, email changes, 2FA resets).

export type LinkResult = { ok: true; link: string; name: string } | { ok: false; error: string } | null;
export type InviteResult = { ok: true; email: string; name: string; warning?: string } | { ok: false; error: string } | null;

const isRole = (r: string): r is keyof typeof ROLES => r in ROLES;
const isDept = (d: string) => (DEPARTMENTS as readonly string[]).includes(d);
const cleanEmail = (v: unknown) => String(v ?? "").trim().toLowerCase();
const SLACK_ID_RE = /^[UW][A-Z0-9]{2,20}$/;

/**
 * Add member: Supabase emails them an invitation to set their password (then they set up two-step verification).
 * The username is optional: a second name they can sign in with.
 */
export async function addMember(_prev: InviteResult, formData: FormData): Promise<InviteResult> {
  let me;
  try {
    me = await requireAdmin();
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const name = String(formData.get("name") ?? "").trim().replace(/\s+/g, " ");
  const email = cleanEmail(formData.get("email"));
  const username = String(formData.get("username") ?? "").trim().toLowerCase() || null;
  const department = String(formData.get("department") ?? "");
  const role = String(formData.get("role") ?? "cs");
  if (!name || name.length > 80) return { ok: false, error: "Enter their full name." };
  if (!EMAIL_RE.test(email) || email.length > 200) return { ok: false, error: "Enter their work email address." };
  if (isInternalEmail(email)) return { ok: false, error: "Use their real email address." };
  if (username && !validUsername(username)) return { ok: false, error: "Usernames are lowercase letters and numbers with dots, like sara.ali (or leave it empty)." };
  if (!isDept(department)) return { ok: false, error: "Pick a department." };
  if (!isRole(role)) return { ok: false, error: "Pick a role." };

  const admin = createAdminClient();
  const { data: takenEmail } = await admin.from("profiles").select("id").eq("email", email).maybeSingle();
  if (takenEmail) return { ok: false, error: `${email} already has a login.` };
  if (username) {
    const { data: taken } = await admin.from("profiles").select("id").eq("username", username).maybeSingle();
    if (taken) return { ok: false, error: `The username ${username} is already taken.` };
  }
  const { data, error } = await inviteByEmail(email, { name, username, department });
  if (error || !data.user) return { ok: false, error: `The invitation could not be sent: ${error?.message ?? "unknown error"}` };
  // The invitation cannot carry app_metadata, so the database trigger that makes the profile sees no role and
  // makes it inactive. Write the real profile here, with the service role, and undo the login if that fails.
  const { error: pErr } = await admin
    .from("profiles")
    .upsert({ id: data.user.id, name, email, role, username, department, active: true }, { onConflict: "id" });
  if (pErr) {
    const { error: dErr } = await admin.auth.admin.deleteUser(data.user.id);
    return {
      ok: false,
      error: `The login could not be set up (${pErr.message}).${dErr ? ` A half-made login for ${email} is left: remove it or ask for help (${dErr.message}).` : " Nothing was saved, but the invitation email may already be on its way: tell them to ignore it, then try again."}`,
    };
  }
  const { error: mErr } = await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { name, username, department, role } });
  await logSecurity(data.user.id, `invited by ${me.name}`, me.id);
  revalidatePath("/team");
  return { ok: true, email, name, warning: mErr ? `Saved, but the login's details could not be updated to match: ${mErr.message}` : undefined };
}

/** Resend invitation, for someone who never signed in: always the invitation wording (see sendInvitationAgain). */
export async function resendInvite(userId: string): Promise<InviteResult> {
  try {
    const me = await requireAdmin();
    const admin = createAdminClient();
    const { data: p } = await admin.from("profiles").select("name, email, username, department, active").eq("id", userId).maybeSingle();
    if (!p) return { ok: false, error: "No such member." };
    if (!p.active) return { ok: false, error: `${p.name} is deactivated. Switch them on first.` };
    if (isInternalEmail(p.email)) return { ok: false, error: `${p.name} has no real email address yet. Add it with the pencil (Edit) first.` };
    // never signed in (or never chose a password): the invitation, worded as one even for a confirmed login.
    // Anyone who has signed in before gets the ordinary "Reset your password" email.
    const { data: au } = await admin.auth.admin.getUserById(userId);
    const r = au.user && needsInvitation(au.user)
      ? await sendInvitationAgain(userId, p.email, { name: p.name, username: p.username, department: p.department })
      : await sendPasswordEmail(p.email);
    if (r.error) return { ok: false, error: (r.error as { status?: number }).status === 429 ? "An email was sent a moment ago. Wait a minute and try again." : r.error.message };
    await logSecurity(userId, `invitation re-sent by ${me.name}`, me.id);
    return { ok: true, email: p.email, name: p.name };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** New sign-in link for an existing member (forgotten password, or the first link expired). */
export async function newSignInLink(userId: string): Promise<LinkResult> {
  try {
    const me = await requireAdmin();
    const { data: p } = await createAdminClient().from("profiles").select("name, email").eq("id", userId).maybeSingle();
    if (!p) return { ok: false, error: "No such member." };
    const link = await signInLink(p.email);
    await logSecurity(userId, `new sign-in link made by ${me.name}`, me.id);
    return { ok: true, link, name: p.name };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function updateMember(userId: string, formData: FormData) {
  const me = await requireAdmin();
  const role = String(formData.get("role") ?? "");
  const department = String(formData.get("department") ?? "");
  const patch: Record<string, string | null> = {};
  if (role && userId !== me.id) {
    if (!isRole(role)) throw new Error("Bad role");
    patch.role = role;
  }
  if (formData.has("department")) {
    if (department && !isDept(department)) throw new Error("Bad department");
    patch.department = department || null;
  }
  const admin = createAdminClient();

  // Slack member id: set by hand, or cleared (the app then looks it up by email again)
  if (formData.has("slack_user_id")) {
    const sid = String(formData.get("slack_user_id") ?? "").trim().toUpperCase();
    if (sid && !SLACK_ID_RE.test(sid)) throw new Error("A Slack member ID looks like U012AB3CD (Slack → their profile → ⋯ → Copy member ID).");
    const { data: cur } = await admin.from("profiles").select("slack_user_id").eq("id", userId).maybeSingle();
    if ((cur?.slack_user_id ?? "") !== sid) {
      const { error } = await admin.from("profiles").update({ slack_user_id: sid || null, slack_checked_at: null }).eq("id", userId);
      if (error) throw new Error(error.message);
    }
  }

  // email: the address they sign in with and get emails at (confirmed at once, no email is sent)
  if (formData.has("email")) {
    const email = cleanEmail(formData.get("email"));
    const { data: cur } = await admin.from("profiles").select("email").eq("id", userId).maybeSingle();
    if (!cur) throw new Error("No such member.");
    if (email && email !== cur.email.toLowerCase()) {
      if (!EMAIL_RE.test(email) || email.length > 200 || isInternalEmail(email)) throw new Error("Enter a real email address.");
      const { data: taken } = await admin.from("profiles").select("id").eq("email", email).neq("id", userId).maybeSingle();
      if (taken) throw new Error(`${email} already has a login.`);
      const { error } = await admin.auth.admin.updateUserById(userId, { email, email_confirm: true });
      if (error) throw new Error(`The email could not be changed: ${error.message}`);
      await admin.from("profiles").update({ email, slack_checked_at: null }).eq("id", userId);
      await logSecurity(userId, `email changed to ${email} by ${me.name}`, me.id);
    }
  }

  if (Object.keys(patch).length) {
    const supabase = await createClient();
    const { data: updated, error } = await supabase.from("profiles").update(patch).eq("id", userId).select("name, username, role, department").maybeSingle();
    if (error) throw new Error(error.message);
    if (!updated) throw new Error("No such member.");
    // keep the login's app_metadata in step with the profile (the profile is what the database checks)
    const { error: mErr } = await admin.auth.admin.updateUserById(userId, {
      app_metadata: { name: updated.name, username: updated.username, role: updated.role, department: updated.department },
    });
    if (mErr) throw new Error(`Saved, but the login's details could not be updated to match: ${mErr.message}`);
  }
  revalidatePath("/team");
}

/** Edit dialog: look the person up in Slack by email now (needs SLACK_BOT_TOKEN). */
export async function findInSlack(userId: string): Promise<{ ok: boolean; text: string }> {
  await requireAdmin();
  if (!slackDmEnabled()) return { ok: false, text: "The Slack bot is not connected yet (SLACK_BOT_TOKEN in Vercel)." };
  const admin = createAdminClient();
  const { data: p } = await admin.from("profiles").select("id, email, active, slack_user_id, slack_checked_at, notify_prefs").eq("id", userId).maybeSingle();
  if (!p) return { ok: false, text: "No such member." };
  try {
    const id = await resolveSlackId({ ...p, slack_user_id: null, slack_checked_at: null }, {
      token: process.env.SLACK_BOT_TOKEN!,
      appUrl: "",
      fetch,
      isUndeliverableEmail: isInternalEmail,
      saveSlackId: async (pid, sid) => {
        await admin.from("profiles").update({ slack_user_id: sid, slack_checked_at: new Date().toISOString() }).eq("id", pid);
      },
    });
    revalidatePath("/team");
    return id ? { ok: true, text: `Matched (${id})` } : { ok: false, text: `Not found: no Slack member uses ${p.email}. Paste their member ID instead.` };
  } catch (e) {
    return { ok: false, text: `Slack said: ${(e as Error).message}` };
  }
}

export async function setActive(userId: string, active: boolean) {
  const me = await requireAdmin();
  if (userId === me.id) return;
  const supabase = await createClient();
  const { error } = await supabase.from("profiles").update({ active }).eq("id", userId);
  if (error) throw new Error(error.message);
  await logSecurity(userId, `${active ? "reactivated" : "deactivated"} by ${me.name}`, me.id);
  revalidatePath("/team");
}

/** Admin: remove a member's authenticator and backup codes. They set it up again at next sign-in. */
export async function resetMemberMfa(userId: string) {
  const me = await requireAdmin();
  await resetMfa(userId);
  await logSecurity(userId, `two-step verification reset by ${me.name}`, me.id);
  await notify({ user_id: userId, type: "security", text: `${me.name} reset your two-step verification. You'll set it up again at your next sign-in.` });
  revalidatePath("/team");
}
