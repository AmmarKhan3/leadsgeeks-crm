import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { Icon } from "@/components/icons";

export const metadata = { title: "Set your password" };

const TOKEN_RE = /^[A-Za-z0-9_-]{10,200}$/;

// One-time password links land here: the emailed "Forgot password?" link (Supabase "Reset password" template
// pointing at /auth/confirm?token_hash=...&type=recovery) and the sign-in links an admin or the team admin
// agent makes. The token is used only when the person clicks the button: mail scanners, Slack and WhatsApp
// open links to build previews, and a plain GET that used the token would burn it before the person saw it.
// It needs no cookie from earlier, so it works in whatever browser or email app opens the link.
async function openLink(formData: FormData) {
  "use server";
  const token_hash = String(formData.get("token_hash") ?? "");
  if (!TOKEN_RE.test(token_hash)) redirect("/login?error=link_invalid");
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  const { error } = await supabase.auth.verifyOtp({ type: "recovery", token_hash });
  if (error) redirect("/login?error=link_invalid");
  redirect("/reset-password");
}

export default async function ConfirmLinkPage({ searchParams }: { searchParams: Promise<{ token_hash?: string; type?: string }> }) {
  const { token_hash, type } = await searchParams;
  // only password links come here; anything else is not ours
  if (!token_hash || !TOKEN_RE.test(token_hash) || (type && type !== "recovery")) redirect("/login?error=link_invalid");
  return (
    <div className="login" style={{ gridTemplateColumns: "1fr" }}>
      <section className="right">
        <form action={openLink} className="form card card-b" style={{ gap: 16 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="LeadsGeeks" style={{ width: 75, height: 32, filter: "invert(1)" }} />
          <h2>Set your password</h2>
          <input type="hidden" name="token_hash" value={token_hash} />
          <p className="small muted" style={{ margin: 0 }}>This one-time link lets you choose a new password for the LeadsGeeks CRM. Then you confirm with Google Authenticator (or set it up, if this is your first sign-in).</p>
          <div className="banner info"><Icon n="lock" /><div className="small">The link works once, and only the newest one works: asking for another link cancels the earlier ones.</div></div>
          <button className="btn primary block" type="submit">Continue</button>
        </form>
      </section>
    </div>
  );
}
