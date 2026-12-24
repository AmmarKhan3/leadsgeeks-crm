"use server";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "@/lib/session";
import { sendSlackDMs, slackDmEnabled } from "@/lib/slack";
import { audienceLabel, cleanMessage, isSendKey, readAudience, resolveAudience, statusOf, type Audience, type ClientTeam, type Person } from "@/lib/broadcast-core";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const UUID = /^[0-9a-f-]{36}$/i;
const KNOWN = ["Write a message", "Keep the message to 500 characters", "Pick at least one person", "None of those people are active", "That client does not exist", "Only admins send notifications"];
const safe = (e: unknown) => {
  const m = String((e as { message?: string })?.message ?? "");
  return KNOWN.includes(m) || m === "Admins only" ? m : "That did not work. Try again.";
};

async function audienceFor(a: Audience): Promise<{ people: Person[]; team: ClientTeam | null }> {
  const admin = createAdminClient();
  const { data } = await admin.from("profiles").select("id, name, role, active").eq("active", true);
  let team: ClientTeam | null = null;
  if (a.kind === "team") {
    const { data: acc } = await admin.from("accounts").select("business, cs_id, lead_id, sales_id, backend:account_backend(user_id)").eq("id", a.accountId).maybeSingle();
    if (acc) team = { business: acc.business, cs_id: acc.cs_id, lead_id: acc.lead_id, sales_id: acc.sales_id, backend: ((acc.backend as unknown as { user_id: string }[]) ?? []).map((b) => b.user_id) };
  }
  return { people: resolveAudience(a, (data ?? []) as Person[], team), team };
}

/** The exact list of people a message would go to, before anything is sent. Admins only. */
export async function previewRecipients(kind: string, value: string): Promise<Result<{ people: { id: string; name: string; role: string }[]; label: string }>> {
  try {
    await requireAdmin();
    const a = readAudience(kind, value);
    if (!a) return { ok: false, error: "Pick who it goes to" };
    const { people, team } = await audienceFor(a);
    if (!people.length) return { ok: false, error: "Nobody active matches that choice" };
    return { ok: true, people: people.map(({ id, name, role }) => ({ id, name, role })), label: audienceLabel(a, team, people.length) };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}

/** Slack for these people (the bell is already there), then each person's result is recorded. */
async function deliver(broadcastId: string, userIds: string[], text: string, accountId: string | null) {
  const admin = createAdminClient();
  const bot = slackDmEnabled();
  let outcomes: Awaited<ReturnType<typeof sendSlackDMs>> = [];
  try {
    outcomes = bot ? await sendSlackDMs(userIds.map((user_id) => ({ user_id, type: "broadcast", text, account_id: accountId }))) : [];
  } catch {
    outcomes = [];
  }
  for (const id of userIds) {
    const status = statusOf(outcomes.find((o) => o.user_id === id), bot);
    const { data: cur } = await admin.from("broadcast_recipients").select("attempts").eq("broadcast_id", broadcastId).eq("user_id", id).maybeSingle();
    await admin.from("broadcast_recipients").update({ status, attempts: (cur?.attempts ?? 0) + 1, updated_at: new Date().toISOString() }).eq("broadcast_id", broadcastId).eq("user_id", id);
  }
}

/**
 * Sends an admin's message: the bell and a private Slack message to each person, whatever their own settings say.
 * The send key comes from the form, so a double click or a resend makes one broadcast; the second call only
 * returns the first one. The list of people is worked out again here, never taken from the browser as is.
 */
export async function sendBroadcast(key: string, message: string, kind: string, value: string, accountId: string): Promise<Result<{ id: string; existed: boolean; count: number }>> {
  try {
    const me = await requireAdmin();
    if (!isSendKey(key)) return { ok: false, error: "Reload the page and try again" };
    const m = cleanMessage(message);
    if (!m.ok) return { ok: false, error: m.error };
    const a = readAudience(kind, value);
    if (!a) return { ok: false, error: "Pick who it goes to" };
    const button = a.kind === "team" ? a.accountId : UUID.test(accountId) ? accountId : null;
    const { people, team } = await audienceFor(a);
    if (!people.length) return { ok: false, error: "Nobody active matches that choice" };

    const supabase = await createClient();
    const { data, error } = await supabase
      .rpc("create_broadcast", { p_key: key, p_message: m.text, p_account: button, p_audience: audienceLabel(a, team, people.length), p_users: people.map((p) => p.id) })
      .single();
    if (error || !data) return { ok: false, error: safe(error) };
    const r = data as { id: string; existed: boolean; recipients: number };
    if (r.existed) return { ok: true, id: r.id, existed: true, count: r.recipients };

    const admin = createAdminClient();
    const { data: rows } = await admin.from("broadcast_recipients").select("user_id").eq("broadcast_id", r.id);
    const ids = (rows ?? []).map((x) => x.user_id as string);
    const text = `${me.name}: ${m.text}`;
    await admin.from("notifications").insert(ids.map((user_id) => ({ user_id, type: "broadcast", text, account_id: button })));
    after(() => deliver(r.id, ids, text, button));
    revalidatePath("/notifications/send");
    return { ok: true, id: r.id, existed: false, count: ids.length };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}

/** "Try again" for the people whose Slack message failed (only them; the bell is not sent twice). */
export async function retryFailed(broadcastId: string): Promise<Result<{ count: number }>> {
  try {
    await requireAdmin();
    if (!UUID.test(broadcastId)) return { ok: false, error: "That did not work. Try again." };
    const supabase = await createClient();
    const { data: b } = await supabase.from("broadcasts").select("id, message, account_id, by:profiles!broadcasts_created_by_fkey(name)").eq("id", broadcastId).maybeSingle();
    if (!b) return { ok: false, error: "That did not work. Try again." };
    // claim the failed rows (and any stuck in "sending" for 10 minutes) so a second click finds none
    const stuck = new Date(Date.now() - 10 * 60_000).toISOString();
    const { data: claimed } = await createAdminClient()
      .from("broadcast_recipients")
      .update({ status: "sending", updated_at: new Date().toISOString() })
      .eq("broadcast_id", broadcastId)
      .or(`status.eq.failed,and(status.eq.sending,updated_at.lt.${stuck})`)
      .select("user_id");
    const ids = (claimed ?? []).map((x) => x.user_id as string);
    if (ids.length) {
      const name = (b.by as unknown as { name: string } | null)?.name ?? "An admin";
      after(() => deliver(broadcastId, ids, `${name}: ${b.message}`, (b.account_id as string | null) ?? null));
    }
    revalidatePath("/notifications/send");
    return { ok: true, count: ids.length };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}
