import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Refreshes the Supabase session cookie on every request, keeps signed-out visitors on the login page,
// and sends signed-in users who have not passed two-step verification to /mfa (or /mfa/setup when they
// have no authenticator yet). Deactivated people go to /deactivated. The database enforces the same
// rules through mfa_ok() in every policy.
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // The access token's signature is checked locally (ES256, the key is fetched once and cached), and an expired
  // token is refreshed here. The common case, a session that passed the authenticator (aal2), needs nothing else.
  const { data: cl } = await supabase.auth.getClaims();
  const claims = cl?.claims as { sub?: string; aal?: string } | undefined;
  const signedIn = !!claims?.sub;

  const path = request.nextUrl.pathname;
  // scheduled jobs check their own secret (CRON_SECRET) and have no signed-in user
  if (path.startsWith("/api/cron/")) return response;
  const isPublic = path.startsWith("/login") || path.startsWith("/auth") || path.startsWith("/reset-password");
  const go = (pathname: string, next?: string) => {
    const url = request.nextUrl.clone();
    url.pathname = pathname;
    url.search = "";
    if (next) url.searchParams.set("next", next);
    const r = NextResponse.redirect(url);
    response.cookies.getAll().forEach((c) => r.cookies.set(c));
    return r;
  };
  const toLogin = () => (isPublic ? response : go("/login", path.startsWith("/mfa") || path === "/deactivated" ? undefined : path));
  if (!signedIn) return toLogin();
  if (path === "/login") {
    // only when the session is really open: a token from a closed session (signed out, or ended by an admin) must
    // not bounce between /login and the app
    const { data: fresh } = await supabase.auth.getUser();
    return fresh.user ? go("/dashboard") : response;
  }
  if (isPublic || path.startsWith("/mfa") || path === "/deactivated") return response;
  if (claims.aal === "aal2") return response;

  // Not aal2 (an emailed or backup code, a trusted browser, or not passed yet): the earlier, fuller check.
  // A deactivated person never passes mfa_ok(), so tell them instead of looping on /mfa.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return toLogin();
  const hasFactor = (user.factors ?? []).some((f) => f.factor_type === "totp" && f.status === "verified");
  let passed = false;
  if (hasFactor) {
    const { data: ok } = await supabase.rpc("mfa_ok");
    passed = ok === true;
  }
  if (!passed) {
    const { data: active } = await supabase.rpc("my_active");
    if (active === false) return go("/deactivated");
    return go(hasFactor ? "/mfa" : "/mfa/setup", path);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|logo.svg|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
