// Pure: the dates a monthly report covers, and which due date it counts for. Imports only schedule.ts, so tests
// can load it.
//
// A report covers a range of days the backend team picks ("Nov 15 to Dec 15, 2026"). Inside the CRM it still
// fills one slot: reports.month, the month before the report day it counts for (the report due Jan 5, 2027 has
// slot 2026-12), so "uploaded", "late" and the reminders work exactly as before, one report per due date.
//
// Which due date a range counts for, from its last day (To) and the client's report day:
//   - the first report day on or after To;
//   - except when the report day just before To is at most 10 days earlier, counts (on or after the clean start)
//     and has no report yet: then that one (a report finished a few days late still fills the late slot).
// The person may move it to the due date before or after; nothing further. A report keeps its slot when the
// client's report day changes later.

import { DEFAULT_COUNTING_FROM, cleanDueDay, daysBetween, nextMonth, prevMonth } from "./schedule.ts";

/** The longest range accepted, in days from From to To, to catch typing mistakes (about three months). */
export const MAX_RANGE_DAYS = 92;
/** How close the report day before To must be for a range to fill it, if it is still missing. */
export const LATE_FILL_DAYS = 10;

const ISO = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A real calendar day, YYYY-MM-DD (not Feb 30). */
export function isDay(s: unknown): s is string {
  if (typeof s !== "string" || !ISO.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const lastDay = (ym: string) => {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** The report day in a month: "2027-01" and 5 -> "2027-01-05". */
export const dueIn = (ym: string, reportDay: number) => `${ym}-${String(cleanDueDay(reportDay)).padStart(2, "0")}`;
/** The due date of a slot: slot "2026-12" with report day 5 -> "2027-01-05". */
export const dueOfSlot = (slot: string, reportDay: number) => dueIn(nextMonth(slot), reportDay);
/** The slot of a due date: "2027-01-05" -> "2026-12". */
export const slotOfDue = (due: string) => prevMonth(due.slice(0, 7));

/** The same day a month later, the month's last day if it is shorter: Jan 31 -> Feb 28. */
export function addMonth(day: string) {
  const ym = nextMonth(day.slice(0, 7));
  return `${ym}-${String(Math.min(Number(day.slice(8, 10)), lastDay(ym))).padStart(2, "0")}`;
}

/** Why a range can't be used (null when it can). `today` is the working date (US Central). */
export function rangeProblem(from: unknown, to: unknown, today: string): string | null {
  if (!isDay(from) || !isDay(to)) return "Enter both dates the report covers.";
  if (from > to) return "The From date must be on or before the To date.";
  if (to > today) return "The To date can't be after today.";
  if (daysBetween(from, to) > MAX_RANGE_DAYS) return `A report can cover at most ${MAX_RANGE_DAYS} days. Check the dates.`;
  return null;
}

export type SlotPick = {
  /** the slot the range counts for (YYYY-MM) */
  slot: string;
  /** its due date (YYYY-MM-DD) */
  due: string;
  /** the slots the person may choose instead: the due date before, this one, the one after */
  options: { slot: string; due: string }[];
};

/**
 * Which due date a range ending on `to` counts for. `taken(slot)` says whether that slot already has a report
 * (when correcting a report's dates, its own slot counts as free).
 */
export function pickSlot(to: string, reportDay: number, countingFrom: string | undefined, taken: (slot: string) => boolean): SlotPick {
  const d = cleanDueDay(reportDay);
  const tm = to.slice(0, 7);
  const day = Number(to.slice(8, 10));
  const nextDue = dueIn(day <= d ? tm : nextMonth(tm), d);
  const prevDue = dueIn(day > d ? tm : prevMonth(tm), d);
  const start = countingFrom || DEFAULT_COUNTING_FROM;
  const fillLate = daysBetween(prevDue, to) <= LATE_FILL_DAYS && prevDue.slice(0, 7) >= start && !taken(slotOfDue(prevDue));
  const due = fillLate ? prevDue : nextDue;
  const slot = slotOfDue(due);
  const options = [prevMonth(slot), slot, nextMonth(slot)].map((s) => ({ slot: s, due: dueOfSlot(s, d) }));
  return { slot, due, options };
}

/** May a report ending on `to` be saved into `slot`? Only the worked-out slot or the due date before or after it. */
export const slotAllowed = (slot: string, pick: SlotPick) => pick.options.some((o) => o.slot === slot);

/**
 * The dates the form starts with. After a report with dates: from its last day to a month later (or today, if
 * that is earlier). After a report saved by month for the last full calendar month: from the day after that month
 * to today (so the form does not open on the month that already has its report). Otherwise the last full month.
 */
export function prefillRange(latest: { month?: string; start: string | null; end: string | null } | null, today: string): { from: string; to: string } {
  if (latest?.end && isDay(latest.end) && latest.end <= today) {
    const to = addMonth(latest.end);
    return { from: latest.end, to: to < today ? to : today };
  }
  const lm = prevMonth(today.slice(0, 7));
  if (latest && !latest.start && latest.month?.slice(0, 7) === lm) return { from: `${today.slice(0, 7)}-01`, to: today };
  return { from: `${lm}-01`, to: `${lm}-${String(lastDay(lm)).padStart(2, "0")}` };
}

/** A month-only report's days (its whole month): "2026-11" -> Nov 1 to Nov 30. */
export const monthRange = (ym: string) => ({ from: `${ym.slice(0, 7)}-01`, to: `${ym.slice(0, 7)}-${String(lastDay(ym.slice(0, 7))).padStart(2, "0")}` });

const md = (d: string) => `${SHORT[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;

/** "Jan 5, 2027". */
export const dayLabel = (d: string) => `${md(d)}, ${d.slice(0, 4)}`;
/** "Tue, Jan 5". */
export const weekdayLabel = (d: string) => `${DAYS[new Date(d + "T12:00:00Z").getUTCDay()]}, ${md(d)}`;

/** "Nov 15 to Dec 15, 2026"; "Dec 15, 2026 to Jan 15, 2027" across years; "Dec 15, 2026" for one day. */
export function rangeLabel(from: string, to: string) {
  if (from === to) return dayLabel(from);
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${dayLabel(from)} to ${dayLabel(to)}`;
  return `${md(from)} to ${md(to)}, ${to.slice(0, 4)}`;
}

/** "November 2026". */
export const longMonth = (ym: string) => `${LONG[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

export type NamedReport = { month: string; period_start?: string | null; period_end?: string | null };

/** How a report is named everywhere: its dates, or its month for a report saved without dates. */
export const reportName = (r: NamedReport) => (r.period_start && r.period_end ? rangeLabel(r.period_start, r.period_end) : longMonth(r.month));

/** A range as it is kept in the change log: "2026-11-15/2026-12-15". */
export const rangeValue = (from: string, to: string) => `${from}/${to}`;

/** A Reports value from the change log, for the Timeline: a range is spelled out; anything else is as it was. */
export function logValue(v: string) {
  const m = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/.exec(v);
  return m ? rangeLabel(m[1]!, m[2]!) : v;
}
