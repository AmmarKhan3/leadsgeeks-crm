"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { safeNext, sessionId } from "@/lib/mfa";
import { internalEmail, isInternalEmail, validUsername } from "@/lib/usernames";
import { sendPasswordEmail } from "@/lib/signin-link";

/**
 * "Email or username": with an @ it is the email. Otherwise it is a username (an optional alias): the login's
 * email is looked up from the profile. Old username-only logins used <username>@users.leadsgeeks.internal.
 */
async function toEmail(login: string): Promise<string | null> {
  if (login.includes("@")) return login;
  if (!validUsername(login)) return null;
  const { data } = await createAdminClient().from("profiles").select("email").eq("username", login).maybeSingle();
  const email = (data as { email: string | null } | null)?.email?.trim().toLowerCase();
  return email && !isInternalEmail(email) ? email : internalEmail(login);
}

export async function signIn(formData: FormData) {
  const login = String(formData.get("login") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "/dashboard");
  const email = await toEmail(login);
  if (!email || !password) redirect("/login?error=bad_login");
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) redirect("/login?error=bad_login");
  // second step next: /mfa decides between the code screen, setup and a trusted browser
  redirect(`/mfa?next=${encodeURIComponent(safeNext(next))}`);
}

// "Forgot password?" has its own action: React drops a button's name/value when the button
// carries a server action, so it can't share signIn and tell the two apart.
// Works with an email or a username. The answer is the same whether or not the login exists.
export async function requestReset(formData: FormData) {
  const login = String(formData.get("login") ?? "").trim().toLowerCase();
  if (!login) redirect("/login?error=reset_needs_email");
  const email = await toEmail(login);
  // a username with no real email behind it (or no such login) gets the same "check your email" answer
  if (!email || isInternalEmail(email)) redirect("/login?sent=1");
  // No PKCE here: a PKCE link only works in the browser that asked for it (it needs a cookie from that
  // browser), and people open the email on their phone or in their email app. With the recommended email
  // template the link goes to /auth/confirm?token_hash=...; with Supabase's default template Supabase sends
  // the browser to /auth/recover with the tokens after the #. Both work in any browser.
  const { error } = await sendPasswordEmail(email);
  // only "slow down" is told apart
  if (error?.status === 429) redirect("/login?error=reset_too_soon");
  redirect("/login?sent=1");
}

export async function signOut() {
  const supabase = await createClient();
  // forget this session's two-step pass first, so the session cannot be reused even if its token leaked
  const sid = await sessionId(supabase).catch(() => null);
  if (sid) await createAdminClient().from("mfa_session_passes").delete().eq("session_id", sid);
  await supabase.auth.signOut();
  // drop every page this browser kept in memory (staleTimes), so the next person on it sees nothing of ours
  revalidatePath("/", "layout");
  redirect("/login");
}
