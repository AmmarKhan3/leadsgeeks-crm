import { FinishRecovery } from "./finish";

export const metadata = { title: "Set your password" };

// The emailed "Forgot password?" link lands here when Supabase uses its default email template: Supabase
// checks the link, then sends the browser here with the sign-in tokens after the # (implicit flow). Unlike the
// old ?code= link, this needs nothing stored in the browser that asked, so it works in any browser or email
// app. (With the recommended template the email goes to /auth/confirm instead; see SETUP.md.)
export default function RecoverPage() {
  return (
    <div className="login" style={{ gridTemplateColumns: "1fr" }}>
      <section className="right">
        <div className="form card card-b" style={{ gap: 16 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="LeadsGeeks" style={{ width: 75, height: 32, filter: "invert(1)" }} />
          <h2>Set your password</h2>
          <FinishRecovery />
        </div>
      </section>
    </div>
  );
}
