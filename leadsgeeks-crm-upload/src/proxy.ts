import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Refreshes the Supabase session cookie on every request, keeps signed-out visitors on the login page,
// and sends signed-in users who have not passed two-step verification to /mfa (or /mfa/setup when they
// have no authenticator yet). The database enforces the same rule through mfa_ok() in every policy.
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
    return go("/login", path.startsWith("/mfa") ? undefined : path);
  }
  if (path === "/login") return go("/dashboard");
  if (isPublic || path.startsWith("/mfa")) return response;

  // two-step verification gate
  const hasFactor = (user.factors ?? []).some((f) => f.factor_type === "totp" && f.status === "verified");
  if (!hasFactor) return go("/mfa/setup", path);
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel !== "aal2") {
    const { data: ok } = await supabase.rpc("mfa_ok");
    if (ok !== true) return go("/mfa", path);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|logo.svg|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
