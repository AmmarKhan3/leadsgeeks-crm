"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import {
  logSecurity, newBackupCodes, recordAttempt, recordPass, safeNext, sendEmailCode, setTrustCookie, tooManyAttempts,
  redeemBackupCode, redeemEmailCode, verifiedTotp,
} from "@/lib/mfa";

export type MfaResult = { error?: string; codes?: string[] } | null;

const TOO_MANY = "Too many wrong codes. Wait 10 minutes and try again.";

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
  const code = String(formData.get("code") ?? "").trim();
  const next = safeNext(formData.get("next"));
  const trust = formData.get("trust") === "1";

  if (await tooManyAttempts(user.id)) return { error: TOO_MANY };

  if (method === "backup") {
    if (!/^\d{5}-?\d{5}$/.test(code)) return { error: "Enter one of your backup codes" };
    const ok = await redeemBackupCode(user.id, code);
    await recordAttempt(user.id, "backup", ok);
    if (!ok) return { error: "That backup code is wrong or was already used." };
    await recordPass(supabase, user.id, "backup");
    await logSecurity(user.id, "signed in with a backup code");
  } else {
    if (!/^\d{6}$/.test(code)) return { error: "Enter the 6-digit code" };
    if (method === "email") {
      const ok = await redeemEmailCode(user.id, code);
      await recordAttempt(user.id, "email", ok);
      if (!ok) return { error: "That code is wrong or has expired. Ask for a new one." };
      await recordPass(supabase, user.id, "email");
      await logSecurity(user.id, "signed in with an emailed code");
    } else {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
      await recordAttempt(user.id, "totp", !error);
      if (error) return { error: "That code didn't work. Check the time on your phone and use the newest code." };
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
  const q = new URLSearchParams({ v: "email", next });
  if (!r.ok) q.set("error", r.error);
  else q.set("sent", "1");
  redirect(`/mfa?${q}`);
}

/** Setup: confirm the first code from the app, then hand back 8 backup codes (shown once). */
export async function confirmSetup(_prev: MfaResult, formData: FormData): Promise<MfaResult> {
  const { supabase, user } = await currentUser();
  if (verifiedTotp(user)) return { error: "Two-step verification is already on." };
  const factorId = String(formData.get("factorId") ?? "");
  const code = String(formData.get("code") ?? "").trim();
  if (await tooManyAttempts(user.id)) return { error: TOO_MANY };
  if (!/^\d{6}$/.test(code)) return { error: "Enter the 6-digit code" };
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  await recordAttempt(user.id, "setup", !error);
  if (error) return { error: "That code didn't work. Check the time on your phone and enter the newest code." };
  const codes = await newBackupCodes(user.id);
  await logSecurity(user.id, "turned on two-step verification");
  return { codes };
}
