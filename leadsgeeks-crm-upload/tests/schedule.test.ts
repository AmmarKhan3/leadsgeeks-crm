// Report days and the clean start (part 3A). Run with: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reportState, paymentsCount, prevMonth, nextMonth, daysBetween, cleanDueDay, ordinal, dateIn, businessToday, businessMonth, billingDue, monthsBack } from "../src/lib/schedule.ts";
import { daysUntil, fmtCentral, fmtDate, fmtDateTime, lastMonth, monthLabel, thisMonth } from "../src/lib/format.ts";
import { dateRange } from "../src/lib/followups-core.ts";
import { timeOfDay } from "../src/lib/vault-core.ts";
import { mock } from "node:test";
import { findOverdue } from "../src/lib/overdue.ts";

const base = { dueDay: 5, clientSince: "2025-03-10", status: "Active", approval: "approved", uploaded: false, countingFrom: "2027-01" };

test("months: previous and next across year ends; day counts", () => {
  assert.equal(prevMonth("2027-01"), "2026-12");
  assert.equal(prevMonth("2027-03"), "2027-02");
  assert.equal(nextMonth("2026-12"), "2027-01");
  assert.equal(daysBetween("2027-02-27", "2027-03-01"), 2);
  assert.equal(daysBetween("2028-02-28", "2028-03-01"), 2); // leap year
  assert.equal(cleanDueDay(28), 28);
  assert.equal(cleanDueDay(29), 5);
  assert.equal(cleanDueDay("x"), 5);
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 28].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "28th"]);
});

test("clean start: nothing before January 2027 counts (December 2026 report is the first)", () => {
  assert.equal(reportState({ ...base, today: "2026-12-24" }).state, "none"); // November report: before the clean start
  assert.equal(reportState({ ...base, today: "2026-12-31" }).state, "none");
  const jan = reportState({ ...base, today: "2027-01-02" });
  assert.deepEqual(jan, { state: "upcoming", covers: "2026-12", due: "2027-01-05", days: 3 });
  assert.equal(paymentsCount("2026-12"), false);
  assert.equal(paymentsCount("2027-01"), true);
  assert.equal(paymentsCount("2026-12", "2026-11"), true);
});

test("report states around the due day, including the 28th and February", () => {
  assert.equal(reportState({ ...base, today: "2027-01-05" }).state, "today");
  assert.deepEqual(reportState({ ...base, today: "2027-01-08" }), { state: "late", covers: "2026-12", due: "2027-01-05", days: 3 });
  assert.equal(reportState({ ...base, today: "2027-01-08", uploaded: true }).state, "uploaded");
  const feb = reportState({ ...base, dueDay: 28, today: "2027-02-28" });
  assert.deepEqual(feb, { state: "today", covers: "2027-01", due: "2027-02-28", days: 0 });
  assert.equal(reportState({ ...base, dueDay: 28, today: "2027-02-27" }).days, 1);
  // a new month starts a new report: on 1 March the February report is upcoming, not late
  assert.deepEqual(reportState({ ...base, dueDay: 28, today: "2027-03-01" }), { state: "upcoming", covers: "2027-02", due: "2027-03-28", days: 27 });
  // year end: the December 2027 report is due in January 2028
  assert.equal(reportState({ ...base, today: "2028-01-06" }).covers, "2027-12");
});

test("who is expected: approved, Active or Past due, past the first full month", () => {
  const t = "2027-02-10";
  assert.equal(reportState({ ...base, today: t, status: "Past due" }).state, "late");
  assert.equal(reportState({ ...base, today: t, status: "Onboarding" }).state, "none");
  assert.equal(reportState({ ...base, today: t, status: "Paused" }).state, "none");
  assert.equal(reportState({ ...base, today: t, approval: "pending" }).state, "none");
  assert.equal(reportState({ ...base, today: t, clientSince: "2027-01-03" }).state, "none"); // January not a full month
  assert.equal(reportState({ ...base, today: t, clientSince: "2026-12-31" }).state, "late");
});

test("payment reminders never count months before the clean start", () => {
  const input = { today: "2026-12-20", accounts: [{ id: "a", business: "A", status: "Active", approval: "approved", client_since: "2025-01-01", cs_id: "c" }], billing: [{ account_id: "a", billing_day: 5 }], paidThisMonth: new Set<string>(), remindedThisMonth: new Set<string>(), billable: ["Active", "Past due"] };
  assert.equal(findOverdue(input).length, 0);
  assert.equal(findOverdue({ ...input, today: "2027-01-20" }).length, 1);
});

test("dates in a time zone", () => {
  const at = new Date("2027-01-01T03:00:00Z");
  assert.equal(dateIn("America/New_York", at), "2026-12-31");
  assert.equal(dateIn("Asia/Karachi", at), "2027-01-01");
});

// ---------------------------------------------------------------- US Central, the company's time
// 23:30 CT on Mon 4 Jan 2027 = 05:30 UTC Tue 5 Jan (already Tue in Eastern and UTC); 00:30 CT Tue 5 Jan = 06:30 UTC
const before = new Date("2027-01-05T05:30:00Z"), after = new Date("2027-01-05T06:30:00Z");

