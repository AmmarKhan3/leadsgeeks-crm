import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/mfa";

// Older links land here. Password-reset emails now use /auth/confirm (token_hash) or /auth/recover (tokens in
// the #fragment), which work in any browser; a ?code= link only works in the browser that asked for it,
// because the matching "code verifier" cookie lives there.
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const go = (path: string) => NextResponse.redirect(new URL(path, url.origin));

  // an email template that points here with a token_hash: show the click-to-continue page, so mail scanners
  // that open links cannot use the token up
  const tokenHash = url.searchParams.get("token_hash");
  if (tokenHash) {
    const q = new URLSearchParams({ token_hash: tokenHash, type: url.searchParams.get("type") ?? "recovery" });
    return go(`/auth/confirm?${q}`);
  }

  const code = url.searchParams.get("code");
  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return go(safeNext(url.searchParams.get("next")));
    if (error.code === "pkce_code_verifier_not_found") return go("/login?error=link_other_browser");
  }
  return go("/login?error=link_invalid");
}
