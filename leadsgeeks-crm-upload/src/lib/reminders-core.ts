// Pure: the daily reminders (part 3B). Who gets what on a given day, in one message per person, Monday to Friday.
// No app imports, so tests/reminders.test.ts runs it directly; the cron route and the admin preview wire it in.
//
// Reports: the client's SEO person (else the first backend person) is reminded 4 days before, 1 day before and
// on the report day (a reminder that falls on a weekend moves to the Friday before), then each working day while
// late. The team lead and the CS owner are told once when a report is late. Only approved clients with status
// Active or Past due, past their first full month, from the clean start month on. Uploading stops it.
// Access waiting on the client 3 or more days: the CS owner, each working day. Follow-ups (followups-core.ts): the
// client's active CS owner, one grouped line each working day while clients have had no contact for 10 days.
// Mondays: a summary for admins, follow-ups included.
// Nothing missing means no message. Never: passwords, usernames, amounts, notes.

import { followUpLine, followUpWeekly, quietClients, type FuStats } from "./followups-core.ts";
import { DEFAULT_COUNTING_FROM, REPORT_STATUSES, cleanDueDay, dateIn, daysBetween, nextMonth, prevMonth } from "./schedule.ts";

// US Central first: the company's time and everyone's default. US Eastern and Pakistan time stay choices, so saved
// settings stay valid.
export const ZONES = ["America/Chicago", "America/New_York", "Asia/Karachi"] as const;
export type Zone = (typeof ZONES)[number];
export const ZONE_LABEL: Record<Zone, string> = { "America/Chicago": "US Central", "America/New_York": "US Eastern", "Asia/Karachi": "Pakistan time" };
export const REMIND_HOURS = Array.from({ length: 15 }, (_, i) => i + 6); // 06:00 to 20:00
export const ACCESS_WAIT_DAYS = 3;
export const LONG_ONBOARDING_DAYS = 30;

export type RemindAt = { hour: number; zone: Zone };
/** Default: 10:00 US Central for every role. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const defaultRemindAt = (_role: string): RemindAt => ({ hour: 10, zone: "America/Chicago" });
/** "10 America/Chicago" (stored in the person's notify_prefs.remind_at), else the default. */
export function remindAtOf(role: string, raw: unknown): RemindAt {
  const m = typeof raw === "string" ? /^(\d{1,2}) (America\/Chicago|America\/New_York|Asia\/Karachi)$/.exec(raw) : null;
  const hour = m ? Number(m[1]) : NaN;
  return m && REMIND_HOURS.includes(hour) ? { hour, zone: m[2] as Zone } : defaultRemindAt(role);
}
export const remindAtValue = (r: RemindAt) => `${r.hour} ${r.zone}`;
export const hourLabel = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? "am" : "pm"}`;

export function hourIn(tz: string, at: Date) {
  const h = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(at);
  return Number(h) % 24;
}
export const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
/** 0 Sunday … 6 Saturday. */
export const weekday = (d: string) => new Date(d + "T00:00:00Z").getUTCDay();
export const isWorkday = (d: string) => weekday(d) >= 1 && weekday(d) <= 5;
/** A reminder day on a weekend moves to the Friday before. */
export const onWorkday = (d: string) => (weekday(d) === 6 ? addDays(d, -1) : weekday(d) === 0 ? addDays(d, -2) : d);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
export const dayName = (d: string) => `${DAYS[weekday(d)]}, ${MONTHS[Number(d.slice(5, 7)) - 1].slice(0, 3)} ${Number(d.slice(8, 10))}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export type RPerson = { id: string; name: string; role: string; active: boolean; remind_at?: unknown };
export type RAccount = {
  id: string; business: string; status: string; approval: string; client_since: string; report_due_day: number;
  cs_id: string | null; lead_id: string | null; backend: { user_id: string; specialty: string }[];
};
export type RAccess = { account_id: string; label: string; since: string }; // checklist item "Requested" since this date
export type RInput = {
  people: RPerson[];
  accounts: RAccount[];
  uploaded: Set<string>; // `${account_id}:${YYYY-MM covered}`
  access: RAccess[];
  countingFrom?: string;
  /** once-only keys already sent (late notices) */
  sentOnce: Set<string>;
  /** follow-ups per client (absent: no follow-up lines) */
  followUps?: Map<string, FuStats>;
  /** when each person's latest daily message went out (ISO), so a change of time zone never brings a second one */
  lastDigest?: Map<string, string>;
};
export type Digest = { user_id: string; date: string; text: string; lines: string[]; onceKeys: string[]; accountId: string | null };

