import "server-only";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createClient, getAuthClaims, getAuthUser, sessionLive } from "@/lib/supabase/server";
import { cache } from "react";
import { clearInviteFlag } from "@/lib/invite-flag";
import { createAdminClient } from "@/lib/supabase/admin";
import { isInternalEmail } from "@/lib/usernames";

// Two-step verification helpers. The database decides what a session may read (mfa_ok() in every RLS policy);
// these helpers decide which screen to show and record passes for the emailed-code, backup-code and
// trusted-browser paths, which Supabase's own TOTP flow does not cover.

export const TRUST_COOKIE = "lg_mfa_trust";
const TRUST_DAYS = 30;
export const MAX_FAILS = 5; // per user per 10 minutes
const WINDOW_MS = 10 * 60 * 1000;

function secret(): string {
  const s = process.env.MFA_TRUST_SECRET;
  if (!s || s.length < 32) throw new Error("MFA_TRUST_SECRET is not set");
  return s;
}
const hmac = (v: string) => createHmac("sha256", secret()).update(v).digest("base64url");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Peppered hash of a one-time code, bound to the user so a leaked table cannot be replayed or brute-forced offline. */
export const codeHash = (userId: string, code: string) => hmac(`code:${userId}:${code.replace(/[^0-9]/g, "")}`);

export const verifiedTotp = (user: Pick<User, "factors"> | null | undefined) =>
  (user?.factors ?? []).find((f) => f.factor_type === "totp" && f.status === "verified") ?? null;

export const emailEnabled = () => !!process.env.RESEND_API_KEY;
/** Emailed codes need email set up and a real address (username logins have none). */
export const canEmailCodes = (email: string | null | undefined) => emailEnabled() && !!email && !isInternalEmail(email);

/** The current session id (from the verified JWT). */
export async function sessionId(supabase: SupabaseClient): Promise<string | null> {
  const { data } = await supabase.auth.getClaims();
  return (data?.claims?.session_id as string | undefined) ?? null;
}

/** True when the database agrees this session passed two-step verification. */
export async function sessionPassed(supabase?: SupabaseClient): Promise<boolean> {
  const sb = supabase ?? (await createClient());
  const { data, error } = await sb.rpc("mfa_ok");
  return !error && data === true;
}

export type MfaState = { user: User | null; state: "signed-out" | "inactive" | "setup" | "verify" | "ok" };

/**
 * Where the signed-in user stands: deactivated, no factor yet → setup, factor but not passed → verify.
 * Reads the user fresh from Supabase (the two-step pages, /deactivated and /reset-password use this).
 * Cached per request; the two database checks run together.
 */
export const mfaState = cache(async (): Promise<MfaState> => {
  const user = await getAuthUser();
  if (!user) return { user: null, state: "signed-out" };
  const supabase = await createClient();
  const hasFactor = !!verifiedTotp(user);
  const [{ data: active }, passed] = await Promise.all([supabase.rpc("my_active"), hasFactor ? sessionPassed(supabase) : Promise.resolve(false)]);
  // deactivated people get the "Account deactivated" screen, never the code screens (mfa_ok() is false for them)
  if (active === false) return { user, state: "inactive" };
  if (!hasFactor) return { user, state: "setup" };
  return { user, state: passed ? "ok" : "verify" };
});

/**
 * The same answer as mfaState() for the app's page renders, without waiting on Supabase Auth in the usual case:
 * the token's signature names the person, and the database says whether they are active and passed two-step
 * verification (my_active() and mfa_ok(), the checks every policy makes). Only someone who has not passed
 * is looked up fresh, to tell "set up" from "verify". Cached per request.
 */
export const appGate = cache(async (): Promise<MfaState["state"]> => {
  const claims = await getAuthClaims();
  if (!claims) return "signed-out";
  const supabase = await createClient();
  const [{ data: active }, passed, live] = await Promise.all([supabase.rpc("my_active"), sessionPassed(supabase), sessionLive()]);
  // signed out elsewhere (or on this browser, with a copied token): the session is closed
  if (!live) return "signed-out";
  if (active === false) return "inactive";
  if (passed) return "ok";
  return (await mfaState()).state;
});

