// Pure: the follow-up rule. Used alike by the client's Follow-ups tab, the clients list and the daily reminders.
// No app imports, so tests/followups.test.ts runs it directly.
//
// - Applies to approved clients with status Active, Past due or Onboarding.
// - Reminder on: 10 days or more since the latest contact (removed ones do not count), and never before the client's
//   clock allows it (follow_up_clock, 0025): the January 2027 spread, 10 days after approval, or 10 days after coming
//   back from On hold, Churned or Signed.
// - Contacts in 30 days: every contact dated in the last 30 days including today, several on one day each count.
//   The minimum is 3; it is judged only once 30 days have passed since the clock's start.
// - Quiet with fewer than 3: red. Quiet with 3 or more: amber (the reminder still goes out).
// Dates are calendar days (YYYY-MM-DD) in the person's own day ("today" as in the reminders).

import { daysBetween } from "./schedule.ts";

export const FOLLOW_UP_STATUSES = ["Active", "Past due", "Onboarding"];
export const QUIET_DAYS = 10;
export const WINDOW_DAYS = 30;
export const MINIMUM = 3;
export const BACK_DAYS = 7;
export const SUMMARY_MAX = 2000;
/** The first working day of the follow-up rule. */
export const FOLLOW_UP_START = "2027-01-04";
export const CHANNELS = [["call", "Call"], ["sms", "SMS"], ["email", "Email"]] as const;
export type Channel = (typeof CHANNELS)[number][0];
export const channelLabel = (c: string) => CHANNELS.find(([k]) => k === c)?.[1] ?? c;
/** Roles that may be a client's customer success person for follow-ups (never backend or sales). */
export const FOLLOW_UP_OWNER_ROLES = ["cs", "lead", "admin"];

const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const weekday = (d: string) => new Date(d + "T00:00:00Z").getUTCDay();
/** A day on a weekend moves to the Monday after. */
export const nextWorkday = (d: string) => (weekday(d) === 6 ? addDays(d, 2) : weekday(d) === 0 ? addDays(d, 1) : d);
const maxDate = (...ds: (string | null | undefined)[]) => ds.filter((d): d is string => !!d).sort().at(-1) ?? null;

/** Who may see a client's follow-ups (the database decides the same: follow_up_account_ids, 0025). */
export function canFollowUp(me: { id: string; role: string }, a: { cs_id: string | null }): boolean {
  return me.role === "admin" || (a.cs_id === me.id && (me.role === "cs" || me.role === "lead"));
}

export type FuStats = {
  /** the latest contact that is not removed */
  last_on: string | null;
  /** the days of the recent contacts, one entry per contact (the database sends the last 40 days) */
  recent: string[];
  /** the client's clock (follow_up_clock's latest row); null when it has none */
  counts_from: string | null;
  first_reminder: string | null;
};
export type FuAccount = { approval: string; status: string };

export type FuState = {
  /** the rule applies (approved, and Active, Past due or Onboarding) */
  applies: boolean;
  /** why it does not apply, for "Off while on hold" */
  off: string | null;
  /** contacts in the last 30 days including today */
  count: number;
  /** 30 days have passed since the clock's start, so the minimum is judged */
  judged: boolean;
  /** judged and under 3 */
  under: boolean;
  lastOn: string | null;
  /** days since the latest contact (null: none logged) */
  quietDays: number | null;
  /** the day the reminder starts (or started), on a working day */
  remindFrom: string;
  reminderOn: boolean;
  tone: "red" | "amber" | null;
};

export function offReason(a: FuAccount): string | null {
  if (a.approval !== "approved") return "Off until the client is approved";
  if (FOLLOW_UP_STATUSES.includes(a.status)) return null;
  if (a.status === "On hold") return "Off while on hold";
  if (a.status === "Churned") return "Off while churned";
  return `Off while ${a.status.toLowerCase()}`;
}

