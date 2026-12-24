// Daily reminders (part 3B). Pure logic and the run loop with fake claim / bell / Slack: nothing is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { digestFor, dueNow, onWorkday, reportItems, runReminders, remindAtOf, type RAccount, type RInput, type RPerson, type Digest } from "../src/lib/reminders-core.ts";

const people: RPerson[] = [
  { id: "seo", name: "Sana SEO", role: "backend", active: true },
  { id: "dev", name: "Dev Web", role: "backend", active: true },
  { id: "cs", name: "Cara CS", role: "cs", active: true },
  { id: "lead", name: "Leo Lead", role: "lead", active: true },
  { id: "adm", name: "Ada Admin", role: "admin", active: true },
  { id: "gone", name: "Gone SEO", role: "backend", active: false },
];
const acc = (o: Partial<RAccount> = {}): RAccount => ({
  id: "a1", business: "Acme", status: "Active", approval: "approved", client_since: "2026-06-01", report_due_day: 5,
  cs_id: "cs", lead_id: "lead", backend: [{ user_id: "dev", specialty: "Web" }, { user_id: "seo", specialty: "SEO" }], ...o,
});
const input = (o: Partial<RInput> = {}): RInput => ({ people, accounts: [acc()], uploaded: new Set(), access: [], countingFrom: "2027-01", sentOnce: new Set(), ...o });
const lines = (id: string, date: string, i = input()) => digestFor(people.find((p) => p.id === id)!, date, i)?.lines ?? [];

test("report days: 4 before, 1 before, on the day, then each working day while late; SEO person first", () => {
  // due Fri 2027-01-05? 2027-01-05 is a Tuesday
  assert.match(lines("seo", "2027-01-01")[0]!, /December 2026 report for Acme: due Tue, Jan 5 \(in 4 days\)/);
  assert.deepEqual(lines("seo", "2027-01-02"), []); // Saturday: no message at all
  assert.deepEqual(lines("seo", "2027-01-03"), []);
  assert.match(lines("seo", "2027-01-04")[0]!, /in 1 day/);
  assert.match(lines("seo", "2027-01-05")[0]!, /due today/);
  assert.match(lines("seo", "2027-01-06")[0]!, /1 day late/);
  assert.match(lines("seo", "2027-01-11")[0]!, /6 days late/);
  assert.deepEqual(lines("dev", "2027-01-05"), []); // the SEO person, not the first backend person
  assert.deepEqual(lines("seo", "2026-12-31"), []); // before the clean start: the November report is never asked for
});

test("no SEO person: the first backend person; no backend person: the lead and CS hear it is late, once", () => {
  const noSeo = input({ accounts: [acc({ backend: [{ user_id: "dev", specialty: "Web" }] })] });
  assert.equal(lines("dev", "2027-01-05", noSeo).length, 1);
  const none = input({ accounts: [acc({ backend: [] })] });
  assert.deepEqual(lines("seo", "2027-01-06", none), []);
  const d = digestFor(people[3]!, "2027-01-06", none)!;
  assert.match(d.lines[0]!, /late .*No backend person is assigned/);
  assert.deepEqual(d.onceKeys, ["late:a1:2026-12:lead"]);
  assert.deepEqual(lines("lead", "2027-01-07", { ...none, sentOnce: new Set(d.onceKeys) }), []); // only once
  // deactivated SEO person: falls back to the active one, and the deactivated person gets nothing
  const gone = input({ accounts: [acc({ backend: [{ user_id: "gone", specialty: "SEO" }, { user_id: "dev", specialty: "Web" }] })] });
  assert.equal(lines("dev", "2027-01-05", gone).length, 1);
  assert.equal(digestFor(people[5]!, "2027-01-05", gone), null);
});

test("uploaded stops it; only approved Active or Past due clients past their first full month", () => {
  assert.deepEqual(lines("seo", "2027-01-06", input({ uploaded: new Set(["a1:2026-12"]) })), []);
  for (const o of [{ status: "Onboarding" }, { status: "On hold" }, { approval: "pending" }, { client_since: "2026-12-10" }])
    assert.deepEqual(lines("seo", "2027-01-05", input({ accounts: [acc(o)] })), [], JSON.stringify(o));
  assert.equal(lines("seo", "2027-01-05", input({ accounts: [acc({ status: "Past due", client_since: "2026-11-30" })] })).length, 1);
});

test("the 28th, month and year ends, weekends", () => {
  const d28 = input({ accounts: [acc({ report_due_day: 28 })] });
  // due Thu 2027-01-28: 4 before is Sun 24 -> Fri 22
  assert.equal(onWorkday("2027-01-24"), "2027-01-22");
  assert.match(lines("seo", "2027-01-22", d28)[0]!, /in 6 days/);
  assert.match(lines("seo", "2027-01-27", d28)[0]!, /in 1 day/);
  assert.match(lines("seo", "2027-02-01", d28)[0]!, /4 days late/);
  // due on the 1st: the reminder 4 days before falls in the month before (and the year before)
  const d1 = input({ accounts: [acc({ report_due_day: 1 })], countingFrom: "2027-01" });
  // Feb 1 due (Mon): 4 before = Thu Jan 28; 1 before is Sun Jan 31 -> Fri Jan 29 (and January's own report, due Jan 1, is late)
  assert.deepEqual(reportItems("2027-01-29", d1).map((r) => [r.covers, r.late]), [["2026-12", 28], ["2027-01", null]]);
  assert.match(lines("seo", "2027-01-29", d1).join(), /January 2027 report .*due Mon, Feb 1/);
  assert.match(lines("seo", "2027-01-28", d1).join(), /in 4 days/);
  const ye = input({ accounts: [acc({ report_due_day: 1 })], countingFrom: "2026-12" });
  assert.match(lines("seo", "2026-12-28", ye).join(), /December 2026 report for Acme: due Fri, Jan 1 \(in 4 days\)/);
  // due on a Sunday (2027-02-28): "on the day" moves to Friday 26th, and Monday is 1 day late
  const sun = input({ accounts: [acc({ report_due_day: 28 })] });
  assert.match(lines("seo", "2027-02-26", sun).join(), /in 2 days/);
  assert.match(lines("seo", "2027-03-01", sun).join(), /1 day late/);
});

