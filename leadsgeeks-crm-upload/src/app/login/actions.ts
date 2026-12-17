"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { safeNext, sessionId } from "@/lib/mfa";
import { internalEmail, isInternalEmail, validUsername } from "@/lib/usernames";
import { appUrl } from "@/lib/signin-link";

/** "Username or email": with an @ it is an email login, otherwise the username's internal address. */
function toEmail(login: string): string | null {
  if (login.includes("@")) return login;
  return validUsername(login) ? internalEmail(login) : null;
}

export async function signIn(formData: FormData) {
  const login = String(formData.get("login") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "/dashboard");
  const email = toEmail(login);
  if (!email || !password) redirect("/login?error=bad_login");
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) redirect("/login?error=bad_login");
  // second step next: /mfa decides between the code screen, setup and a trusted browser
  redirect(`/mfa?next=${encodeURIComponent(safeNext(next))}`);
}

// "Forgot password?" has its own action: React drops a button's name/value when the button
// carries a server action, so it can't share signIn and tell the two apart.
// Only email logins can reset by email; username logins get a new sign-in link from an admin.
export async function requestReset(formData: FormData) {
  const login = String(formData.get("login") ?? "").trim().toLowerCase();
  if (!login) redirect("/login?error=reset_needs_email");
  if (!login.includes("@") || isInternalEmail(login)) redirect("/login?error=reset_username");
  const supabase = await createClient();
  await supabase.auth.resetPasswordForEmail(login, { redirectTo: `${appUrl()}/auth/callback?next=/reset-password` });
  redirect("/login?sent=1");
}

export async function signOut() {
  const supabase = await createClient();
  // forget this session's two-step pass first, so the session cannot be reused even if its token leaked
  const sid = await sessionId(supabase).catch(() => null);
  if (sid) await createAdminClient().from("mfa_session_passes").delete().eq("session_id", sid);
  await supabase.auth.signOut();
  redirect("/login");
}
