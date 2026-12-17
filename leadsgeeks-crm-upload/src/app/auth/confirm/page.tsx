import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { Icon } from "@/components/icons";

export const metadata = { title: "Sign-in link" };

// One-time sign-in links made by an admin (or the team admin agent) land here. The token is used only when
// the person clicks the button: Slack and WhatsApp open links to build previews, and a plain GET that used
// the token would burn it before the person ever saw it.
async function openLink(formData: FormData) {
  "use server";
  const token_hash = String(formData.get("token_hash") ?? "");
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(token_hash)) redirect("/login?error=link_invalid");
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  const { error } = await supabase.auth.verifyOtp({ type: "recovery", token_hash });
  if (error) redirect("/login?error=link_invalid");
  redirect("/reset-password");
}

export default async function ConfirmLinkPage({ searchParams }: { searchParams: Promise<{ token_hash?: string }> }) {
  const { token_hash } = await searchParams;
  if (!token_hash) redirect("/login?error=link_invalid");
  return (
    <div className="login" style={{ gridTemplateColumns: "1fr" }}>
      <section className="right">
        <form action={openLink} className="form card card-b" style={{ gap: 16 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="LeadsGeeks" style={{ width: 75, height: 32, filter: "invert(1)" }} />
          <h2>Welcome to the LeadsGeeks CRM</h2>
          <input type="hidden" name="token_hash" value={token_hash} />
          <p className="small muted" style={{ margin: 0 }}>This one-time link lets you choose your password. After that you set up two-step verification with Google Authenticator.</p>
          <div className="banner info"><Icon n="lock" /><div className="small">The link works once. If it has expired, ask an admin for a new one.</div></div>
          <button className="btn primary block" type="submit">Continue</button>
        </form>
      </section>
    </div>
  );
}