/** Who is reminded about a client's report: its SEO person, else the first backend person (or nobody). */
export function reportOwner(a: RAccount, active: Set<string>): string | null {
  const live = a.backend.filter((b) => active.has(b.user_id));
  return (live.find((b) => b.specialty === "SEO") ?? live[0])?.user_id ?? null;
}

type ReportItem = { account: RAccount; covers: string; due: string; late: number | null };

/** The reports that need a reminder on `today` (a calendar date), per client. */
export function reportItems(today: string, i: Pick<RInput, "accounts" | "uploaded" | "countingFrom">): ReportItem[] {
  const out: ReportItem[] = [];
  const start = i.countingFrom || DEFAULT_COUNTING_FROM;
  const tm = today.slice(0, 7);
  for (const a of i.accounts) {
    if (a.approval !== "approved" || !REPORT_STATUSES.includes(a.status)) continue;
    for (const ym of [prevMonth(tm), tm, nextMonth(tm)]) {
      const covers = prevMonth(ym);
      // from the clean start, and only after a full month of service in the month it covers
      if (ym < start || !(a.client_since.slice(0, 7) < covers)) continue;
      if (i.uploaded.has(`${a.id}:${covers}`)) continue;
      const due = `${ym}-${String(cleanDueDay(a.report_due_day)).padStart(2, "0")}`;
      const left = daysBetween(today, due);
      if (left < 0) out.push({ account: a, covers, due, late: -left });
      else if ([4, 1, 0].some((n) => onWorkday(addDays(due, -n)) === today)) out.push({ account: a, covers, due, late: null });
    }
  }
  return out;
}

/**
 * The one message for each person for their own `date` (their local calendar day). Empty lines mean no message.
 * `date` must be a working day; the caller checks the time.
 */
export function digestFor(p: RPerson, date: string, i: RInput): Digest | null {
  if (!p.active || !isWorkday(date)) return null;
  const active = new Set(i.people.filter((x) => x.active).map((x) => x.id));
  const name = (id: string | null) => i.people.find((x) => x.id === id)?.name ?? "nobody";
  const lines: string[] = [];
  const onceKeys: string[] = [];
  const touched = new Set<string>();
  const reports = reportItems(date, i);

  for (const r of reports) {
    if (reportOwner(r.account, active) !== p.id) continue;
    touched.add(r.account.id);
    // a missing report has no dates yet: it is named by its due date
    const what = `the report for ${r.account.business}`;
    if (r.late === null) {
      const left = daysBetween(date, r.due);
      lines.push(left === 0 ? `Upload ${what}: due today (${dayName(r.due)}).` : `Upload ${what}: due ${dayName(r.due)} (in ${plural(left, "day")}).`);
    } else lines.push(`Upload ${what}: due ${dayName(r.due)}, now ${plural(r.late, "day")} late.`);
  }
  for (const r of reports) {
    if (r.late === null) continue;
    if (r.account.lead_id !== p.id && r.account.cs_id !== p.id) continue;
    const key = `late:${r.account.id}:${r.covers}:${p.id}`;
    if (i.sentOnce.has(key)) continue;
    const owner = reportOwner(r.account, active);
    if (owner === p.id) continue; // already told above as the person who uploads it
    onceKeys.push(key);
    touched.add(r.account.id);
    lines.push(`The report for ${r.account.business} due ${dayName(r.due)} is ${plural(r.late, "day")} late. ${owner ? `${name(owner)} is reminded each working day.` : "No backend person is assigned to upload it."}`);
  }
  const waiting = new Map<string, RAccess[]>();
  for (const x of i.access) {
    const a = i.accounts.find((acc) => acc.id === x.account_id);
    if (!a || a.cs_id !== p.id || a.approval !== "approved" || a.status === "Churned") continue;
    if (daysBetween(x.since, date) < ACCESS_WAIT_DAYS) continue;
    waiting.set(a.id, [...(waiting.get(a.id) ?? []), x]);
  }
  for (const [id, xs] of waiting) {
    const a = i.accounts.find((acc) => acc.id === id)!;
    touched.add(id);
    const longest = Math.max(...xs.map((x) => daysBetween(x.since, date)));
    lines.push(`${a.business} is still waiting on the client for ${xs.map((x) => x.label).sort().join(", ")} (up to ${plural(longest, "day")}).`);
  }
  if (i.followUps) {
    const line = followUpLine(p, i.accounts, i.followUps, date);
    if (line) {
      lines.push(line);
      quietClients(i.accounts.filter((a) => a.cs_id === p.id), i.followUps, date).forEach((x) => touched.add(x.c.id));
    }
  }
  if (p.role === "admin" && weekday(date) === 1) {
    lines.push(...mondaySummary(date, i, active, name));
    const weekly = i.followUps ? followUpWeekly(i.people, i.accounts, i.followUps, date) : null;
    if (weekly) lines.push(weekly);
  }
  if (!lines.length) return null;
  const head = `Your CRM reminders for ${dayName(date)}:`;
  return { user_id: p.id, date, lines, onceKeys, text: [head, ...lines.map((l) => `• ${l}`)].join("\n"), accountId: touched.size === 1 ? [...touched][0] : null };
}

