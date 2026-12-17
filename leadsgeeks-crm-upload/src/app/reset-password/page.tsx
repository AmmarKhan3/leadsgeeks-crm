import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { changePassword, mfaState } from "@/lib/mfa";
import { Icon } from "@/components/icons";

export const metadata = { title: "Set password" };

const ERRORS: Record<string, string> = {
  short: "Use at least 10 characters.",
  failed: "That password could not be saved. Try a longer or different one.",
};

async function setPassword(formData: FormData) {
  "use server";
  const password = String(formData.get("password") ?? "");
  if (password.length < 10) redirect("/reset-password?error=short");
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?error=link_invalid");
  const error = await changePassword(supabase, user, password);
  if (error) redirect("/reset-password?error=failed");
  redirect("/dashboard");
}

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const sp = await searchParams;
  // someone who already has an authenticator proves it before choosing a new password
  const { state } = await mfaState();
  if (state === "signed-out") redirect("/login?error=link_invalid");
  if (state === "inactive") redirect("/deactivated");
  if (state === "verify") redirect("/mfa?next=/reset-password");
  return (
    <div className="login" style={{ gridTemplateColumns: "1fr" }}>
      <section className="right">
        <form action={setPassword} className="form card card-b" style={{ gap: 16 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="LeadsGeeks" style={{ width: 75, height: 32, filter: "invert(1)" }} />
          <h2>Set your password</h2>
          {sp.error ? <div className="banner bad"><Icon n="alert" /><div>{ERRORS[sp.error] ?? ERRORS.failed}</div></div> : null}
          <div className="field">
            <label htmlFor="password">New password</label>
            <input id="password" name="password" type="password" autoComplete="new-password" minLength={10} required />
            <span className="hint">At least 10 characters.</span>
          </div>
          <button className="btn primary block" type="submit">Save and continue</button>
        </form>
      </section>
    </div>
  );
}
