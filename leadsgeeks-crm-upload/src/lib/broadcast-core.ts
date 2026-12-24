// Pure: who an admin's "Send notification" message goes to, and how each person's delivery is recorded.
// No imports from the app, so tests/broadcast.test.ts runs it directly.

export const BROADCAST_MAX = 500;
export const ROLE_GROUPS = ["admin", "lead", "cs", "backend", "sales"] as const;
export type RoleGroup = (typeof ROLE_GROUPS)[number];
const GROUP_LABEL: Record<RoleGroup, string> = { admin: "Admins", lead: "Team leads", cs: "Customer Success", backend: "Backend", sales: "Sales" };

export type Audience =
  | { kind: "people"; ids: string[] }
  | { kind: "group"; role: RoleGroup }
  | { kind: "team"; accountId: string }
  | { kind: "everyone" };

export type Person = { id: string; name: string; role: string; active: boolean };
export type ClientTeam = { business: string; cs_id: string | null; lead_id: string | null; sales_id: string | null; backend: string[] };

/** Reads the form's choice; anything unknown is null (nothing is sent). */
export function readAudience(kind: unknown, value: unknown): Audience | null {
  const v = typeof value === "string" ? value : "";
  if (kind === "everyone") return { kind: "everyone" };
  if (kind === "group") return (ROLE_GROUPS as readonly string[]).includes(v) ? { kind: "group", role: v as RoleGroup } : null;
  if (kind === "team") return /^[0-9a-f-]{36}$/i.test(v) ? { kind: "team", accountId: v } : null;
  if (kind === "people") {
    const ids = [...new Set(v.split(",").map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s)))];
    return ids.length ? { kind: "people", ids } : null;
  }
  return null;
}

/** The exact people, active only, sorted by name. The sender is included only if they are part of the choice. */
export function resolveAudience(a: Audience, people: Person[], team: ClientTeam | null): Person[] {
  const active = people.filter((p) => p.active);
  let picked: Person[];
  if (a.kind === "everyone") picked = active;
  else if (a.kind === "group") picked = active.filter((p) => p.role === a.role);
  else if (a.kind === "people") picked = active.filter((p) => a.ids.includes(p.id));
  else {
    if (!team) return [];
    const ids = new Set([team.cs_id, team.lead_id, team.sales_id, ...team.backend].filter(Boolean) as string[]);
    picked = active.filter((p) => ids.has(p.id));
  }
  return [...picked].sort((x, y) => x.name.localeCompare(y.name));
}

/** A short description of who it went to, kept with the broadcast for the history. */
export function audienceLabel(a: Audience, team: ClientTeam | null, count: number): string {
  const n = `${count} ${count === 1 ? "person" : "people"}`;
  if (a.kind === "everyone") return `Everyone active (${n})`;
  if (a.kind === "group") return `${GROUP_LABEL[a.role]} (${n})`;
  if (a.kind === "team") return `${team?.business ?? "A client"}'s team (${n})`.slice(0, 200);
  return `Chosen people (${n})`;
}

/** Trims and checks the message: an error to show, or the clean text. */
export function cleanMessage(raw: unknown): { ok: true; text: string } | { ok: false; error: string } {
  const text = (typeof raw === "string" ? raw : "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trim();
  if (!text) return { ok: false, error: "Write a message" };
  if (text.length > BROADCAST_MAX) return { ok: false, error: `Keep the message to ${BROADCAST_MAX} characters` };
  return { ok: true, text };
}

export type RecipientStatus = "sending" | "sent" | "not_on_slack" | "failed";
export const STATUS_LABEL: Record<RecipientStatus, string> = { sending: "Sending…", sent: "Sent", not_on_slack: "Not on Slack (bell only)", failed: "Slack failed (bell only)" };

/** How a Slack delivery outcome is recorded. Without the bot, everyone gets the bell only. */
export function statusOf(outcome: { status: string; why?: string } | undefined, botOn: boolean): RecipientStatus {
  if (!botOn) return "not_on_slack";
  if (!outcome) return "failed";
  if (outcome.status === "sent") return "sent";
  if (outcome.status === "not_found") return "not_on_slack";
  return "failed";
}

/** The send key from the browser: one per message written, so a double click or a retry sends once. */
export const isSendKey = (k: unknown): k is string => typeof k === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(k);
