import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { backupCodesLeft, canEmailCodes, EMAIL_CODE_ERRORS, logSecurity, maskEmail, mfaState, recordPass, safeNext, trustCookieValid, verifiedTotp, type EmailCodeError } from "@/lib/mfa";
import { loginName } from "@/lib/usernames";
import { MfaShell } from "./shell";
import { SignInStep } from "./forms";

export const metadata = { title: "Verify" };

type SP = { v?: string; next?: string; error?: string };

export default async function MfaPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const next = safeNext(sp.next);
  const { user, state } = await mfaState();
  if (state === "signed-out" || !user) redirect("/login");
  if (state === "inactive") redirect("/deactivated");
  if (state === "setup") redirect(`/mfa/setup?next=${encodeURIComponent(next)}`);
  if (state === "ok") redirect(next);

  // trusted browser: a valid signed cookie for this user and authenticator passes this new session
  const factor = verifiedTotp(user)!;
  if (await trustCookieValid(user.id, factor.id)) {
    await recordPass(await createClient(), user.id, "trusted");
    await logSecurity(user.id, "signed in from a trusted browser");
    redirect(next);
  }

  const { data: profile } = await createAdminClient().from("profiles").select("name, role, username").eq("id", user.id).maybeSingle();
  const email = user.email ?? "";
  const who = loginName({ username: profile?.username, email });
  const canEmail = canEmailCodes(email);
  const errText = sp.error ? EMAIL_CODE_ERRORS[sp.error as EmailCodeError] : undefined;
  const view = sp.v === "backup" ? "backup" : sp.v === "email" && canEmail ? "email" : "code";
  return (
    <MfaShell>
      <SignInStep
        view={view}
        next={next}
        name={profile?.name ?? who}
        email={who}
        role={profile?.role ?? null}
        masked={maskEmail(email)}
        canEmail={canEmail}
        backupLeft={await backupCodesLeft(user.id)}
        notice={errText ? { tone: "bad", text: errText } : null}
      />
    </MfaShell>
  );
}