/** Record that this session passed by email code, backup code or trusted browser. */
export async function recordPass(supabase: SupabaseClient, userId: string, method: "email" | "backup" | "trusted") {
  const sid = await sessionId(supabase);
  if (!sid) throw new Error("No session");
  const admin = createAdminClient();
  const { error } = await admin.from("mfa_session_passes").upsert({ session_id: sid, user_id: userId, method, passed_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
}

export async function logSecurity(userId: string, text: string, by?: string) {
  await createAdminClient().from("security_log").insert({ user_id: userId, text, by: by ?? userId });
}

// ---------------------------------------------------------------- rate limit
// The attempt is written (as a failure) before the code is checked, then counted, so many requests sent
// at once cannot all slip under the limit. A correct code turns the row into a success.
// A try made while already locked out is not written at all: counting it would keep pushing the lockout
// forward, so someone who kept trying could stay locked out for hours.
export type Attempt = { id: number | null; blocked: false } | { id: null; blocked: true; retryAt: string };

/** When the oldest failure that keeps them over the limit falls out of the 10-minute window. */
function unlockAt(fails: { at: string }[]) {
  const i = Math.max(0, fails.length - MAX_FAILS);
  return new Date(new Date(fails[i].at).getTime() + WINDOW_MS + 1000).toISOString();
}
async function recentFails(userId: string) {
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const { data } = await createAdminClient().from("mfa_attempts").select("id, at").eq("user_id", userId).eq("ok", false).gte("at", since).order("at", { ascending: true }).order("id", { ascending: true });
  return (data ?? []) as { id: number; at: string }[];
}

export async function beginAttempt(userId: string, kind: string): Promise<Attempt> {
  const before = await recentFails(userId);
  if (before.length >= MAX_FAILS) return { id: null, blocked: true, retryAt: unlockAt(before) };
  const admin = createAdminClient();
  const { data } = await admin.from("mfa_attempts").insert({ user_id: userId, kind, ok: false }).select("id").single();
  const id = (data?.id as number | undefined) ?? null;
  // requests sent at the same moment: only the first ones up to the limit go through
  const after = await recentFails(userId);
  if (after.length > MAX_FAILS) {
    const rank = id == null ? after.length : after.findIndex((r) => r.id === id) + 1 || after.length;
    if (rank > MAX_FAILS) return { id: null, blocked: true, retryAt: unlockAt(after) };
  }
  return { id, blocked: false };
}

/** Only digits count: "123 456", "123-456" or a pasted code with spaces all become "123456". */
export const digitsOnly = (v: unknown) => String(v ?? "").replace(/\D/g, "");

export async function attemptSucceeded(id: number | null) {
  if (id != null) await createAdminClient().from("mfa_attempts").update({ ok: true }).eq("id", id);
}

// ---------------------------------------------------------------- backup codes
const fiveDigits = () => String(randomInt(10000, 100000));
export async function newBackupCodes(userId: string): Promise<string[]> {
  const codes = Array.from({ length: 8 }, () => `${fiveDigits()}-${fiveDigits()}`);
  const admin = createAdminClient();
  await admin.from("mfa_backup_codes").delete().eq("user_id", userId);
  const { error } = await admin.from("mfa_backup_codes").insert(codes.map((c) => ({ user_id: userId, code_hash: codeHash(userId, c) })));
  if (error) throw new Error(error.message);
  return codes;
}
export async function backupCodesLeft(userId: string) {
  const { count } = await createAdminClient().from("mfa_backup_codes").select("id", { count: "exact", head: true }).eq("user_id", userId).is("used_at", null);
  return count ?? 0;
}
/** Uses up the matching backup code. */
export async function redeemBackupCode(userId: string, code: string) {
  const admin = createAdminClient();
  const h = codeHash(userId, code);
  const { data } = await admin.from("mfa_backup_codes").select("id, code_hash").eq("user_id", userId).is("used_at", null);
  const hit = (data ?? []).find((r) => same(r.code_hash, h));
  if (!hit) return false;
  const { data: upd } = await admin.from("mfa_backup_codes").update({ used_at: new Date().toISOString() }).eq("id", hit.id).is("used_at", null).select("id");
  return !!upd?.length;
}

// ---------------------------------------------------------------- emailed codes
export type EmailCodeError = "email_off" | "email_limit" | "email_failed" | "email_none";
export const EMAIL_CODE_ERRORS: Record<EmailCodeError, string> = {
  email_off: "Email codes are not set up yet. Use a backup code.",
  email_limit: "We already sent you 3 codes. Check your inbox (and spam), or wait 10 minutes.",
  email_failed: "The email could not be sent. Use a backup code, or try again in a minute.",
  email_none: "Your login has no email address. Use your authenticator app or a backup code.",
};

export async function sendEmailCode(userId: string, email: string): Promise<{ ok: true } | { ok: false; error: EmailCodeError }> {
  if (!emailEnabled()) return { ok: false, error: "email_off" };
  if (!email || isInternalEmail(email)) return { ok: false, error: "email_none" };
  const admin = createAdminClient();
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const { count } = await admin.from("mfa_email_codes").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", since);
  if ((count ?? 0) >= 3) return { ok: false, error: "email_limit" };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await admin.from("mfa_email_codes").update({ used_at: new Date().toISOString() }).eq("user_id", userId).is("used_at", null);
  const { error } = await admin.from("mfa_email_codes").insert({ user_id: userId, code_hash: codeHash(userId, code), expires_at: new Date(Date.now() + WINDOW_MS).toISOString() });
  if (error) return { ok: false, error: "email_failed" };
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.MFA_EMAIL_FROM || process.env.CRM_EMAIL_FROM || "LeadsGeeks CRM <crm@leadsgeeks.ai>",
      to: [email],
      subject: `${code} is your LeadsGeeks CRM sign-in code`,
      text: `Your LeadsGeeks CRM sign-in code is ${code}.\n\nIt expires in 10 minutes and works once. If you did not just try to sign in, change your password and tell an admin.`,
      html: `<p>Your LeadsGeeks CRM sign-in code is</p><p style="font-size:28px;font-family:monospace;letter-spacing:6px;margin:12px 0"><b>${code}</b></p><p>It expires in 10 minutes and works once. If you did not just try to sign in, change your password and tell an admin.</p>`,
    }),
  });
  if (!res.ok) return { ok: false, error: "email_failed" };
  return { ok: true };
}
export async function redeemEmailCode(userId: string, code: string) {
  const admin = createAdminClient();
  const h = codeHash(userId, code);
  const { data } = await admin.from("mfa_email_codes").select("id, code_hash").eq("user_id", userId).is("used_at", null).gt("expires_at", new Date().toISOString());
  const hit = (data ?? []).find((r) => same(r.code_hash, h));
  if (!hit) return false;
  const { data: upd } = await admin.from("mfa_email_codes").update({ used_at: new Date().toISOString() }).eq("id", hit.id).is("used_at", null).select("id");
  return !!upd?.length;
}

