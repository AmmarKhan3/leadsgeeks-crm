import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { safeNext, verifiedTotp } from "@/lib/mfa";
import { setupEnrollment } from "@/lib/totp-setup";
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

  // reloads and retries keep the same QR code and key (a new one each time left phones holding an old key)
  const enrollment = alreadyOn ? null : await setupEnrollment(supabase, user);

  return (
    <MfaShell>
      <SetupStep name={profile.name ?? who} email={who} role={profile.role ?? null} next={next} enrollment={enrollment} alreadyOn={alreadyOn} />
    </MfaShell>
  );
}
