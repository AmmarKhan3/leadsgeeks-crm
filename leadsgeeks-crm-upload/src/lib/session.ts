import "server-only";
import { createClient, getProfile, type Profile } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sessionPassed } from "@/lib/mfa";

/**
 * For server actions that go on to use the service role (which skips row level security):
 * the caller must be signed in, active, and in a session that passed two-step verification.
 */
export async function requireMember(): Promise<Profile> {
  const me = await getProfile();
  if (!me || !me.active) throw new Error("Not signed in");
  if (!(await sessionPassed(await createClient()))) throw new Error("Finish two-step verification first");
  return me;
}

export async function requireAdmin(): Promise<Profile> {
  const me = await requireMember();
  if (me.role !== "admin") throw new Error("Admins only");
  return me;
}

export type Notification = { user_id: string; type: string; text: string; account_id?: string | null };

/**
 * Writes in-app notifications. Browsers cannot insert notifications (no RLS insert policy), so only
 * server actions do, after their own permission checks (call requireMember / requireAdmin first).
 */
export async function notify(rows: Notification | Notification[]) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter((r) => r.user_id);
  if (!list.length) return;
  await createAdminClient().from("notifications").insert(list);
}
