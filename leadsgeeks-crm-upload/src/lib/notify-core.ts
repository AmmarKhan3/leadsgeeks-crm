// Pure notification helpers: which settings group a notification belongs to, who was @mentioned in a note,
// what the Slack direct message looks like, and how it is delivered. No imports, no environment reads, so the
// unit tests in tests/ run these directly (with a mocked fetch) and server code wires in the real pieces.

export type NotifyGroup = "tags" | "assignments" | "approvals" | "reports";

export const NOTIFY_GROUPS: { key: NotifyGroup; label: string; hint: string }[] = [
  { key: "tags", label: "Tags and requests", hint: "You're @mentioned in a note, a request is assigned to you, or a request you made is done" },
  { key: "assignments", label: "Account assignments", hint: "You're made CS owner, team lead, backend or sales rep on an account, or an account is created by you or for you" },
  { key: "approvals", label: "Approvals", hint: "Accounts waiting for approval (admins), or your account was approved or rejected" },
  { key: "reports", label: "Reports and payments", hint: "A monthly report is uploaded, and your daily reminders" },
];

/** Notification type -> settings group. Types without a group (security) stay in the in-app inbox only. */
const GROUP_OF: Record<string, NotifyGroup> = {
  mention: "tags",
  request: "tags",
  request_done: "tags",
  assigned: "assignments",
  created: "assignments",
  approval: "approvals",
  report: "reports",
  payment: "reports",
  reminder: "reports",
};
export const groupOf = (type: string): NotifyGroup | null => GROUP_OF[type] ?? null;

/**
 * Password requests and their decisions: always sent (bell and Slack), whatever the person's settings say, because
 * someone is waiting on them. An admin's "Send notification" message too. Deactivated people still get nothing.
 */
export const ALWAYS_SEND = new Set(["login_request", "login_decision", "broadcast"]);

/** Where a notification opens: password requests go to the requests list, decisions to the client's logins. */
export function notificationHref(n: { type: string; account_id?: string | null }): string {
  if (n.type === "login_request") return "/logins?tab=requests";
  if (n.type === "login_decision" && n.account_id) return `/accounts/${encodeURIComponent(n.account_id)}?tab=logins`;
  return n.account_id ? `/accounts/${encodeURIComponent(n.account_id)}` : "/notifications";
}

export type NotifyPrefs = Partial<Record<NotifyGroup | "slack", boolean>> & { remind_at?: string };

/** A missing setting means on. */
export function wantsSlack(prefs: NotifyPrefs | null | undefined, group: NotifyGroup | null, type?: string): boolean {
  if (type && ALWAYS_SEND.has(type)) return true;
  if (!group) return false;
  const p = prefs ?? {};
  return p.slack !== false && p[group] !== false;
}

// ---------------------------------------------------------------- @mentions

export type Mentionable = { id: string; name: string; username?: string | null };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Who is tagged in a note. A tag is "@" followed by a person's username (@sara.ali), full name (@Sara Ali) or
 * first name (@Sara, only when no one else on the list shares it). Case does not matter. Returns profile ids.
 */
export function findMentions(body: string, people: Mentionable[]): string[] {
  if (!body.includes("@")) return [];
  const firstCount = new Map<string, number>();
  for (const p of people) {
    const f = p.name.trim().split(/\s+/)[0]?.toLowerCase();
    if (f) firstCount.set(f, (firstCount.get(f) ?? 0) + 1);
  }
  const found = new Set<string>();
  for (const p of people) {
    const handles = [p.name.trim().replace(/\s+/g, " ")];
    if (p.username) handles.push(p.username);
    const first = p.name.trim().split(/\s+/)[0];
    if (first && firstCount.get(first.toLowerCase()) === 1) handles.push(first);
    for (const h of handles) {
      if (!h) continue;
      // "@" at the start or after a non-word character (so emails like a@sara.ali.com don't count),
      // and the handle must end at a non-word character (so @Sara does not match @Sarah)
      const re = new RegExp(`(^|[^\\w@.])@${esc(h).replace(/ /g, "\\s+")}(?![\\w])`, "i");
      if (re.test(body)) {
        found.add(p.id);
        break;
      }
    }
  }
  return [...found];
}

// ---------------------------------------------------------------- Slack message

/** Slack mrkdwn needs &, < and > escaped; nothing a person typed can become a link or a mention. */
export const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const EMOJI: Record<string, string> = {
  mention: ":speech_balloon:",
  request: ":memo:",
  request_done: ":white_check_mark:",
  assigned: ":busts_in_silhouette:",
  created: ":new:",
  approval: ":hourglass_flowing_sand:",
  report: ":page_facing_up:",
  payment: ":warning:",
  login_request: ":lock:",
  login_decision: ":key:",
  broadcast: ":mega:",
  reminder: ":alarm_clock:",
};

export type SlackMessage = { text: string; blocks: unknown[] };

/**
 * The direct message for one notification: the same sentence the in-app inbox shows, and an "Open in CRM" button
 * to the exact account (or the inbox when the notification is not about an account).
 */
