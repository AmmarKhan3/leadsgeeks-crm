import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { backupCodesLeft, emailEnabled, logSecurity, maskEmail, mfaState, recordPass, safeNext, trustCookieValid, verifiedTotp } from "@/lib/mfa";
import { MfaShell } from "./shell";
import { SignInStep } from "./forms";

export const metadata = { title: "Verify" };

type SP = { v?: string; next?: string; error?: string };

export default async function MfaPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const next = safeNext(sp.next);
  const { user, state } = await mfaState();
  if (state === "signed-out" || !user) redirect("/login");
  if (state === "setup") redirect(`/mfa/setup?next=${encodeURIComponent(next)}`);
  if (state === "ok") redirect(next);

  // trusted browser: a valid signed cookie for this user and authenticator passes this new session
  const factor = verifiedTotp(user)!;
  if (await trustCookieValid(user.id, factor.id)) {
    await recordPass(await createClient(), user.id, "trusted");
    await logSecurity(user.id, "signed in from a trusted browser");
    redirect(next);
  }

  const { data: profile } = await createAdminClient().from("profiles").select("name, role").eq("id", user.id).maybeSingle();
  const email = user.email ?? "";
  const canEmail = emailEnabled();
  const view = sp.v === "backup" ? "backup" : sp.v === "email" && canEmail ? "email" : "code";
  return (
    <MfaShell>
      <SignInStep
        view={view}
        next={next}
        name={profile?.name ?? email}
        email={email}
        role={profile?.role ?? null}
        masked={maskEmail(email)}
        canEmail={canEmail}
        backupLeft={await backupCodesLeft(user.id)}
        notice={sp.error ? { tone: "bad", text: sp.error } : null}
      />
    </MfaShell>
  );
}
