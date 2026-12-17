import { signIn } from "./actions";
import { LoginFields } from "./fields";
import { Icon } from "@/components/icons";

export const metadata = { title: "Sign in" };

// ?error= carries a code, never text, so a link cannot put its own words on the sign-in page
const ERRORS: Record<string, string> = {
  bad_login: "Wrong username or password.",
  link_invalid: "That link is invalid, has expired, or was replaced by a newer one. Use the newest email only, or ask for a new link (Forgot password? for email logins, an admin for username logins).",
  link_other_browser: "That older reset link only works in the browser where you asked for it. Click Forgot password? again and use the new email: it works in any browser.",
  reset_too_soon: "A reset email was sent a moment ago. Wait a minute, then use the newest email.",
  reset_needs_email: "Enter your email first, then click Forgot password.",
  reset_username: "Logins with a username can't be reset by email. Ask an admin for a new sign-in link.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string; sent?: string }> }) {
  const sp = await searchParams;
  return (
    <div className="login">
      <section className="left">
        <svg className="bg" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <g stroke="#ff5f1f" strokeWidth="1" fill="none" opacity=".5">
            <path d="M-20 120 L180 60 L340 200 L520 90 L640 260" /><path d="M60 420 L180 60" /><path d="M60 420 L340 200 L420 520 L180 640 L60 420" /><path d="M420 520 L640 260" /><path d="M180 640 L-20 760" /><path d="M420 520 L560 780" />
          </g>
          <g fill="#ff5f1f">
            <circle cx="180" cy="60" r="4" /><circle cx="340" cy="200" r="5" /><circle cx="60" cy="420" r="3" /><circle cx="420" cy="520" r="6" /><circle cx="180" cy="640" r="3" /><circle cx="520" cy="90" r="3" />
          </g>
        </svg>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.svg" alt="LeadsGeeks" />
        <div>
          <h1>Every client, every access, every report. <em>One place.</em></h1>
          <p className="tag-line">Local visibility. Real results. Better leads. This is the internal CRM for the customer success and backend teams.</p>
        </div>
        <p className="mono" style={{ color: "rgba(248,249,250,.45)" }}>INTERNAL · LEADSGEEKS CRM</p>
      </section>
      <section className="right">
        <form action={signIn} className="form">
          <h2>Sign in</h2>
          {sp.error ? <div className="banner bad"><Icon n="alert" /><div>{ERRORS[sp.error] ?? "Something went wrong. Try again."}</div></div> : null}
          {sp.sent ? <div className="banner info"><Icon n="info" /><div>Check your email for a link to set a new password (it can take a minute, and may land in spam). Only the newest link works: asking again cancels the earlier ones, so wait for the email instead of clicking again.</div></div> : null}
          <input type="hidden" name="next" value={sp.next ?? "/dashboard"} />
          <LoginFields />
          <p className="small muted" style={{ margin: 0 }}><Icon n="lock" size={13} style={{ display: "inline", verticalAlign: -2 }} /> Two-step verification is required for everyone: after your password you enter a code from Google Authenticator (or one of your backup codes).</p>
          <p className="small faint">Accounts are created by an admin. If you have no login yet, ask your admin for one.</p>
        </form>
      </section>
    </div>
  );
}
