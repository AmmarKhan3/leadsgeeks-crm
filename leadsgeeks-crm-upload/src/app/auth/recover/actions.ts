"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const REFRESH_RE = /^[A-Za-z0-9_-]{6,200}$/;

/**
 * Finishes an emailed password reset that arrived as tokens in the link's #fragment (Supabase's default email
 * template). Supabase checks the access token before the session is saved, so made-up tokens go nowhere.
 */
export async function finishRecovery(accessToken: string, refreshToken: string) {
  if (!JWT_RE.test(accessToken) || accessToken.length > 4000 || !REFRESH_RE.test(refreshToken)) redirect("/login?error=link_invalid");
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
  if (error) redirect("/login?error=link_invalid");
  redirect("/reset-password");
}