test("the working date is US Central on both sides of midnight", () => {
  assert.equal(businessToday(before), "2027-01-04");
  assert.equal(dateIn("America/New_York", before), "2027-01-05"); // already the next day in Eastern
  assert.equal(businessToday(after), "2027-01-05");
  // month change: 23:30 CT on 31 Jan is 1 Feb in UTC and Eastern
  assert.equal(businessMonth(new Date("2027-02-01T05:30:00Z")), "2027-01");
  assert.equal(businessMonth(new Date("2027-02-01T06:30:00Z")), "2027-02");
  // daylight saving: 23:30 CDT on 1 Jul = 04:30 UTC 2 Jul
  assert.equal(businessToday(new Date("2027-07-02T04:30:00Z")), "2027-07-01");
  assert.equal(businessToday(new Date("2027-07-02T05:30:00Z")), "2027-07-02");
});

test("report due and late counts follow the Central day", () => {
  const r = (at: Date) => reportState({ today: businessToday(at), dueDay: 5, clientSince: "2026-06-01", status: "Active", approval: "approved", uploaded: false, countingFrom: "2027-01" });
  assert.deepEqual([r(before).state, r(before).days], ["upcoming", 1]); // 23:30 CT Mon 4 Jan: due tomorrow
  assert.deepEqual([r(after).state, r(after).days], ["today", 0]);
  const late = (at: Date) => reportState({ today: businessToday(at), dueDay: 5, clientSince: "2026-06-01", status: "Active", approval: "approved", uploaded: false, countingFrom: "2027-01" });
  assert.deepEqual([late(new Date("2027-01-07T05:30:00Z")).state, late(new Date("2027-01-07T05:30:00Z")).days], ["late", 1]); // 23:30 CT Wed 6 Jan
  assert.deepEqual([late(new Date("2027-01-07T06:30:00Z")).days], [2]);
});

test("a contact's default day and the 7-days-back limit follow the Central day", () => {
  assert.deepEqual(dateRange(businessToday(before)), { min: "2026-12-28", max: "2027-01-04" });
  assert.deepEqual(dateRange(businessToday(after)), { min: "2026-12-29", max: "2027-01-05" });
});

test("billing due day: this month's day, the last day in a shorter month, on the Central date", () => {
  assert.equal(billingDue("2027-01-04", 5), "2027-01-05");
  assert.equal(billingDue("2027-02-10", 28), "2027-02-28");
  assert.equal(billingDue("2027-02-10", 31), "2027-02-28");
  assert.equal(billingDue("2028-02-10", 30), "2028-02-29");
  assert.equal(daysBetween(businessToday(before), billingDue(businessToday(before), 4)), 0); // due today, not yesterday
  assert.deepEqual(monthsBack(3, "2027-01"), ["2027-01", "2026-12", "2026-11"]);
});

test("format: date-only values never move a day; timestamps show in Central with CT", () => {
  // a YYYY-MM-DD day is that day, whatever the zone this runs in
  for (const tz of ["UTC", "America/Chicago", "Asia/Karachi", "Pacific/Auckland", "Pacific/Honolulu"]) {
    process.env.TZ = tz;
    assert.equal(fmtDate("2027-01-04"), "Jan 4, 2027", tz);
    assert.equal(fmtDate("2027-03-14"), "Mar 14, 2027", tz);
    assert.equal(monthLabel("2027-01"), "January 2027", tz);
    assert.equal(monthLabel("2027-03-01"), "March 2027", tz);
    // a timestamp: its day and time in Central
    assert.equal(fmtDate("2027-01-05T05:30:00Z"), "Jan 4, 2027", tz);
    assert.equal(fmtDateTime("2027-01-05T05:30:00Z"), "Jan 4, 11:30 PM", tz);
    assert.equal(fmtCentral("2027-01-05T05:30:00Z"), "Jan 4, 2027, 11:30 PM CT", tz);
    assert.equal(fmtCentral("2027-07-02T04:30:00Z"), "Jul 1, 2027, 11:30 PM CT", tz); // CDT
    assert.equal(timeOfDay("2027-01-05T05:30:00Z"), "11:30 PM CT", tz);
  }
  process.env.TZ = "UTC";
});

test("this month, last month and days until: the Central day, on both sides of midnight", () => {
  const t = mock.timers;
  t.enable({ apis: ["Date"], now: new Date("2027-02-01T05:30:00Z") }); // 23:30 CT on Sun 31 Jan
  try {
    assert.equal(thisMonth(), "2027-01");
    assert.equal(lastMonth(), "2026-12");
    assert.equal(daysUntil("2027-01-31"), 0);
    assert.equal(daysUntil("2027-02-01"), 1);
    assert.equal(daysUntil("2027-01-30"), -1);
    t.setTime(new Date("2027-02-01T06:30:00Z").getTime()); // 00:30 CT on Mon 1 Feb
    assert.equal(thisMonth(), "2027-02");
    assert.equal(lastMonth(), "2027-01");
    assert.equal(daysUntil("2027-02-01"), 0);
    // 1 March after 28 February, and the year change
    t.setTime(new Date("2027-03-01T06:30:00Z").getTime());
    assert.equal(lastMonth(), "2027-02");
    t.setTime(new Date("2027-01-01T05:30:00Z").getTime()); // 23:30 CT on 31 Dec 2026
    assert.equal(thisMonth(), "2026-12");
    assert.equal(lastMonth(), "2026-11");
  } finally {
    t.reset();
  }
});