test("time of day and daylight saving in both zones; Monday to Friday where the person is", () => {
  const seo = people[0]!;
  assert.deepEqual(remindAtOf("backend", undefined), { hour: 12, zone: "Asia/Karachi" });
  assert.deepEqual(remindAtOf("cs", undefined), { hour: 10, zone: "America/New_York" });
  assert.deepEqual(remindAtOf("cs", "15 Asia/Karachi"), { hour: 15, zone: "Asia/Karachi" });
  assert.deepEqual(remindAtOf("cs", "25 Asia/Karachi"), { hour: 10, zone: "America/New_York" });
  // Karachi has no daylight saving: 12:00 PKT = 07:00 UTC all year
  assert.equal(dueNow(seo, new Date("2027-01-05T06:59:00Z")).due, false);
  assert.equal(dueNow(seo, new Date("2027-01-05T07:00:00Z")).due, true);
  assert.equal(dueNow(seo, new Date("2027-07-06T07:00:00Z")).due, true);
  const cs = people[2]!;
  // New York: 10:00 = 15:00 UTC in winter (EST), 14:00 UTC in summer (EDT); the switch days too
  assert.equal(dueNow(cs, new Date("2027-01-05T14:30:00Z")).due, false);
  assert.equal(dueNow(cs, new Date("2027-01-05T15:00:00Z")).due, true);
  assert.equal(dueNow(cs, new Date("2027-07-06T14:00:00Z")).due, true);
  assert.equal(dueNow(cs, new Date("2027-03-15T14:00:00Z")).due, true); // Monday after the spring change
  assert.equal(dueNow(cs, new Date("2027-11-08T14:30:00Z")).due, false); // Monday after the autumn change: still 9:30
  // late Friday in New York is already Saturday in Karachi: no message there
  assert.equal(dueNow(seo, new Date("2027-01-08T20:00:00Z")).date, "2027-01-09");
  assert.equal(dueNow(seo, new Date("2027-01-08T20:00:00Z")).due, false);
});

test("access waiting 3+ days goes to the CS owner; Monday summary to admins", () => {
  const i = input({ access: [{ account_id: "a1", label: "Google Business Profile", since: "2027-01-01" }, { account_id: "a1", label: "Website", since: "2027-01-04" }], accounts: [acc(), acc({ id: "a2", business: "Bolt", status: "Onboarding", client_since: "2026-10-01" })] });
  assert.match(lines("cs", "2027-01-04", i).join(), /Acme is still waiting on the client for Google Business Profile \(up to 3 days\)/);
  assert.deepEqual(lines("cs", "2027-01-01", input()), []);
  const mon = lines("adm", "2027-01-11", i).join("\n");
  assert.match(mon, /1 late report\. Sana SEO: 1/);
  assert.match(mon, /1 client waiting on the client for access/);
  assert.match(mon, /Onboarding for 30\+ days: Bolt/);
  assert.deepEqual(lines("adm", "2027-01-12", i), []); // only Mondays
});

test("one message per person per day: running twice sends once; a failed bell is retried, a failed Slack is not", async () => {
  const at = new Date("2027-01-06T16:00:00Z"); // Wednesday: everyone's time has come
  const claimed = new Set<string>();
  const bells: Digest[] = [];
  const slacks: string[] = [];
  let bellFails = 1;
  const deps = {
    claim: async (k: string) => (claimed.has(k) ? false : (claimed.add(k), true)),
    release: async (ks: string[]) => { ks.forEach((k) => claimed.delete(k)); },
    bell: async (d: Digest) => { if (d.user_id === "lead" && bellFails-- > 0) throw new Error("db down"); bells.push(d); },
    slack: async (d: Digest) => { slacks.push(d.user_id); if (d.user_id === "seo") throw new Error("slack down"); },
  };
  const i = input({ accounts: [acc()] });
  const r1 = await runReminders(at, i, deps);
  assert.deepEqual(r1, { sent: 2, already: 0, empty: 2, failed: 1 }); // seo (its Slack failed) and cs (late notice) sent; lead's bell failed
  assert.deepEqual(bells.map((b) => b.user_id).sort(), ["cs", "seo"]);
  i.sentOnce = new Set([...claimed].filter((k) => k.startsWith("late:")));
  const r2 = await runReminders(at, i, deps); // a second run in the same hour
  assert.deepEqual(r2, { sent: 1, already: 2, empty: 2, failed: 0 }); // lead now gets it; seo and cs are not sent twice
  assert.deepEqual(bells.map((b) => b.user_id).sort(), ["cs", "lead", "seo"]);
  assert.equal(slacks.filter((s) => s === "seo").length, 1);
  assert.ok(!bells.some((b) => /\$|password|amount/i.test(b.text)));
});
