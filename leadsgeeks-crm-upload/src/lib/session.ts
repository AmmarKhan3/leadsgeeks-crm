import "server-only";
import { createClient, getProfile, type Profile } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sessionPassed } from "@/lib/mfa";
import { after } from "next/server";
import { sendSlackDMs, slackDmEnabled } from "@/lib/slack";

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
 * Writes in-app notifications and sends the same ones to each person privately in Slack. Browsers cannot insert
 * notifications (no RLS insert policy), so only server code does, after its own permission checks (call
 * requireMember / requireAdmin first). The Slack messages go out after the response (Next's after()), unless
 * `wait` is set (the daily cron job), and a Slack failure never breaks the action.
 *
 * Text rule: notifications never contain client passwords or billing amounts (they go to Slack too).
 */
export async function notify(rows: Notification | Notification[], opts: { wait?: boolean } = {}) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter((r) => r.user_id);
  if (!list.length) return;
  await createAdminClient().from("notifications").insert(list);
  if (!slackDmEnabled()) return;
  if (opts.wait) await sendSlackDMs(list);
  else after(() => sendSlackDMs(list));
}

/**
 * "You became … on <account>" notifications for the people newly put in an account's slots (never yourself).
 * `created` words them as part of a new account.
 */
export function assignmentNotes(
  me: { id: string; name: string },
  business: string,
  accountId: string,
  slots: { cs?: string | null; lead?: string | null; sales?: string | null; backend?: { user_id: string; specialty: string }[] },
  created = false,
): Notification[] {
  const roles = new Map<string, string[]>();
  const add = (id: string | null | undefined, what: string) => {
    if (!id || id === me.id) return;
    roles.set(id, [...(roles.get(id) ?? []), what]);
  };
  add(slots.cs, "CS owner");
  add(slots.lead, "team lead");
  add(slots.sales, "sales rep");
  const be = new Map<string, string[]>();
  for (const b of slots.backend ?? []) be.set(b.user_id, [...(be.get(b.user_id) ?? []), b.specialty]);
  be.forEach((sp, id) => add(id, `backend (${sp.join(", ")})`));
  return [...roles].map(([user_id, what]) => ({
    user_id,
    type: "assigned",
    text: created
      ? `${me.name} created ${business} and made you ${what.join(" and ")}`
      : `${me.name} made you ${what.join(" and ")} on ${business}`,
    account_id: accountId,
  }));
}
