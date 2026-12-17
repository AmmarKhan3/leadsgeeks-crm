import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

export const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL || "https://leadsgeeks-crm.vercel.app").replace(/\/+$/, "");

/**
 * A one-time sign-in link that lets the person choose a new password. Nothing is emailed: the admin
 * copies the link and sends it on Slack or WhatsApp. The link is never stored or logged.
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
