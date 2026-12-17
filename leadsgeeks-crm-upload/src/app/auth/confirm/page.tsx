import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { Icon } from "@/components/icons";

export const metadata = { title: "Set your password" };

const TOKEN_RE = /^[A-Za-z0-9_-]{10,200}$/;
// recovery: "Forgot password?" and admin sign-in links; invite: the "set your password" invitation;
// email_change: confirming a new email address
const TYPES = ["recovery", "invite", "email_change"] as const;
type LinkType = (typeof TYPES)[number];
const linkType = (t: unknown): LinkType | null => (t == null || t === "" ? "recovery" : (TYPES as readonly unknown[]).includes(t) ? (t as LinkType) : null);

// One-time links land here: the invitation (Supabase "Invite user" template, type=invite), the emailed
// "Forgot password?" link ("Reset password" template, type=recovery), the sign-in links an admin or the team
// admin agent makes (type=recovery), and "Change email address" (type=email_change). The token is used only when the person clicks the button: mail scanners, Slack and WhatsApp
// open links to build previews, and a plain GET that used the token would burn it before the person saw it.
// It needs no cookie from earlier, so it works in whatever browser or email app opens the link.
async function openLink(formData: FormData) {
  "use server";
  const token_hash = String(formData.get("token_hash") ?? "");
  const type = linkType(formData.get("type"));
  if (!TOKEN_RE.test(token_hash) || !type) redirect("/login?error=link_invalid");
  const supabase = await createClient();
  if (type !== "email_change") await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  const { error } = await supabase.auth.verifyOtp({ type, token_hash });
  if (error) redirect("/login?error=link_invalid");
  // invite and recovery: choose a password next (then two-step setup or check); email change: back to the app
  redirect(type === "email_change" ? "/settings?msg=email" : "/reset-password");
}

export default async function ConfirmLinkPage({ searchParams }: { searchParams: Promise<{ token_hash?: string; type?: string; welcome?: string }> }) {
  const sp = await searchParams;
  const token_hash = sp.token_hash;
  const type = linkType(sp.type);
  if (!token_hash || !TOKEN_RE.test(token_hash) || !type) redirect("/login?error=link_invalid");
  // welcome=1: an invitation sent as a recovery link (the login was already confirmed); same token, invitation words
  const invite = type === "invite" || (type === "recovery" && sp.welcome === "1");
  const title = invite ? "Welcome to LeadsGeeks CRM" : type === "email_change" ? "Confirm your new email" : "Set your password";
  const text = invite
    ? "You've been invited to the LeadsGeeks CRM. Next you choose your password, then set up two-step verification with Google Authenticator (have your phone ready)."
    : type === "email_change"
      ? "Click Continue to confirm the new email address for your LeadsGeeks CRM login."
      : "This one-time link lets you choose a new password for the LeadsGeeks CRM. Then you confirm with Google Authenticator (or set it up, if this is your first sign-in).";
  return (
    <div className="login" style={{ gridTemplateColumns: "1fr" }}>
      <section className="right">
        <form action={openLink} className="form card card-b" style={{ gap: 16 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="LeadsGeeks" style={{ width: 75, height: 32, filter: "invert(1)" }} />
          <h2>{title}</h2>
          <input type="hidden" name="token_hash" value={token_hash} />
          <input type="hidden" name="type" value={type} />
          <p className="small muted" style={{ margin: 0 }}>{text}</p>
          <div className="banner info"><Icon n="lock" /><div className="small">The link works once, and only the newest one works: asking for another link cancels the earlier ones.{invite ? " If it has expired, click Forgot password? on the sign-in page." : ""}</div></div>
          <button className="btn primary block" type="submit">Continue</button>
        </form>
      </section>
    </div>
  );
}
