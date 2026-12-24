import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { cache } from "react";
import type { Role } from "@/lib/constants";

export async function createClient() {
  const cookieStore = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Called from a Server Component: the proxy refreshes sessions, so this is safe to ignore.
        }
      },
    },
  });
}

export type Profile = {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  username: string | null;
  department: string | null;
};

/** What a verified access token says about the signed-in person. */
export type AuthClaims = { sub: string; email?: string; aal?: "aal1" | "aal2"; session_id?: string };

/**
 * The signed-in person, from the access token's signature (checked locally against the project's ES256 key, which
 * supabase-js fetches once and caches), so a page render does not wait on Supabase. Cached per request.
 * The database still decides what they may read: every policy checks an active profile and two-step pass itself.
 * Expired tokens are refreshed by the proxy before the page renders.
 */
export const getAuthClaims = cache(async (): Promise<AuthClaims | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const c = data?.claims as AuthClaims | undefined;
  return !error && c?.sub ? c : null;
});

/**
 * Is this sign-in session still open? A token stays valid until it expires even after sign-out, but signing out
 * closes the session in the database (session_live(), migration 0015). Asked once per request, alongside the
 * other checks, so it adds no wait of its own.
 */
export const sessionLive = cache(async (): Promise<boolean> => {
  const supabase = await createClient();
  const { data } = await supabase.rpc("session_live");
  return data === true;
});

/**
 * The signed-in auth user, read fresh from Supabase (with their authenticators). Once per request. For the
 * two-step pages and the few renders that need the authenticator list; a server action that changes the
 * session reads it itself.
 */
export const getAuthUser = cache(async () => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
});

/** Signed-in user's profile, or null (also null when deactivated). Cached per request. */
export const getProfile = cache(async (): Promise<Profile | null> => {
  const claims = await getAuthClaims();
  if (!claims) return null;
  const supabase = await createClient();
  const [{ data }, live] = await Promise.all([supabase.from("profiles").select("id, name, email, role, active, username, department").eq("id", claims.sub).maybeSingle(), sessionLive()]);
  const me = (data as Profile | null) ?? null;
  return live && me?.active ? me : null;
});
