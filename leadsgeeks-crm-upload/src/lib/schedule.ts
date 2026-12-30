// Pure: report days, the clean start, and payment months. No imports, so tests can load it.
//
// A report due in a month covers the month before: with report day 5, the December report is due on 5 January.
// Nothing before the clean start counts: with counting_from = "2027-01", the first report that can be missing is
// the December 2026 report (due in January 2027) and the first payment that can be overdue is January 2027's.
// Earlier months are never shown as missing or overdue anywhere. Nothing is deleted.

export const DEFAULT_COUNTING_FROM = "2027-01";
export const REPORT_STATUSES = ["Active", "Past due"];

/** "2027-01" -> "2026-12". */
export function prevMonth(ym: string) {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** "2026-12" -> "2027-01". */
export function nextMonth(ym: string) {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** Days from a to b (YYYY-MM-DD), whole days, b - a. */
export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

/** A valid report day (1 to 28; anything else falls back to 5). */
export const cleanDueDay = (d: unknown) => {
  const n = Number(d);
  return Number.isInteger(n) && n >= 1 && n <= 28 ? n : 5;
};

/** Today's date (YYYY-MM-DD) in a time zone. */
export function dateIn(tz: string, at: Date = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

/** The company's time zone: the whole team, backend included, works in US Central time. */
export const COMPANY_TZ = "America/Chicago";

/** The working date the app uses (US Central), whatever the server's or the browser's own time zone. */
export const businessToday = (at: Date = new Date()) => dateIn(COMPANY_TZ, at);

/** The working month (YYYY-MM, US Central). */
export const businessMonth = (at: Date = new Date()) => businessToday(at).slice(0, 7);

/** The months from this one back, newest first: ["2027-01", "2026-12", …] (n of them). */
export function monthsBack(n: number, from: string = businessMonth()) {
  const out = [from];
  while (out.length < n) out.push(prevMonth(out[out.length - 1]!));
  return out;
}

/** This month's payment due date (YYYY-MM-DD) for a billing day, the month's last day if the month is shorter. */
export function billingDue(today: string, billingDay: number) {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${today.slice(0, 7)}-${String(Math.min(Math.max(1, billingDay), last)).padStart(2, "0")}`;
}

export type ReportState = {
  /** "none": not expected (not live, not billed, before its first full month, or before the clean start) */
  state: "none" | "uploaded" | "upcoming" | "today" | "late";
  /** the month the report covers, YYYY-MM */
  covers: string;
  /** when it is due, YYYY-MM-DD */
  due: string;
  /** days until due (upcoming), 0 (today), or days late (late) */
  days: number;
};

export type ReportInput = {
  today: string; // YYYY-MM-DD
  dueDay: number;
  clientSince: string; // YYYY-MM-DD
  status: string;
  approval: string;
  /** is there a report for the month it covers? */
  uploaded: boolean;
  countingFrom?: string;
};

/** This month's report for one client: which month it covers, when it is due, and where it stands. */
export function reportState(i: ReportInput): ReportState {
  const ym = i.today.slice(0, 7);
  const covers = prevMonth(ym);
  const due = `${ym}-${String(cleanDueDay(i.dueDay)).padStart(2, "0")}`;
  const diff = daysBetween(i.today, due);
  const expected =
    i.approval === "approved" &&
    REPORT_STATUSES.includes(i.status) &&
    ym >= (i.countingFrom || DEFAULT_COUNTING_FROM) &&
    // the client had a full month of service in the month it covers
    i.clientSince.slice(0, 7) < covers;
  if (!expected) return { state: "none", covers, due, days: diff };
  if (i.uploaded) return { state: "uploaded", covers, due, days: diff };
  if (diff > 0) return { state: "upcoming", covers, due, days: diff };
  if (diff === 0) return { state: "today", covers, due, days: 0 };
  return { state: "late", covers, due, days: -diff };
}

/** Does this month's payment count (on or after the clean start)? */
export const paymentsCount = (month: string, countingFrom?: string) => month >= (countingFrom || DEFAULT_COUNTING_FROM);

/** "5" -> "5th", "22" -> "22nd". */
export function ordinal(n: number) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${s}`;
}