// ---------------------------------------------------------------- trusted browser (httpOnly signed cookie)
// value = userId.factorId.expiresMs.signature — bound to the user and to their current authenticator,
// so resetting the authenticator invalidates every trusted browser.
export async function setTrustCookie(userId: string, factorId: string) {
  const exp = Date.now() + TRUST_DAYS * 864e5;
  const body = `${userId}.${factorId}.${exp}`;
  (await cookies()).set(TRUST_COOKIE, `${body}.${hmac(`trust:${body}`)}`, {
    httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: TRUST_DAYS * 86400,
  });
}
export async function trustCookieValid(userId: string, factorId: string) {
  const v = (await cookies()).get(TRUST_COOKIE)?.value;
  if (!v) return false;
  const [uid, fid, exp, sig] = v.split(".");
  if (uid !== userId || fid !== factorId || !exp || !sig || Number(exp) < Date.now()) return false;
  return same(sig, hmac(`trust:${uid}.${fid}.${exp}`));
}

// ---------------------------------------------------------------- reset
/** Deletes every factor, backup code and session pass of a user. They enrol again at next sign-in. */
export async function resetMfa(userId: string) {
  const admin = createAdminClient();
  const { data } = await admin.auth.admin.mfa.listFactors({ userId });
  for (const f of data?.factors ?? []) {
    const { error } = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId });
    if (error) throw new Error(error.message);
  }
  await Promise.all([
    admin.from("mfa_backup_codes").delete().eq("user_id", userId),
    admin.from("mfa_email_codes").delete().eq("user_id", userId),
    admin.from("mfa_session_passes").delete().eq("user_id", userId),
  ]);
}

export const maskEmail = (e: string) => e.replace(/^(.)(.*)(@.*)$/, (_m, a: string, b: string, c: string) => a + "•".repeat(Math.max(3, b.length)) + c);
export const safeNext = (n: unknown) => {
  const s = String(n ?? "");
  return s.startsWith("/") && !s.startsWith("//") && !s.startsWith("/\\") && !s.startsWith("/mfa") ? s : "/dashboard";
};

/**
 * Sets a new password. Supabase refuses password changes from a not-yet-aal2 session once an authenticator
 * exists, so after the app has confirmed the session passed (any method) the change goes through the admin API.
 */
export async function changePassword(supabase: SupabaseClient, user: User, password: string): Promise<string | null> {
  // a chosen password ends the invitation: later "Forgot password?" emails read as ordinary resets
  const clearInvite = clearInviteFlag(user.user_metadata);
  if (!verifiedTotp(user)) {
    const { error } = await supabase.auth.updateUser({ password, ...(clearInvite ? { data: clearInvite } : {}) });
    return error?.message ?? null;
  }
  if (!(await sessionPassed(supabase))) return "Finish two-step verification first.";
  const { error } = await createAdminClient().auth.admin.updateUserById(user.id, { password, ...(clearInvite ? { user_metadata: clearInvite } : {}) });
  if (!error) await logSecurity(user.id, "changed their password");
  return error?.message ?? null;
}