function mondaySummary(date: string, i: RInput, active: Set<string>, name: (id: string | null) => string): string[] {
  const out: string[] = [];
  const late = reportItems(date, i).filter((r) => r.late !== null);
  if (late.length) {
    const by = new Map<string, number>();
    late.forEach((r) => { const k = name(reportOwner(r.account, active)); by.set(k, (by.get(k) ?? 0) + 1); });
    out.push(`Weekly: ${plural(late.length, "late report")}. ${[...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => `${k === "nobody" ? "No backend person" : k}: ${n}`).join(", ")}.`);
  }
  const stuck = new Set(i.access.filter((x) => daysBetween(x.since, date) >= ACCESS_WAIT_DAYS && i.accounts.some((a) => a.id === x.account_id && a.approval === "approved" && a.status !== "Churned")).map((x) => x.account_id));
  if (stuck.size) out.push(`Weekly: ${plural(stuck.size, "client")} waiting on the client for access 3 or more days.`);
  const onboarding = i.accounts.filter((a) => a.approval === "approved" && a.status === "Onboarding" && daysBetween(a.client_since.slice(0, 10), date) >= LONG_ONBOARDING_DAYS);
  if (onboarding.length)
    out.push(`Weekly: ${plural(onboarding.length, "client")} in Onboarding for ${LONG_ONBOARDING_DAYS}+ days: ${onboarding.map((a) => a.business).sort().slice(0, 10).join(", ")}${onboarding.length > 10 ? ", …" : ""}.`);
  return out;
}

/** Whether it is time for this person's message: a working day where they are, at or after their hour. */
export function dueNow(p: RPerson, now: Date): { due: boolean; date: string; at: RemindAt } {
  const at = remindAtOf(p.role, p.remind_at);
  const date = dateIn(at.zone, now);
  return { due: p.active && isWorkday(date) && hourIn(at.zone, now) >= at.hour, date, at };
}

export type RunDeps = {
  /** Claims the day's message for a person; false when it was already claimed (a retry or a second run). */
  claim: (key: string, d: Digest) => Promise<boolean>;
  release: (keys: string[]) => Promise<void>;
  /** Writes the bell; throws when it could not. Slack then goes out; a Slack failure is not retried. */
  bell: (d: Digest) => Promise<void>;
  slack: (d: Digest) => Promise<void>;
};

/** One run of the scheduled job: everybody whose time has come and who has not had today's message yet. */
export async function runReminders(now: Date, i: RInput, deps: RunDeps) {
  const res = { sent: 0, already: 0, empty: 0, failed: 0 };
  for (const p of i.people) {
    const t = dueNow(p, now);
    if (!t.due) continue;
    // one message per day: someone who moved to another time zone after today's message went out (where the new
    // zone's day began before it) gets nothing more until their next day
    const last = i.lastDigest?.get(p.id);
    if (last && dateIn(t.at.zone, new Date(last)) === t.date) { res.already++; continue; }
    const d = digestFor(p, t.date, i);
    if (!d) { res.empty++; continue; }
    const key = `digest:${p.id}:${d.date}`;
    if (!(await deps.claim(key, d))) { res.already++; continue; }
    try {
      await deps.bell(d);
    } catch {
      await deps.release([key, ...d.onceKeys]).catch(() => {}); // the next hourly run tries again
      res.failed++;
      continue;
    }
    try { await deps.slack(d); } catch { /* the bell is there; Slack failing never sends twice */ }
    res.sent++;
  }
  return res;
}