export function buildSlackMessage(n: { type: string; text: string; account_id?: string | null }, appUrl: string): SlackMessage {
  const base = appUrl.replace(/\/+$/, "");
  const url = `${base}${notificationHref(n)}`;
  const line = `${EMOJI[n.type] ?? ":bell:"} ${slackEscape(n.text)}`;
  return {
    text: `${n.text} · Open in CRM: ${url}`,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: line } },
      {
        type: "actions",
        elements: [{ type: "button", text: { type: "plain_text", text: "Open in CRM", emoji: false }, url, action_id: "open_in_crm" }],
      },
    ],
  };
}

// ---------------------------------------------------------------- delivery

export type SlackRecipient = {
  id: string;
  email: string;
  active: boolean;
  slack_user_id: string | null;
  slack_checked_at: string | null;
  notify_prefs: NotifyPrefs | null;
};

export type SlackDeps = {
  token: string;
  appUrl: string;
  fetch: typeof fetch;
  /** Remember the Slack id found for a person (null = looked up, nobody found). */
  saveSlackId: (profileId: string, slackId: string | null) => Promise<void>;
  now?: () => number;
  /** Addresses Slack can never know (the old internal username logins). */
  isUndeliverableEmail?: (email: string) => boolean;
};

export type SlackOutcome = { user_id: string; status: "sent" | "skipped" | "not_found" | "failed"; why?: string };

const RETRY_LOOKUP_MS = 24 * 3600 * 1000;

async function slackCall(deps: SlackDeps, method: string, body: Record<string, unknown> | null, query?: Record<string, string>) {
  const url = `https://slack.com/api/${method}${query ? `?${new URLSearchParams(query)}` : ""}`;
  const res = await deps.fetch(url, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${deps.token}`, ...(body ? { "Content-Type": "application/json; charset=utf-8" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  const json = (await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))) as Record<string, unknown> & { ok?: boolean; error?: string };
  return json;
}

/** Finds the person's Slack id: the cached one, else users.lookupByEmail (at most once a day while not found). */
export async function resolveSlackId(r: SlackRecipient, deps: SlackDeps): Promise<string | null> {
  if (r.slack_user_id) return r.slack_user_id;
  if (!r.email || deps.isUndeliverableEmail?.(r.email)) return null;
  const now = deps.now?.() ?? Date.now();
  if (r.slack_checked_at && now - Date.parse(r.slack_checked_at) < RETRY_LOOKUP_MS) return null;
  const j = await slackCall(deps, "users.lookupByEmail", null, { email: r.email });
  const user = j.user as { id?: string; deleted?: boolean; is_bot?: boolean } | undefined;
  const id = j.ok && user?.id && !user.deleted && !user.is_bot ? user.id : null;
  if (j.ok || j.error === "users_not_found") await deps.saveSlackId(r.id, id);
  else throw new Error(j.error ?? "lookup failed");
  return id;
}

/**
 * Sends one direct message per (person, notification), to that person only. Never throws: every failure is
 * returned as an outcome, so a Slack problem can never break the action that caused the notification.
 */
export async function deliverSlack(
  items: { recipient: SlackRecipient; notification: { type: string; text: string; account_id?: string | null } }[],
  deps: SlackDeps,
): Promise<SlackOutcome[]> {
  const out: SlackOutcome[] = [];
  const ids = new Map<string, Promise<string | null>>(); // one lookup per person per batch
  for (const { recipient: r, notification: n } of items) {
    try {
      if (!r.active) {
        out.push({ user_id: r.id, status: "skipped", why: "deactivated" });
        continue;
      }
      if (!wantsSlack(r.notify_prefs, groupOf(n.type), n.type)) {
        out.push({ user_id: r.id, status: "skipped", why: "settings" });
        continue;
      }
      if (!ids.has(r.id)) ids.set(r.id, resolveSlackId(r, deps));
      const slackId = await ids.get(r.id)!;
      if (!slackId) {
        out.push({ user_id: r.id, status: "not_found" });
        continue;
      }
      const open = await slackCall(deps, "conversations.open", { users: slackId });
      const channel = (open.channel as { id?: string } | undefined)?.id;
      if (!open.ok || !channel) {
        if (open.error === "user_not_found" || open.error === "user_disabled") await deps.saveSlackId(r.id, null);
        out.push({ user_id: r.id, status: "failed", why: open.error ?? "no channel" });
        continue;
      }
      const msg = buildSlackMessage(n, deps.appUrl);
      const post = await slackCall(deps, "chat.postMessage", { channel, text: msg.text, blocks: msg.blocks, unfurl_links: false, unfurl_media: false });
      out.push(post.ok ? { user_id: r.id, status: "sent" } : { user_id: r.id, status: "failed", why: post.error ?? "post failed" });
    } catch (e) {
      out.push({ user_id: r.id, status: "failed", why: (e as Error).message });
    }
  }
  return out;
}
