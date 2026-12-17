import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { appUrl } from "@/lib/signin-link";
import { isInternalEmail } from "@/lib/usernames";
import { welcomeEmail } from "@/lib/email-templates";

export const emailFrom = () => process.env.CRM_EMAIL_FROM || process.env.MFA_EMAIL_FROM || "LeadsGeeks CRM <crm@leadsgeeks.ai>";

/** Sends one email through Resend. False when RESEND_API_KEY is missing or Resend refused it. Never throws. */
export async function sendEmail(to: string, msg: { subject: string; html: string; text: string }): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  if (!key || !to || isInternalEmail(to)) return false;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: emailFrom(), to: [to], subject: msg.subject, html: msg.html, text: msg.text }),
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The one-time "Welcome to LeadsGeeks CRM" email, sent after a person's first two-step setup. It claims
 * profiles.welcomed_at first (only one request can), and gives the claim back if the email could not be sent.
 * Skips silently without RESEND_API_KEY.
 */
export async function sendWelcomeOnce(userId: string) {
  if (!process.env.RESEND_API_KEY) return;
  const admin = createAdminClient();
  const { data: claimed } = await admin
    .from("profiles")
    .update({ welcomed_at: new Date().toISOString() })
    .eq("id", userId)
    .is("welcomed_at", null)
    .eq("active", true)
    .select("name, email, role")
    .maybeSingle();
  if (!claimed) return;
  const { data: admins } = await admin.from("profiles").select("name").eq("role", "admin").eq("active", true).neq("id", userId).order("name");
  const msg = welcomeEmail({ name: claimed.name, role: claimed.role, appUrl: appUrl(), admins: (admins ?? []).map((a) => a.name) });
  const ok = await sendEmail(claimed.email, msg);
  if (!ok) await admin.from("profiles").update({ welcomed_at: null }).eq("id", userId);
}
