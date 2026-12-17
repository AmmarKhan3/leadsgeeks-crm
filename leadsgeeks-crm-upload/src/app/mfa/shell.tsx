import { signOut } from "@/app/login/actions";
import { Avatar } from "@/components/ui";

/** The login page's two-panel layout, with the two-step wording from the prototype. */
export function MfaShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="login">
      <section className="left">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.svg" alt="LeadsGeeks" />
        <div>
          <h1>One more step. <em>Every time.</em></h1>
          <p className="tag-line">Client logins, billing and reports live in here, so every sign-in needs your password and a code from your phone. No exceptions, admins included.</p>
        </div>
        <p className="mono" style={{ color: "rgba(248,249,250,.45)" }}>INTERNAL · TWO-STEP VERIFICATION REQUIRED</p>
      </section>
      <section className="right">{children}</section>
    </div>
  );
}

/** Who is signing in, with "Not you?" (signs out). Must sit inside a form. */
export function MfaWho({ name, email, role }: { name: string; email: string; role?: string | null }) {
  return (
    <div className="mfa-who">
      <Avatar name={name} role={role} size="sm" />
      <span><b>{name}</b><span className="small muted">{email}</span></span>
      <button className="link small" type="submit" formAction={signOut} formNoValidate>Not you?</button>
    </div>
  );
}
