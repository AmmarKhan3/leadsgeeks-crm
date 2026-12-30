// Pure: what the shared "crm" Slack channel says. One short line per event and an "Open in CRM" button.
// Only names of people and clients, months and statuses go in. Never: passwords, usernames, amounts or any
// billing event, note or request text, password-request reasons, private notes or the fact that one exists.

export const CHANNEL_KINDS = [
  { key: "account_created", label: "Account created" },
  { key: "account_approved", label: "Account approved" },
  { key: "account_rejected", label: "Account rejected" },
  { key: "team_changed", label: "Backend team assigned or changed" },
  { key: "report_uploaded", label: "Report uploaded, replaced or deleted" },
  { key: "status_changed", label: "Client status changed" },
  { key: "request_sent", label: "Request sent" },
  { key: "request_done", label: "Request marked done" },
  { key: "password_request", label: "Password request" },
  { key: "password_decision", label: "Password request decided" },
] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number]["key"];
export const isChannelKind = (k: unknown): k is ChannelKind => CHANNEL_KINDS.some((c) => c.key === k);

export type ChannelSetting = { channel_id: string; kinds: Partial<Record<ChannelKind, boolean>> };
/** A Slack channel id: C… (public) or G… (private), letters and digits. */
export const isChannelId = (s: string) => /^[CG][A-Z0-9]{8,20}$/.test(s);
export const readChannelSetting = (v: unknown): ChannelSetting => {
  const o = (v && typeof v === "object" ? v : {}) as { channel_id?: unknown; kinds?: unknown };
  const id = typeof o.channel_id === "string" && isChannelId(o.channel_id) ? o.channel_id : "";
  const kinds: Partial<Record<ChannelKind, boolean>> = {};
  if (o.kinds && typeof o.kinds === "object") for (const [k, b] of Object.entries(o.kinds)) if (isChannelKind(k) && typeof b === "boolean") kinds[k] = b;
  return { channel_id: id, kinds };
};
/** Missing means on: an admin switches a kind off. */
export const kindOn = (s: ChannelSetting, k: ChannelKind) => s.kinds[k] !== false;

// statuses that say something about payment: a change to or from them is a billing event and is not posted
const BILLING_STATUSES = new Set(["Past due"]);

export type ChannelEvent =
  | { kind: "account_created"; who: string; business: string; pending: boolean }
  | { kind: "account_approved" | "account_rejected"; who: string; business: string }
  | { kind: "team_changed"; who: string; business: string; backend: string[] }
  | { kind: "report_uploaded" | "report_replaced" | "report_deleted"; who: string; business: string; month: string; /** the report's dates ("Nov 15 to Dec 15, 2026"), when it has them */ name?: string }
  | { kind: "status_changed"; who: string; business: string; from: string; to: string }
  | { kind: "request_sent"; who: string; business: string; to: string | null }
  | { kind: "request_done"; who: string; business: string; author: string | null }
  | { kind: "password_request"; who: string; business: string }
  | { kind: "password_decision"; who: string; business: string; requester: string; approved: boolean }
  | { kind: "summary"; source: ChannelKind; text: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\s+/g, " ").trim();
const b = (s: string) => `*${esc(s)}*`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const month = (ym: string) => {
  const [y, m] = ym.slice(0, 7).split("-").map(Number);
  return y && m ? `${MONTHS[m - 1]} ${y}` : esc(ym);
};

/** The kind a switch controls for this event. */
// replacing and deleting a report are under the report switch
export const kindOf = (e: ChannelEvent): ChannelKind => (e.kind === "summary" ? e.source : e.kind === "report_replaced" || e.kind === "report_deleted" ? "report_uploaded" : e.kind);

