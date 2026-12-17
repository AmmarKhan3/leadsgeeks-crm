import "server-only";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";

export const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL || "https://crm.leadsgeeks.ai").replace(/\/+$/, "");

/**
 * A one-time sign-in link that lets the person choose a new password, for an admin to copy and send on Slack
 * or WhatsApp (the backup to the emails below). The link is never stored or logged.
 *
 * The link points at this app's /auth/confirm page, which asks for a click before using the token, so
 * Slack/WhatsApp link previews (which open links automatically) cannot use it up.
 */
export async function signInLink(email: string): Promise<string> {
  const { data, error } = await createAdminClient().auth.admin.generateLink({
    type: "recovery",
    email,
    options: { redirectTo: `${appUrl()}/auth/callback?next=/reset-password` },
  });
  const hashed = data?.properties?.hashed_token;
  if (error || !hashed) throw new Error(error?.message ?? "Could not make a sign-in link");
  return `${appUrl()}/auth/confirm?token_hash=${encodeURIComponent(hashed)}&type=recovery`;
}

export const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

/**
 * Supabase's "Invite user" email: a link to set their password (with the recommended template it goes to
 * /auth/confirm?token_hash=...&type=invite; with Supabase's default template, to /auth/recover).
 * Sent through Supabase's mailer (Resend, once it is set as custom SMTP).
 */
export async function inviteByEmail(email: string, data: Record<string, unknown>) {
  return createAdminClient().auth.admin.inviteUserByEmail(email, { data, redirectTo: `${appUrl()}/auth/recover` });
}

/** Supabase's "Reset password" email. No PKCE, so the link works in whatever browser opens it. */
export async function sendPasswordEmail(email: string) {
  const supabase = createPlainClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return supabase.auth.resetPasswordForEmail(email, { redirectTo: `${appUrl()}/auth/recover` });
}
