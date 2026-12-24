import "server-only";
import QRCode from "qrcode";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";

export type Enrollment = { factorId: string; qr: string; secret: string };

const ISSUER = "LeadsGeeks CRM";
/** An unfinished authenticator older than this is replaced with a new one. */
const KEEP_MS = 24 * 3600 * 1000;

/** The same otpauth address Supabase builds, so a re-drawn QR code adds the same entry to the app. */
export const otpauthUri = (secret: string, account: string) =>
  `otpauth://totp/${encodeURIComponent(ISSUER)}:${encodeURIComponent(account).replace(/%40/g, "@")}?algorithm=SHA1&digits=6&issuer=${encodeURIComponent(ISSUER)}&period=30&secret=${secret}`;

async function qrFor(secret: string, account: string) {
  const svg = await QRCode.toString(otpauthUri(secret, account), { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return `data:image/svg+xml;utf-8,${encodeURIComponent(svg)}`;
}

async function pending(userId: string) {
  const { data } = await createAdminClient().rpc("pending_totp", { p_user: userId });
  const row = (data as { factor_id: string; secret: string; created_at: string }[] | null)?.[0];
  return row ?? null;
}

/**
 * The authenticator this person is setting up. Reloading the page, or a wrong code, keeps the same QR code and
 * key, so the app on their phone keeps matching. A new one is made only when none is pending (or it is a day old).
 * Other unfinished authenticators of this person (and only theirs) are removed.
 */
export async function setupEnrollment(supabase: SupabaseClient, user: User): Promise<Enrollment> {
  const admin = createAdminClient();
  const account = user.email ?? user.phone ?? "";
  let keep = await pending(user.id);
  if (keep && Date.now() - new Date(keep.created_at).getTime() > KEEP_MS) keep = null;

  const { data: existing } = await admin.auth.admin.mfa.listFactors({ userId: user.id });
  for (const f of existing?.factors ?? []) {
    if (f.status !== "verified" && f.id !== keep?.factor_id) await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId: user.id });
  }
  if (keep) return { factorId: keep.factor_id, secret: keep.secret, qr: await qrFor(keep.secret, account) };

  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", issuer: ISSUER, friendlyName: "Authenticator app" });
  if (error || !data) {
    // another tab started one at the same moment: use that one
    const other = await pending(user.id);
    if (other) return { factorId: other.factor_id, secret: other.secret, qr: await qrFor(other.secret, account) };
    throw new Error(error?.message ?? "Could not start setup");
  }
  return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}