/** The one line for an event, or null when it must not be posted at all. */
export function channelLine(e: ChannelEvent): string | null {
  switch (e.kind) {
    case "account_created":
      return `:new: ${esc(e.who)} created ${b(e.business)}${e.pending ? " (waiting for admin approval)" : ""}`;
    case "account_approved":
      return `:white_check_mark: ${esc(e.who)} approved ${b(e.business)}`;
    case "account_rejected":
      return `:x: ${esc(e.who)} sent ${b(e.business)} back for changes`;
    case "team_changed":
      return `:busts_in_silhouette: ${esc(e.who)} ${e.backend.length ? `set the backend team on ${b(e.business)}: ${e.backend.map(esc).join(", ")}` : `removed the backend team from ${b(e.business)}`}`;
    case "report_uploaded":
      return `:bar_chart: ${esc(e.who)} uploaded the ${e.name ? esc(e.name) : month(e.month)} report for ${b(e.business)}`;
    case "report_replaced":
      return `:bar_chart: ${esc(e.who)} replaced the ${e.name ? esc(e.name) : month(e.month)} report for ${b(e.business)}`;
    case "report_deleted":
      return `:wastebasket: ${esc(e.who)} deleted the ${e.name ? esc(e.name) : month(e.month)} report for ${b(e.business)}`;
    case "status_changed":
      if (BILLING_STATUSES.has(e.from) || BILLING_STATUSES.has(e.to) || e.from === e.to) return null;
      return `:arrows_counterclockwise: ${b(e.business)} is now ${esc(e.to)} (was ${esc(e.from)}), by ${esc(e.who)}`;
    case "request_sent":
      return `:memo: ${esc(e.who)} sent ${e.to ? esc(e.to) : "the team"} a request on ${b(e.business)}`;
    case "request_done":
      return `:ballot_box_with_check: ${esc(e.who)} marked ${e.author ? `${esc(e.author)}'s` : "a"} request on ${b(e.business)} done`;
    case "password_request":
      return `:lock: ${esc(e.who)} asked for the passwords of ${b(e.business)}`;
    case "password_decision":
      return `:key: ${esc(e.who)} ${e.approved ? "approved" : "declined"} ${esc(e.requester)}'s password request for ${b(e.business)}`;
    case "summary":
      return esc(e.text);
  }
}

/** The channel message: the line and an "Open in CRM" button (to the client, or the app's home). */
export function channelMessage(line: string, appUrl: string, href: string) {
  const url = `${appUrl.replace(/\/+$/, "")}${href}`;
  return {
    text: `${line} · Open in CRM: ${url}`,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: line } },
      { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open in CRM", emoji: false }, url, action_id: "open_in_crm" }] },
    ],
    unfurl_links: false,
    unfurl_media: false,
  };
}

/** Where the button goes for an event about a client. */
export function channelHref(e: ChannelEvent, accountId?: string | null) {
  if (!accountId) return e.kind === "summary" ? "/accounts" : "/dashboard";
  if (e.kind === "report_uploaded" || e.kind === "report_replaced" || e.kind === "report_deleted") return `/accounts/${accountId}?tab=reports`;
  if (e.kind === "request_sent" || e.kind === "request_done") return `/accounts/${accountId}?tab=notes`;
  if (e.kind === "password_request") return "/logins?tab=requests";
  if (e.kind === "password_decision") return `/accounts/${accountId}?tab=logins`;
  return `/accounts/${accountId}`;
}

export type ChannelDeps = { token: string | undefined; appUrl: string; fetch: typeof fetch; setting: ChannelSetting };

/** Posts one event. Never throws; returns what happened (for tests). Nothing is posted without a channel id. */
export async function postChannel(e: ChannelEvent, accountId: string | null | undefined, deps: ChannelDeps): Promise<"posted" | "off" | "skipped" | "failed"> {
  if (!deps.token || !deps.setting.channel_id) return "off";
  if (!kindOn(deps.setting, kindOf(e))) return "off";
  const line = channelLine(e);
  if (!line) return "skipped";
  try {
    const res = await deps.fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { Authorization: `Bearer ${deps.token}`, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ channel: deps.setting.channel_id, ...channelMessage(line, deps.appUrl, channelHref(e, accountId)) }),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => ({ ok: false }))) as { ok?: boolean };
    return json.ok ? "posted" : "failed";
  } catch {
    return "failed";
  }
}
