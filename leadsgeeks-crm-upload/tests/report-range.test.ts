// Reports cover a range of days: which due date a range counts for, the checks on the dates, the prefill and the
// names. Run with: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addMonth, dueOfSlot, isDay, logValue, monthRange, pickSlot, prefillRange, rangeLabel, rangeProblem, reportName, slotAllowed, slotOfDue, weekdayLabel } from "../src/lib/report-range.ts";
import { reportState } from "../src/lib/schedule.ts";
import { reportItems, digestFor, type RInput } from "../src/lib/reminders-core.ts";
import { buildTimeline } from "../src/lib/timeline-core.ts";
import { channelLine } from "../src/lib/channel-core.ts";

const none = () => false;
const has = (...slots: string[]) => (s: string) => slots.includes(s);
const due = (to: string, day: number, taken: (s: string) => boolean = none, from = "2027-01") => pickSlot(to, day, from, taken).due;

test("the owner's examples, report day 5", () => {
  assert.equal(due("2026-12-15", 5), "2027-01-05"); // Dec 5 is before the clean start, so it does not count
  assert.equal(due("2026-12-31", 5), "2027-01-05");
  assert.equal(due("2027-01-10", 5), "2027-01-05"); // the Jan 5 report is still missing: this fills it
  assert.equal(due("2027-01-10", 5, has("2026-12")), "2027-02-05"); // already uploaded: the next one
});

test("report day 20: To Jan 15 counts for Jan 20", () => {
  assert.equal(due("2027-01-15", 20), "2027-01-20");
});

test("the slot is the month before the due date", () => {
  const p = pickSlot("2026-12-15", 5, "2027-01", none);
  assert.equal(p.slot, "2026-12");
  assert.equal(slotOfDue("2027-01-05"), "2026-12");
  assert.equal(dueOfSlot("2026-12", 5), "2027-01-05");
  assert.deepEqual(p.options.map((o) => o.due), ["2026-12-05", "2027-01-05", "2027-02-05"]);
});

test("To on the report day counts for that day", () => {
  assert.equal(due("2027-02-05", 5), "2027-02-05");
  assert.equal(due("2027-03-01", 1), "2027-03-01");
  assert.equal(due("2027-03-28", 28), "2027-03-28");
});

test("the 10-day limit, on both sides", () => {
  // report day 5, the Feb 5 report missing
  assert.equal(due("2027-02-15", 5), "2027-02-05"); // 10 days after: fills it
  assert.equal(due("2027-02-16", 5), "2027-03-05"); // 11 days after: the next one
  assert.equal(due("2027-02-06", 5), "2027-02-05"); // the day after
});

test("year change", () => {
  assert.equal(due("2027-12-20", 5), "2028-01-05");
  assert.equal(pickSlot("2027-12-20", 5, "2027-01", none).slot, "2027-12");
  assert.equal(due("2028-01-08", 5), "2028-01-05");
  assert.equal(due("2028-01-08", 5, has("2027-12")), "2028-02-05");
  // Dec 31 is 3 days after the Dec 28 report: it fills that one while it is missing
  assert.deepEqual(pickSlot("2027-12-31", 28, "2027-01", none).options.map((o) => o.due), ["2027-11-28", "2027-12-28", "2028-01-28"]);
  assert.deepEqual(pickSlot("2027-12-31", 28, "2027-01", has("2027-11")).options.map((o) => o.due), ["2027-12-28", "2028-01-28", "2028-02-28"]);
});

test("report days 1 and 28, and February", () => {
  assert.equal(due("2027-01-31", 1), "2027-02-01");
  assert.equal(due("2027-02-01", 1), "2027-02-01");
  assert.equal(due("2027-02-02", 1), "2027-02-01"); // 1 day after the missing Feb 1 report
  assert.equal(due("2027-02-12", 1), "2027-03-01"); // 11 days after
  assert.equal(due("2027-02-28", 28), "2027-02-28");
  assert.equal(due("2027-03-01", 28), "2027-02-28"); // 1 day after (February is short)
  assert.equal(due("2027-03-10", 28), "2027-02-28"); // 10 days after
  assert.equal(due("2027-03-11", 28), "2027-03-28"); // 11
  assert.equal(due("2028-03-10", 28), "2028-03-28"); // a leap year: 11 days after Feb 28, 2028
  assert.equal(due("2027-02-20", 28), "2027-02-28");
});

test("only the worked-out due date or the one before or after is accepted", () => {
  const p = pickSlot("2026-12-15", 5, "2027-01", none); // Jan 5 (slot 2026-12)
  assert.equal(slotAllowed("2026-11", p), true);
  assert.equal(slotAllowed("2026-12", p), true);
  assert.equal(slotAllowed("2027-01", p), true);
  assert.equal(slotAllowed("2026-10", p), false);
  assert.equal(slotAllowed("2027-02", p), false);
});

