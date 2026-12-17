import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isInternalEmail } from "@/lib/usernames";
import { appUrl } from "@/lib/signin-link";
import { deliverSlack, type SlackOutcome, type SlackRecipient } from "@/lib/notify-core";

export const slackDmEnabled = () => !!process.env.SLACK_BOT_TOKEN;

type DmRow = { user_id: string; type: string; text: string; account_id?: string | null };

/**
 * Sends each notification to its person as a private Slack message from the CRM bot (SLACK_BOT_TOKEN).
 * Silent when the token is missing. Never throws. Deactivated people and people who switched the group off
 * in Settings get nothing. Called by notify() so the in-app inbox and Slack always match.
 */
export async function sendSlackDMs(rows: DmRow[]): Promise<SlackOutcome[]> {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token || !rows.length) return [];
  try {
    const admin = createAdminClient();
    const ids = [...new Set(rows.map((r) => r.user_id))];
    const { data } = await admin.from("profiles").select("id, email, active, slack_user_id, slack_checked_at, notify_prefs").in("id", ids);
    const byId = new Map(((data ?? []) as SlackRecipient[]).map((p) => [p.id, p]));
    const items = rows.flatMap((n) => {
      const recipient = byId.get(n.user_id);
      return recipient ? [{ recipient, notification: n }] : [];
    });
    return await deliverSlack(items, {
      token,
      appUrl: appUrl(),
      fetch,
      isUndeliverableEmail: isInternalEmail,
      saveSlackId: async (id, slackId) => {
        await admin.from("profiles").update({ slack_user_id: slackId, slack_checked_at: new Date().toISOString() }).eq("id", id);
      },
    });
  } catch {
    return []; // Slack (or the lookup) failing must never break the action that triggered it
  }
}

/**
 * Optional company channel post (SLACK_WEBHOOK_URL), used only for "new account created". Off when the
 * variable is not set or an admin switched it off in Settings. Never includes billing amounts or logins.
 */
export async function postCompanyChannel(text: string, accountId?: string) {
  const url = process.env.SLACK_WEBHOOK_URL;
  if (!url) return;
  try {
    const supabase = await createClient();
    const { data } = await supabase.from("app_settings").select("value").eq("key", "slack").maybeSingle();
    const enabled = (data?.value as { enabled?: boolean } | null)?.enabled ?? true;
    if (!enabled) return;
    const link = accountId ? ` <${appUrl()}/accounts/${accountId}|Open in CRM>` : "";
    await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: text + link }), signal: AbortSignal.timeout(8000) });
  } catch {
    // Slack being down must never break the action that triggered it.
  }
}
