// Report days and the clean start (part 3A). Run with: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reportState, paymentsCount, prevMonth, nextMonth, daysBetween, cleanDueDay, ordinal, dateIn } from "../src/lib/schedule.ts";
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
