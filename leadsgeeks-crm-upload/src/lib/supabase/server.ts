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

/**
 * The signed-in auth user, checked with Supabase once per request (the layout, the page and getProfile all
 * need it). For page renders only: a server action that changes the session reads it fresh.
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
  const user = await getAuthUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select("id, name, email, role, active, username, department").eq("id", user.id).maybeSingle();
  const me = (data as Profile | null) ?? null;
  return me?.active ? me : null;
});
