import { redirect } from "next/navigation";
import { mfaState } from "@/lib/mfa";
import { signOut } from "@/app/login/actions";
import { MfaShell } from "@/app/mfa/shell";
import { Icon } from "@/components/icons";

export const metadata = { title: "Account deactivated" };

/** Shown to signed-in people whose account an admin deactivated. The database already gives them nothing. */
export default async function DeactivatedPage() {
  const { state } = await mfaState();
  if (state === "signed-out") redirect("/login");
  if (state !== "inactive") redirect("/dashboard");
  return (
    <MfaShell>
      <form action={signOut} className="form">
        <h2>Account deactivated</h2>
        <div className="banner warn"><Icon n="lock" /><div className="small">Your access to the LeadsGeeks CRM is switched off. Ask an admin to reactivate it.</div></div>
        <button className="btn primary block" type="submit">Sign out</button>
      </form>
    </MfaShell>
  );
}
