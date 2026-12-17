"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ROLES } from "@/lib/constants";
import { DEPARTMENTS, internalEmail, validUsername } from "@/lib/usernames";
import { logSecurity, resetMfa } from "@/lib/mfa";
import { notify, requireAdmin } from "@/lib/session";
import { signInLink } from "@/lib/signin-link";

// Every action here checks requireAdmin(): signed in, active, admin, and a session that passed two-step
// verification. Several then use the service role (creating logins, sign-in links, 2FA resets).

export type LinkResult = { ok: true; link: string; name: string } | { ok: false; error: string } | null;

const isRole = (r: string): r is keyof typeof ROLES => r in ROLES;
const isDept = (d: string) => (DEPARTMENTS as readonly string[]).includes(d);

/** Add member: creates a username login (no email is sent) and returns a one-time sign-in link, shown once. */
export async function addMember(_prev: LinkResult, formData: FormData): Promise<LinkResult> {
  let me;
  try {
    me = await requireAdmin();
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const name = String(formData.get("name") ?? "").trim().replace(/\s+/g, " ");
  const username = String(formData.get("username") ?? "").trim().toLowerCase();
  const department = String(formData.get("department") ?? "");
  const role = String(formData.get("role") ?? "cs");
  if (!name || name.length > 80) return { ok: false, error: "Enter their full name." };
  if (!validUsername(username)) return { ok: false, error: "Usernames are lowercase letters and numbers with dots, like sara.ali" };
  if (!isDept(department)) return { ok: false, error: "Pick a department." };
  if (!isRole(role)) return { ok: false, error: "Pick a role." };

  const admin = createAdminClient();
  const { data: taken } = await admin.from("profiles").select("id").eq("username", username).maybeSingle();
  if (taken) return { ok: false, error: `The username ${username} is already taken.` };
  const email = internalEmail(username);
  const meta = { name, username, department, role };
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { name, username, department }, app_metadata: meta });
  if (error || !data.user) return { ok: false, error: error?.message ?? "Could not create the login." };
  await logSecurity(data.user.id, `login created by ${me.name}`, me.id);
  revalidatePath("/team");
  try {
    return { ok: true, link: await signInLink(email), name };
  } catch (e) {
    return { ok: false, error: `The login was created, but no link could be made: ${(e as Error).message}. Use "New sign-in link" on their row.` };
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
  if (!Object.keys(patch).length) return;
  const supabase = await createClient();
  const { error } = await supabase.from("profiles").update(patch).eq("id", userId);
  if (error) throw new Error(error.message);
  revalidatePath("/team");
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
