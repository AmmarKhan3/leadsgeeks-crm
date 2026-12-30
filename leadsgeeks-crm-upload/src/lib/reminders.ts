import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { itemLabel, waitingOnClient } from "@/lib/constants";
import { sendSlackDMs } from "@/lib/slack";
import type { RInput, RunDeps } from "@/lib/reminders-core";
import type { FuStats } from "@/lib/followups-core";

/** Whether an admin switched the daily reminders on (they ship off). */
export async function remindersOn() {
  const { data } = await createAdminClient().from("app_settings").select("value").eq("key", "reminders").maybeSingle();
  return (data?.value as { enabled?: boolean } | null)?.enabled === true;
}

/** Everything the reminders need, read with the server key (the cron job has no signed-in person). */
export async function loadReminderInput(): Promise<RInput> {
  const admin = createAdminClient();
  const since = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  const [{ data: people }, { data: accounts }, { data: reports }, { data: access }, { data: start }, { data: once }, { data: fu }, { data: fuLast }, { data: clock }] = await Promise.all([
    admin.from("profiles").select("id, name, role, active, notify_prefs"),
    admin.from("accounts").select("id, business, status, approval, client_since, report_due_day, cs_id, lead_id, backend:account_backend(user_id, specialty)"),
    admin.from("reports").select("account_id, month").gte("month", new Date(Date.now() - 100 * 86400000).toISOString().slice(0, 10)),
    admin.from("checklist_items").select("account_id, item_key, updated_at").eq("status", "requested"),
    admin.from("app_settings").select("value").eq("key", "counting_from").maybeSingle(),
    admin.from("reminder_log").select("key").eq("kind", "late"),
    // follow-ups: the contacts of the last 45 days, the latest per client, and the clock (never the summaries)
    admin.from("follow_ups").select("account_id, contact_on").is("removed_at", null).gte("contact_on", since),
    admin.rpc("follow_up_last_days"),
    admin.from("follow_up_clock").select("account_id, counts_from, first_reminder, created_at, id").order("created_at").order("id"),
  ]);
  const followUps = new Map<string, FuStats>();
  const fuOf = (id: string) => followUps.get(id) ?? (followUps.set(id, { last_on: null, recent: [], counts_from: null, first_reminder: null }), followUps.get(id)!);
  for (const r of clock ?? []) Object.assign(fuOf(r.account_id), { counts_from: r.counts_from, first_reminder: r.first_reminder }); // the latest wins
  for (const r of fu ?? []) fuOf(r.account_id).recent.push(r.contact_on);
  for (const r of (fuLast as { account_id: string; last_on: string }[] | null) ?? []) fuOf(r.account_id).last_on = r.last_on;
  return {
    people: (people ?? []).map((p) => ({ id: p.id, name: p.name, role: p.role, active: p.active, remind_at: (p.notify_prefs as { remind_at?: unknown } | null)?.remind_at })),
    accounts: (accounts ?? []).map((a) => ({ ...a, client_since: a.client_since ?? "9999-12-31", backend: (a.backend as unknown as { user_id: string; specialty: string }[]) ?? [] })),
    uploaded: new Set((reports ?? []).map((r) => `${r.account_id}:${String(r.month).slice(0, 7)}`)),
    // only access asked of the client; a setup item (the AI chatbot among them) "requested" is the client asking us
    access: (access ?? []).filter((x) => waitingOnClient(x.item_key, "requested")).map((x) => ({ account_id: x.account_id, label: itemLabel(x.item_key), since: String(x.updated_at).slice(0, 10) })),
    countingFrom: typeof start?.value === "string" ? start.value : undefined,
    sentOnce: new Set((once ?? []).map((o) => o.key as string)),
    followUps,
  };
}

/** The real claim, bell and Slack for runReminders(). */
export function reminderDeps(): RunDeps {
  const admin = createAdminClient();
  return {
    claim: async (key, d) => {
      const { data, error } = await admin.from("reminder_log").upsert({ key, user_id: d.user_id, kind: "digest", sent_on: d.date }, { onConflict: "key", ignoreDuplicates: true }).select("key");
      if (error || !data?.length) return false;
      if (d.onceKeys.length)
        await admin.from("reminder_log").upsert(d.onceKeys.map((k) => ({ key: k, user_id: d.user_id, kind: "late", sent_on: d.date })), { onConflict: "key", ignoreDuplicates: true });
      return true;
    },
    release: async (keys) => {
      await admin.from("reminder_log").delete().in("key", keys);
    },
    bell: async (d) => {
      const { error } = await admin.from("notifications").insert({ user_id: d.user_id, type: "reminder", text: d.text, account_id: d.accountId });
      if (error) throw new Error("bell failed");
    },
    slack: async (d) => {
      await sendSlackDMs([{ user_id: d.user_id, type: "reminder", text: d.text, account_id: d.accountId }]);
    },
  };
}
