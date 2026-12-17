import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { safeNext, verifiedTotp } from "@/lib/mfa";
import { loginName } from "@/lib/usernames";
import { MfaShell } from "../shell";
import { SetupStep } from "../forms";

export const metadata = { title: "Set up two-step verification" };

export default async function MfaSetupPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("name, role, username, active").eq("id", user.id).maybeSingle();
  if (!profile?.active) redirect("/deactivated");
  const who = loginName({ username: profile.username, email: user.email });
  const alreadyOn = !!verifiedTotp(user);

  let enrollment: { factorId: string; qr: string; secret: string } | null = null;
  if (!alreadyOn) {
    // start fresh: drop half-finished authenticators from earlier visits, then enrol a new one
    const { data: existing } = await admin.auth.admin.mfa.listFactors({ userId: user.id });
    for (const f of existing?.factors ?? []) {
      if (f.status !== "verified") await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId: user.id });
    }
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", issuer: "LeadsGeeks CRM", friendlyName: "Authenticator app" });
    if (error || !data) throw new Error(error?.message ?? "Could not start setup");
    enrollment = { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
  }

  return (
    <MfaShell>
      <SetupStep name={profile.name ?? who} email={who} role={profile.role ?? null} next={next} enrollment={enrollment} alreadyOn={alreadyOn} />
    </MfaShell>
  );
}
