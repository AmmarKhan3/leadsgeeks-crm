import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { itemLabel, waitingOnClient } from "@/lib/constants";
import { sendSlackDMs } from "@/lib/slack";
import type { RInput, RunDeps } from "@/lib/reminders-core";
import { readFollowUpStats, type FuStatsRow } from "@/lib/followups-core";

/** Whether an admin switched the daily reminders on (they ship off). */
export async function remindersOn() {
  const { data } = await createAdminClient().from("app_settings").select("value").eq("key", "reminders").maybeSingle();
  return (data?.value as { enabled?: boolean } | null)?.enabled === true;
}

/** Everything the reminders need, read with the server key (the cron job has no signed-in person). */
export async function loadReminderInput(): Promise<RInput> {
  const admin = createAdminClient();
  const [{ data: people }, { data: accounts }, { data: reports }, { data: access }, { data: start }, { data: once }] = await Promise.all([
    admin.from("profiles").select("id, name, role, active, notify_prefs"),
    admin.from("accounts").select("id, business, status, approval, client_since, report_due_day, cs_id, lead_id, backend:account_backend(user_id, specialty)"),
    admin.from("reports").select("account_id, month").gte("month", new Date(Date.now() - 100 * 86400000).toISOString().slice(0, 10)),
    admin.from("checklist_items").select("account_id, item_key, updated_at").eq("status", "requested"),
    admin.from("app_settings").select("value").eq("key", "counting_from").maybeSingle(),
    admin.from("reminder_log").select("key").eq("kind", "late"),
  ]);
  // each person's latest daily message of the last 3 days (one row per person per day, so a few dozen rows)
  const { data: digests } = await admin.from("reminder_log").select("user_id, created_at").eq("kind", "digest").gte("created_at", new Date(Date.now() - 3 * 86400000).toISOString());
  const lastDigest = new Map<string, string>();
  for (const r of digests ?? []) if (!lastDigest.has(r.user_id) || r.created_at > lastDigest.get(r.user_id)!) lastDigest.set(r.user_id, r.created_at);
  // follow-ups: one row per client (latest contact, recent days, clock; never a summary), page by page. If the read
  // fails, today's messages carry no follow-up lines rather than false "no contact" ones.
  const followUps = await readFollowUpStats(
    async (from, to) => {
      const { data, error } = await admin.rpc("follow_up_reminder_stats").range(from, to);
      return { data: data as FuStatsRow[] | null, error };
    },
    (code) => console.error(`reminders: follow-ups could not be read (${code}); sent without follow-up lines`),
  );
  return {
    people: (people ?? []).map((p) => ({ id: p.id, name: p.name, role: p.role, active: p.active, remind_at: (p.notify_prefs as { remind_at?: unknown } | null)?.remind_at })),
    accounts: (accounts ?? []).map((a) => ({ ...a, client_since: a.client_since ?? "9999-12-31", backend: (a.backend as unknown as { user_id: string; specialty: string }[]) ?? [] })),
    uploaded: new Set((reports ?? []).map((r) => `${r.account_id}:${String(r.month).slice(0, 7)}`)),
    // only access asked of the client; a setup item (the AI chatbot among them) "requested" is the client asking us
    access: (access ?? []).filter((x) => waitingOnClient(x.item_key, "requested")).map((x) => ({ account_id: x.account_id, label: itemLabel(x.item_key), since: String(x.updated_at).slice(0, 10) })),
    countingFrom: typeof start?.value === "string" ? start.value : undefined,
    sentOnce: new Set((once ?? []).map((o) => o.key as string)),
    followUps,
    lastDigest,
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
