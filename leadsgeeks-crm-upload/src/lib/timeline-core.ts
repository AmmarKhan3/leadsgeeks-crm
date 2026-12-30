// Pure: the client Timeline. Turns the rows of each source into one newest-first list, removes events that two
// sources record twice, and pages it. Imports only pure files, so tests can load it.
//
// Sources: change_log (every edit, with old and new values), reports (uploads that predate their change-log
// row), shared notes and requests (never private notes: they are dropped here even if a caller passes them),
// login_reveals (who opened or copied a login), login_requests (asked, decided, ended; never the reason) and the
// client's own approval decision when no change-log row records it. Billing is never a source.

import { logValue } from "./report-range.ts";

export type TimelineFilter = "all" | "account" | "team" | "reports" | "access" | "notes";
export const TIMELINE_FILTERS: [TimelineFilter, string][] = [
  ["all", "Everything"],
  ["account", "Account"],
  ["team", "Team"],
  ["reports", "Reports"],
  ["access", "Access and logins"],
  ["notes", "Notes"],
];
export const isTimelineFilter = (s: unknown): s is TimelineFilter => TIMELINE_FILTERS.some(([k]) => k === s);

/** change_log areas in each filter */
export const AREA_GROUP: Record<string, Exclude<TimelineFilter, "all">> = {
  Details: "account",
  Contacts: "account",
  Status: "account",
  Approval: "account",
  Account: "account",
  Team: "team",
  Reports: "reports",
  Access: "access",
  Logins: "access",
  Login: "access",
  Notes: "notes",
};
export const areasFor = (f: TimelineFilter) => (f === "all" ? null : Object.keys(AREA_GROUP).filter((a) => AREA_GROUP[a] === f));

type Person = { name: string; role: string } | null;
export type TimelineItem = {
  key: string;
  at: string; // ISO time
  group: Exclude<TimelineFilter, "all">;
  label: string; // the area chip
  text: string;
  from: string;
  to: string;
  by: Person;
  /** files on a note or request (a paperclip and the count) */
  files?: number;
};

export type ChangeRow = { id: number | string; at: string; area: string; text: string; from_value: string; to_value: string; by_p: Person };
export type ReportRow = { id: string; month: string; period_start?: string | null; file_name: string; uploaded_at: string; uploader: Person };
export type NoteRow = { id: string; kind: string; body: string; status: string; is_private: boolean; created_at: string; done_at: string | null; author_p: Person; assignee_p: Person; files?: { count: number }[] | number };
export type RevealRow = { id: number | string; at: string; action: string; item_key: string | null; login_id: string | null; user_p: Person };
export type RequestRow = { id: string; status: string; requested_at: string; decided_at: string | null; ended_at: string | null; ended_reason: string | null; requester: Person; decider: Person };
export type ApprovalRow = { approval: string; approval_decided_at: string | null; decider: Person } | null;

export type Sources = {
  changes?: ChangeRow[];
  reports?: ReportRow[];
  /** months (YYYY-MM) that already have a "Report uploaded" change-log row, whatever page they are on */
  loggedReportMonths?: Set<string>;
  notes?: NoteRow[];
  reveals?: RevealRow[];
  requests?: RequestRow[];
  approval?: ApprovalRow;
  /** whether the change log has any approval row for this client */
  approvalLogged?: boolean;
  loginName?: (r: RevealRow) => string;
};

const clip = (s: string, n = 200) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

