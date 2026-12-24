"use server";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { sendWelcomeOnce } from "@/lib/email";
import {
  attemptSucceeded, beginAttempt, logSecurity, newBackupCodes, recordPass, safeNext, sendEmailCode, setTrustCookie,
  digitsOnly, redeemBackupCode, redeemEmailCode, verifiedTotp,
} from "@/lib/mfa";

export type MfaResult = { error?: string; codes?: string[]; retryAt?: string } | null;

/** The page shows retryAt in the person's own time zone ("Try again after 7:42"). */
const tooMany = (retryAt: string): MfaResult => ({ error: "Too many wrong codes.", retryAt });

const WRONG_APP_CODE = "That code didn't match. Codes change every 30 seconds: type the newest one. If it keeps failing, set your phone's clock to automatic.";

async function currentUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  return { supabase, user };
}

/** Sign-in step 2: code from the authenticator app, an emailed code, or a backup code. */
export async function verifySignIn(_prev: MfaResult, formData: FormData): Promise<MfaResult> {
  const { supabase, user } = await currentUser();
  const factor = verifiedTotp(user);
  if (!factor) redirect("/mfa/setup");
  const method = String(formData.get("method") ?? "totp");
  const raw = String(formData.get("code") ?? "").trim();
  const code = method === "backup" ? raw : digitsOnly(raw);
  const next = safeNext(formData.get("next"));
  const trust = formData.get("trust") === "1";

  if (method === "backup") {
    if (!/^\d{5}-?\d{5}$/.test(code.replace(/\s/g, ""))) return { error: "Enter one of your backup codes" };
    const attempt = await beginAttempt(user.id, "backup");
    if (attempt.blocked) return tooMany(attempt.retryAt);
    const ok = await redeemBackupCode(user.id, code.replace(/\s/g, ""));
    if (!ok) return { error: "That backup code is wrong or was already used." };
    await attemptSucceeded(attempt.id);
    await recordPass(supabase, user.id, "backup");
    await logSecurity(user.id, "signed in with a backup code");
  } else {
    if (!/^\d{6}$/.test(code)) return { error: "Enter the 6-digit code" };
    const attempt = await beginAttempt(user.id, method === "email" ? "email" : "totp");
    if (attempt.blocked) return tooMany(attempt.retryAt);
    if (method === "email") {
      const ok = await redeemEmailCode(user.id, code);
      if (!ok) return { error: "That code is wrong or has expired. Ask for a new one." };
      await attemptSucceeded(attempt.id);
      await recordPass(supabase, user.id, "email");
      await logSecurity(user.id, "signed in with an emailed code");
    } else {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
      if (error) return { error: WRONG_APP_CODE };
      await attemptSucceeded(attempt.id);
      await logSecurity(user.id, "signed in with the authenticator app");
    }
  }
  if (trust) await setTrustCookie(user.id, factor.id);
  redirect(next);
}

export async function emailMeACode(formData: FormData) {
  const { user } = await currentUser();
  const next = safeNext(formData.get("next"));
  const r = await sendEmailCode(user.id, user.email ?? "");
  const q = new URLSearchParams({ v: r.ok ? "email" : "code", next });
  if (!r.ok) q.set("error", r.error);
  else q.set("sent", "1");
  redirect(`/mfa?${q}`);
}

/** Setup: confirm the first code from the app, then hand back 8 backup codes (shown once). */
export async function confirmSetup(_prev: MfaResult, formData: FormData): Promise<MfaResult> {
  const { supabase, user } = await currentUser();
  if (verifiedTotp(user)) return { error: "Two-step verification is already on." };
  const factorId = String(formData.get("factorId") ?? "");
  const code = digitsOnly(formData.get("code"));
  if (!/^\d{6}$/.test(code)) return { error: "Enter the 6-digit code" };
  const attempt = await beginAttempt(user.id, "setup");
  if (attempt.blocked) return tooMany(attempt.retryAt);
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) return { error: WRONG_APP_CODE };
  await attemptSucceeded(attempt.id);
  const codes = await newBackupCodes(user.id);
  await logSecurity(user.id, "turned on two-step verification");
  // first setup ever: send the one-time welcome email (after the response, so the codes show at once)
  after(() => sendWelcomeOnce(user.id));
  return { codes };
}
