import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { changePassword, mfaState } from "@/lib/mfa";
import { Icon } from "@/components/icons";

export const metadata = { title: "Set password" };

async function setPassword(formData: FormData) {
  "use server";
  const password = String(formData.get("password") ?? "");
  if (password.length < 10) redirect("/reset-password?error=" + encodeURIComponent("Use at least 10 characters."));
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?error=" + encodeURIComponent("That link is invalid or has expired."));
  const error = await changePassword(supabase, user, password);
  if (error) redirect("/reset-password?error=" + encodeURIComponent(error));
  redirect("/dashboard");
}

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const sp = await searchParams;
  // someone who already has an authenticator proves it before choosing a new password
  if ((await mfaState()).state === "verify") redirect("/mfa?next=/reset-password");
  return (
    <div className="login" style={{ gridTemplateColumns: "1fr" }}>
      <section className="right">
        <form action={setPassword} className="form card card-b" style={{ gap: 16 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="LeadsGeeks" style={{ width: 75, height: 32, filter: "invert(1)" }} />
          <h2>Set your password</h2>
          {sp.error ? <div className="banner bad"><Icon n="alert" /><div>{sp.error}</div></div> : null}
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
