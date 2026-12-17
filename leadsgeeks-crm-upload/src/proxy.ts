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

  const {
    data: { user },
  } = await supabase.auth.getUser();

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
  if (!user) {
    if (isPublic) return response;
    return go("/login", path.startsWith("/mfa") || path === "/deactivated" ? undefined : path);
  }
  if (path === "/login") return go("/dashboard");
  if (isPublic || path.startsWith("/mfa") || path === "/deactivated") return response;

  // two-step verification gate (a deactivated person never passes mfa_ok(), so tell them instead of looping on /mfa)
  const hasFactor = (user.factors ?? []).some((f) => f.factor_type === "totp" && f.status === "verified");
  let passed = false;
  if (hasFactor) {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    passed = aal?.currentLevel === "aal2";
    if (!passed) {
      const { data: ok } = await supabase.rpc("mfa_ok");
      passed = ok === true;
    }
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