export function followUpState(a: FuAccount, s: FuStats | undefined, today: string): FuState {
  const off = offReason(a);
  const lastOn = s?.last_on ?? null;
  const from = addDays(today, -(WINDOW_DAYS - 1));
  // a contact dated after this person's day (logged from another time zone) counts as today
  const count = (s?.recent ?? []).filter((d) => d >= from).length;
  const countsFrom = s?.counts_from ?? FOLLOW_UP_START;
  const first = s?.first_reminder ?? maxDate(addDays(countsFrom, QUIET_DAYS), FOLLOW_UP_START)!;
  const due = maxDate(lastOn ? addDays(lastOn, QUIET_DAYS) : null, first)!;
  const remindFrom = nextWorkday(due);
  const judged = daysBetween(countsFrom, today) >= WINDOW_DAYS;
  const under = judged && count < MINIMUM;
  const reminderOn = !off && today >= due;
  return {
    applies: !off, off, count, judged, under: !off && under, lastOn,
    quietDays: lastOn ? Math.max(0, daysBetween(lastOn, today)) : null,
    remindFrom, reminderOn, tone: reminderOn ? (under ? "red" : "amber") : null,
  };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** "6 in 30 days", "1 of 3 in 30 days" (under the minimum), for the list and the reminders. */
export function countText(st: FuState) {
  return st.under ? `${st.count} of ${MINIMUM} in 30 days` : `${st.count} in 30 days`;
}

/** "Contacted 4 days ago", "Contacted today", "No contact for 11 days", "No contact logged". */
export function lastText(st: FuState) {
  if (st.quietDays === null) return "No contact logged";
  if (st.quietDays === 0) return "Contacted today";
  if (st.quietDays >= QUIET_DAYS) return `No contact for ${st.quietDays} days`;
  return `Contacted ${plural(st.quietDays, "day")} ago`;
}

export type FuClient = { id: string; business: string; status: string; approval: string; cs_id: string | null };
export type FuPerson = { id: string; name: string; role: string; active: boolean };
const MAX_NAMES = 15;

/** The clients with the reminder on, those under the minimum first, then the longest quiet first. */
export function quietClients(clients: FuClient[], stats: Map<string, FuStats>, today: string) {
  return clients
    .map((c) => ({ c, st: followUpState(c, stats.get(c.id), today), since: stats.get(c.id)?.last_on ?? stats.get(c.id)?.counts_from ?? FOLLOW_UP_START }))
    .filter((x) => x.st.reminderOn)
    .sort((x, y) => Number(y.st.under) - Number(x.st.under) || x.since.localeCompare(y.since) || x.c.business.localeCompare(y.c.business));
}

/**
 * The one grouped reminder line for a client's CS owner on `today`, or null: "No contact in the last 10 days with
 * 6 clients: Birch (13 days, 1 of 3 in 30 days), Acme (11 days, minimum of 3 already met), …". Never the summaries.
 */
export function followUpLine(person: FuPerson, clients: FuClient[], stats: Map<string, FuStats>, today: string): string | null {
  if (!person.active || !FOLLOW_UP_OWNER_ROLES.includes(person.role)) return null;
  const quiet = quietClients(clients.filter((c) => c.cs_id === person.id), stats, today);
  if (!quiet.length) return null;
  const items = quiet.slice(0, MAX_NAMES).map(({ c, st }) => {
    const days = st.quietDays === null ? "no contact logged" : plural(st.quietDays, "day");
    const min = st.under ? `${st.count} of ${MINIMUM} in 30 days` : st.count >= MINIMUM ? `minimum of ${MINIMUM} already met` : `${st.count} in 30 days so far`;
    return `${c.business} (${days}, ${min})`;
  });
  const more = quiet.length > MAX_NAMES ? `, and ${quiet.length - MAX_NAMES} more` : "";
  return `No contact in the last ${QUIET_DAYS} days with ${plural(quiet.length, "client")}: ${items.join(", ")}${more}.`;
}

/**
 * The Monday line for admins: per CS owner, how many clients had no contact in 10 days and how many are under 3 in
 * the last 30 days. Clients without an active CS owner count as "No customer success person". Null when all is well.
 */
export function followUpWeekly(people: FuPerson[], clients: FuClient[], stats: Map<string, FuStats>, today: string): string | null {
  const owner = (id: string | null) => {
    const p = people.find((x) => x.id === id);
    return p && p.active && FOLLOW_UP_OWNER_ROLES.includes(p.role) ? p.name : "No customer success person";
  };
  const by = new Map<string, { quiet: number; under: number }>();
  for (const c of clients) {
    const st = followUpState(c, stats.get(c.id), today);
    if (!st.applies || (!st.reminderOn && !st.under)) continue;
    const k = owner(c.cs_id);
    const v = by.get(k) ?? { quiet: 0, under: 0 };
    if (st.reminderOn) v.quiet++;
    if (st.under) v.under++;
    by.set(k, v);
  }
  if (!by.size) return null;
  const parts = [...by]
    .sort((a, b) => Number(a[0] === "No customer success person") - Number(b[0] === "No customer success person") || b[1].quiet - a[1].quiet || a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}: ${v.quiet} with no contact in ${QUIET_DAYS} days, ${v.under} under ${MINIMUM} in 30 days`);
  return `Weekly follow-ups: ${parts.join("; ")}.`;
}

/**
 * The January start (the same rule as migration 0025): each CS owner's clients, in name order, spread over the
 * working days 4 to 8 January 2027 as the first day a reminder can go out.
 */
export function januarySpread(clients: { id: string; business: string; cs_id: string | null }[]): Map<string, string> {
  const out = new Map<string, string>();
  const groups = new Map<string, typeof clients>();
  for (const c of clients) groups.set(c.cs_id ?? "", [...(groups.get(c.cs_id ?? "") ?? []), c]);
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => (a.business.toLowerCase() < b.business.toLowerCase() ? -1 : a.business.toLowerCase() > b.business.toLowerCase() ? 1 : a.id < b.id ? -1 : 1));
    sorted.forEach((c, i) => out.set(c.id, addDays(FOLLOW_UP_START, i % 5)));
  }
  return out;
}

export type FuStatsRow = FuStats & { account_id: string };
export type FuPage = (from: number, to: number) => PromiseLike<{ data: FuStatsRow[] | null; error: { code?: string; message?: string } | null }>;
export const FU_PAGE = 1000;

/**
 * Reads the reminders' follow-up numbers page by page (one row per client, follow_up_reminder_stats). If any page
 * fails, the answer is undefined: that day's messages then carry no follow-up lines rather than wrong ones.
 */
export async function readFollowUpStats(page: FuPage, onError: (code: string) => void = () => {}): Promise<Map<string, FuStats> | undefined> {
  const out = new Map<string, FuStats>();
  for (let from = 0; ; from += FU_PAGE) {
    let res;
    try {
      res = await page(from, from + FU_PAGE - 1);
    } catch {
      res = { data: null, error: { code: "thrown" } };
    }
    if (res.error || !res.data) {
      onError(res.error?.code ?? "no_data");
      return undefined;
    }
    for (const r of res.data) out.set(r.account_id, { last_on: r.last_on, recent: r.recent ?? [], counts_from: r.counts_from, first_reminder: r.first_reminder });
    if (res.data.length < FU_PAGE) return out;
  }
}

/** The days a contact may be dated: today and up to 7 days back, never ahead. */
export const dateRange = (today: string) => ({ min: addDays(today, -BACK_DAYS), max: today });

/** History grouped by month, newest first: [["2027-01", [...]], …]. */
export function byMonth<T extends { contact_on: string }>(rows: T[]): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const r of [...rows].sort((a, b) => b.contact_on.localeCompare(a.contact_on))) {
    const k = r.contact_on.slice(0, 7);
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return [...m];
}
