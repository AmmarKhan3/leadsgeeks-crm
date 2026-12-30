import { COMPANY_TZ, businessMonth, businessToday, daysBetween, prevMonth } from "./schedule.ts";

// Dates and times on screen. Every full timestamp shows in US Central (the company's time), whether it renders on
// the server (UTC) or in a browser elsewhere. A date-only value (YYYY-MM-DD) is a calendar day: it is shown as that
// day, never moved by a time zone.

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");

export const firstName = (name: string) => name.split(" ")[0] ?? name;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** "Jan 5, 2027". A YYYY-MM-DD value is that day; a timestamp is its day in US Central. */
export function fmtDate(d: string | Date | null | undefined) {
  if (!d) return "";
  if (typeof d === "string" && DATE_ONLY.test(d)) return new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  const dt = typeof d === "string" ? new Date(d) : d;
  return dt.toLocaleDateString("en-US", { timeZone: COMPANY_TZ, month: "short", day: "numeric", year: "numeric" });
}

/** "Jan 5, 3:04 PM" in US Central. */
export function fmtDateTime(d: string | Date | null | undefined) {
  if (!d) return "";
  const dt = typeof d === "string" ? new Date(d) : d;
  return dt.toLocaleString("en-US", { timeZone: COMPANY_TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "January 2027" for "2027-01" (or a date in it). */
export function monthLabel(ym: string) {
  const [y, m] = ym.slice(0, 7).split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 15)).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
}

/** The working month and the one before (YYYY-MM, US Central). */
export const thisMonth = () => businessMonth();
export const lastMonth = () => prevMonth(businessMonth());

export const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** Whole days from today (US Central) to a YYYY-MM-DD day: 0 today, negative when past. */
export const daysUntil = (iso: string) => daysBetween(businessToday(), iso.slice(0, 10));

/** A date and time in US Central, as the Timeline shows them: "Dec 28, 2026, 3:04 PM CT". */
export function fmtCentral(d: string | Date | null | undefined) {
  if (!d) return "";
  const dt = typeof d === "string" ? new Date(d) : d;
  return `${dt.toLocaleString("en-US", { timeZone: COMPANY_TZ, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })} CT`;
}

/** "3:04 PM CT". */
export const fmtTimeCentral = (d: string | Date) => `${(typeof d === "string" ? new Date(d) : d).toLocaleTimeString("en-US", { timeZone: COMPANY_TZ, hour: "numeric", minute: "2-digit" })} CT`;