test("the dates are checked", () => {
  const today = "2026-12-30";
  assert.equal(rangeProblem("2026-11-15", "2026-12-15", today), null);
  assert.match(rangeProblem("2026-12-16", "2026-12-15", today)!, /on or before/);
  assert.match(rangeProblem("2026-12-15", "2026-12-31", today)!, /after today/);
  assert.equal(rangeProblem("2026-12-30", "2026-12-30", today), null); // one day, today
  assert.equal(rangeProblem("2026-09-29", "2026-12-30", today), null); // 92 days
  assert.match(rangeProblem("2026-09-28", "2026-12-30", today)!, /at most 92/);
  assert.match(rangeProblem("", "2026-12-15", today)!, /both dates/);
  assert.match(rangeProblem("2026-02-30", "2026-03-15", today)!, /both dates/);
  assert.equal(isDay("2028-02-29"), true);
  assert.equal(isDay("2027-02-29"), false);
});

test("prefill: from the last report's To to a month later, or today; else the last full month", () => {
  assert.deepEqual(prefillRange({ start: "2026-10-15", end: "2026-11-15" }, "2026-12-30"), { from: "2026-11-15", to: "2026-12-15" });
  assert.deepEqual(prefillRange({ start: "2026-11-15", end: "2026-12-15" }, "2026-12-30"), { from: "2026-12-15", to: "2026-12-30" });
  assert.deepEqual(prefillRange(null, "2026-12-30"), { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(prefillRange({ start: null, end: null }, "2027-03-02"), { from: "2027-02-01", to: "2027-02-28" });
  assert.deepEqual(prefillRange(null, "2027-01-03"), { from: "2026-12-01", to: "2026-12-31" });
  // the latest report was saved by month, for the last full month: start the day after that month, up to today
  assert.deepEqual(prefillRange({ month: "2026-11-01", start: null, end: null }, "2026-12-30"), { from: "2026-12-01", to: "2026-12-30" });
  assert.deepEqual(prefillRange({ month: "2026-12-01", start: null, end: null }, "2027-01-01"), { from: "2027-01-01", to: "2027-01-01" }); // the first day of a month
  // saved by month for an older month: the last full month, as before
  assert.deepEqual(prefillRange({ month: "2026-10-01", start: null, end: null }, "2026-12-30"), { from: "2026-11-01", to: "2026-11-30" });
  // with dates, on the first day of a month: from its To, up to today
  assert.deepEqual(prefillRange({ month: "2026-11-01", start: "2026-11-01", end: "2026-11-30" }, "2026-12-01"), { from: "2026-11-30", to: "2026-12-01" });
  assert.equal(addMonth("2027-01-31"), "2027-02-28");
  assert.equal(addMonth("2027-12-15"), "2028-01-15");
  assert.deepEqual(monthRange("2026-11"), { from: "2026-11-01", to: "2026-11-30" });
});

test("names: the range, both years when they differ, the month for an old report", () => {
  assert.equal(rangeLabel("2026-11-15", "2026-12-15"), "Nov 15 to Dec 15, 2026");
  assert.equal(rangeLabel("2026-12-15", "2027-01-15"), "Dec 15, 2026 to Jan 15, 2027");
  assert.equal(rangeLabel("2026-12-15", "2026-12-15"), "Dec 15, 2026");
  assert.equal(reportName({ month: "2026-11-01", period_start: null, period_end: null }), "November 2026");
  assert.equal(reportName({ month: "2026-12-01", period_start: "2026-11-15", period_end: "2026-12-15" }), "Nov 15 to Dec 15, 2026");
  assert.equal(weekdayLabel("2027-01-05"), "Tue, Jan 5");
  assert.equal(logValue("2026-11-15/2026-12-15"), "Nov 15 to Dec 15, 2026");
  assert.equal(logValue("2026-11"), "2026-11"); // older Timeline lines stay as they are
});

test("a report with dates fills its slot: late clears, for that due date only", () => {
  const base = { dueDay: 5, clientSince: "2025-03-10", status: "Active", approval: "approved", countingFrom: "2027-01" };
  // a range ending Dec 15 is saved in slot 2026-12, the report due Jan 5
  const slot = pickSlot("2026-12-15", 5, "2027-01", none).slot;
  assert.equal(slot, "2026-12");
  const late = reportState({ ...base, today: "2027-01-08", uploaded: false });
  assert.equal(late.state, "late");
  assert.equal(late.covers, slot); // the screens ask "is there a report in this slot?"
  assert.equal(reportState({ ...base, today: "2027-01-08", uploaded: true }).state, "uploaded");
});

const people = [
  { id: "seo", name: "Sam", role: "backend", active: true, slack_user_id: null, notify_prefs: null },
  { id: "lead", name: "Lena", role: "lead", active: true, slack_user_id: null, notify_prefs: null },
];
const account = { id: "a1", business: "Bluebird", status: "Active", approval: "approved", client_since: "2025-01-01", report_due_day: 5, lead_id: "lead", cs_id: null, backend: [{ user_id: "seo", specialty: "SEO" }] };
const input = (uploaded: string[]): RInput => ({ people, accounts: [account], uploaded: new Set(uploaded), access: [], countingFrom: "2027-01", sentOnce: new Set() } as unknown as RInput);

test("reminders: a report with dates stops the reminder for its due date, and only that one", () => {
  // Jan 8: the Jan 5 report (slot 2026-12) is late
  assert.equal(reportItems("2027-01-08", input([])).length, 1);
  assert.equal(reportItems("2027-01-08", input(["a1:2026-12"])).length, 0);
  // Feb 4 (1 day before Feb 5): a report saved for Jan 5 does not stop the Feb 5 reminder
  const feb = reportItems("2027-02-04", input(["a1:2026-12"]));
  assert.deepEqual(feb.map((r) => r.due), ["2027-02-05"]);
  assert.equal(reportItems("2027-02-04", input(["a1:2026-12", "a1:2027-01"])).length, 0);
});

test("reminders name a missing report by its due date", () => {
  const d = digestFor(people[0] as never, "2027-01-08", input([]))!;
  assert.ok(d.lines.some((l) => l === "Upload the report for Bluebird: due Tue, Jan 5, now 3 days late."), d.lines.join(" | "));
  const soon = digestFor(people[0] as never, "2027-02-01", input(["a1:2026-12"]))!;
  assert.ok(soon.lines.some((l) => l === "Upload the report for Bluebird: due Fri, Feb 5 (in 4 days)."), soon.lines.join(" | "));
  const lead = digestFor(people[1] as never, "2027-01-08", input([]))!;
  assert.ok(lead.lines.some((l) => l.startsWith("The report for Bluebird due Tue, Jan 5 is 3 days late.")), lead.lines.join(" | "));
  assert.ok(!d.lines.concat(lead.lines).some((l) => /December 2026/.test(l)));
});

test("Timeline: dates spelled out; a report with dates is never shown twice", () => {
  const by = { name: "Sam", role: "backend" };
  const items = buildTimeline({
    changes: [
      { id: "1", at: "2027-01-02T15:00:00Z", area: "Reports", text: "Report uploaded", from_value: "", to_value: "2026-11-15/2026-12-15", by_p: by },
      { id: "2", at: "2027-01-03T15:00:00Z", area: "Reports", text: "Report dates changed", from_value: "2026-11-15/2026-12-15", to_value: "2026-11-16/2026-12-15", by_p: by },
      { id: "3", at: "2026-12-02T15:00:00Z", area: "Reports", text: "Report uploaded", from_value: "", to_value: "2026-11", by_p: by },
    ],
    reports: [
      { id: "r1", month: "2026-12-01", period_start: "2026-11-16", file_name: "a.pdf", uploaded_at: "2027-01-02T15:00:00Z", uploader: by },
      { id: "r2", month: "2026-11-01", period_start: null, file_name: "b.pdf", uploaded_at: "2026-12-02T15:00:00Z", uploader: by },
    ],
    loggedReportMonths: new Set(["2026-11-15", "2026-11-16", "2026-11"]),
  } as never);
  assert.equal(items.length, 3);
  assert.equal(items.find((i) => i.text === "Report dates changed")?.from, "Nov 15 to Dec 15, 2026");
  assert.equal(items.find((i) => i.text === "Report dates changed")?.to, "Nov 16 to Dec 15, 2026");
  assert.equal(items.find((i) => i.key === "c3")?.to, "2026-11");
});

test("the crm channel names the report by its dates, or its month", () => {
  assert.equal(channelLine({ kind: "report_uploaded", who: "Sam", business: "Bluebird", month: "2026-12", name: "Nov 15 to Dec 15, 2026" }), ":bar_chart: Sam uploaded the Nov 15 to Dec 15, 2026 report for *Bluebird*");
  assert.equal(channelLine({ kind: "report_deleted", who: "Sam", business: "Bluebird", month: "2026-11" }), ":wastebasket: Sam deleted the November 2026 report for *Bluebird*");
});