/** Every event from the sources, newest first, each once. */
export function buildTimeline(s: Sources): TimelineItem[] {
  const out: TimelineItem[] = [];
  for (const c of s.changes ?? []) {
    // a report's dates are kept as "2026-11-15/2026-12-15" and read "Nov 15 to Dec 15, 2026"; older lines stay as they are
    const v = (x: string | null) => (c.area === "Reports" ? logValue(x ?? "") : x ?? "");
    out.push({ key: `c${c.id}`, at: c.at, group: AREA_GROUP[c.area] ?? "account", label: c.area === "Login" ? "Logins" : c.area, text: c.text, from: v(c.from_value), to: v(c.to_value), by: c.by_p });
  }
  // a report upload is recorded in the change log too; old uploads (before it was) show from the reports table
  for (const r of s.reports ?? []) {
    if (s.loggedReportMonths?.has(r.month.slice(0, 7))) continue;
    // a report with dates was saved by code that always writes the change log
    if (r.period_start) continue;
    out.push({ key: `r${r.id}`, at: r.uploaded_at, group: "reports", label: "Reports", text: "Report uploaded", from: "", to: r.month.slice(0, 7), by: r.uploader });
  }
  for (const n of s.notes ?? []) {
    if (n.is_private) continue; // never, for anyone
    const files = typeof n.files === "number" ? n.files : n.files?.[0]?.count ?? 0;
    const f = files ? { files } : {};
    if (n.kind === "request") {
      out.push({ key: `n${n.id}`, at: n.created_at, group: "notes", label: "Notes", text: `Request sent${n.assignee_p ? ` to ${n.assignee_p.name}` : ""}`, from: "", to: clip(n.body), by: n.author_p, ...f });
      if (n.status === "done" && n.done_at) out.push({ key: `d${n.id}`, at: n.done_at, group: "notes", label: "Notes", text: "Request marked done", from: "", to: clip(n.body, 80), by: n.assignee_p });
    } else {
      out.push({ key: `n${n.id}`, at: n.created_at, group: "notes", label: "Notes", text: "Note added", from: "", to: clip(n.body), by: n.author_p, ...f });
    }
  }
  for (const v of s.reveals ?? []) {
    out.push({ key: `v${v.id}`, at: v.at, group: "access", label: "Logins", text: `${cap(v.action)}`, from: "", to: s.loginName ? s.loginName(v) : v.item_key ?? "", by: v.user_p });
  }
  for (const q of s.requests ?? []) {
    out.push({ key: `q${q.id}`, at: q.requested_at, group: "access", label: "Logins", text: "Asked for the passwords", from: "", to: "", by: q.requester });
    if (q.decided_at) {
      const approved = q.status !== "declined";
      out.push({ key: `qd${q.id}`, at: q.decided_at, group: "access", label: "Logins", text: approved ? "Password request approved" : "Password request declined", from: "", to: approved ? "open for 1 hour" : "", by: q.decider });
    }
    if (q.ended_at && (q.status === "ended" || q.status === "cancelled")) {
      const why: Record<string, string> = { done: "finished early", expired: "the hour ran out", cancelled: "cancelled", reassigned: "no longer the CS owner", "role changed": "role changed", deactivated: "deactivated" };
      out.push({ key: `qe${q.id}`, at: q.ended_at, group: "access", label: "Logins", text: q.ended_reason === "cancelled" ? "Password request cancelled" : "Password access ended", from: "", to: why[q.ended_reason ?? ""] ?? "", by: q.ended_reason === "done" || q.ended_reason === "cancelled" ? q.requester : null });
    }
  }
  // the approval decision itself, for clients decided before the change log recorded it
  const a = s.approval;
  if (a && a.approval_decided_at && !s.approvalLogged && (a.approval === "approved" || a.approval === "rejected")) {
    out.push({ key: "approval", at: a.approval_decided_at, group: "account", label: "Approval", text: a.approval === "approved" ? "Approved" : "Rejected", from: "", to: "", by: a.decider });
  }
  const seen = new Set<string>();
  return out
    .filter((i) => (seen.has(i.key) ? false : (seen.add(i.key), true)))
    .sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : x.key < y.key ? 1 : -1));
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type Cursor = { at: string; keys: string[] } | null;

/**
 * One page from a newest-first list: items at or before the cursor time, minus the ones already shown at that
 * exact time (several rows can share a timestamp, e.g. one edit that changed three fields).
 */
export function pageOf(items: TimelineItem[], filter: TimelineFilter, cursor: Cursor, size: number) {
  const pool = items.filter((i) => (filter === "all" || i.group === filter) && (!cursor || i.at < cursor.at || (i.at === cursor.at && !cursor.keys.includes(i.key))));
  const page = pool.slice(0, size);
  const more = pool.length > size;
  const last = page[page.length - 1];
  const next: Cursor = more && last ? { at: last.at, keys: [...(cursor && cursor.at === last.at ? cursor.keys : []), ...page.filter((i) => i.at === last.at).map((i) => i.key)] } : null;
  return { items: page, next };
}

/** "2027-01-05T14:03:00Z" -> the day it falls on, for grouping (in the viewer's zone, given as a formatter). */
export function groupByDay(items: TimelineItem[], dayOf: (iso: string) => string) {
  const groups: { day: string; items: TimelineItem[] }[] = [];
  for (const i of items) {
    const d = dayOf(i.at);
    const g = groups[groups.length - 1];
    if (g && g.day === d) g.items.push(i);
    else groups.push({ day: d, items: [i] });
  }
  return groups;
}
