// Follow-ups: the pure rule (followups-core.ts) and its lines in the daily reminders. Nothing is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FU_PAGE, byMonth, canFollowUp, countText, dateRange, followUpLine, followUpState, followUpWeekly, januarySpread, lastText, nextWorkday, readFollowUpStats, type FuClient, type FuPerson, type FuStats, type FuStatsRow } from "../src/lib/followups-core.ts";
import { digestFor, dueNow, type RInput, type RPerson } from "../src/lib/reminders-core.ts";

const live = { approval: "approved", status: "Active" };
// a client whose clock started on 4 January 2027 with its first reminder that day (the earliest of the spread)
const st = (o: Partial<FuStats> = {}): FuStats => ({ last_on: null, recent: [], counts_from: "2027-01-04", first_reminder: "2027-01-04", ...o });
const days = (...ds: string[]) => st({ last_on: [...ds].sort().at(-1) ?? null, recent: ds });

test("10-day rule: on at 10 days since the latest contact, off at 9", () => {
  const s = days("2027-02-01");
  assert.equal(followUpState(live, s, "2027-02-10").reminderOn, false); // 9 days
  assert.equal(followUpState(live, s, "2027-02-11").reminderOn, true); // 10 days
  assert.equal(followUpState(live, s, "2027-02-11").quietDays, 10);
  assert.equal(followUpState(live, s, "2027-02-25").reminderOn, true); // goes on until a contact is logged
  assert.equal(followUpState(live, days("2027-02-01", "2027-02-20"), "2027-02-25").reminderOn, false);
});

test("rolling 30 days including today, and its edges", () => {
  const today = "2027-03-31";
  // 30 days including today: from 2 March to 31 March
  const s = days("2027-03-01", "2027-03-02", "2027-03-31");
  assert.equal(followUpState(live, s, today).count, 2);
  assert.equal(followUpState(live, s, "2027-04-01").count, 1); // 2 March drops out on 1 April
  assert.equal(followUpState(live, days("2027-04-01"), today).count, 1); // a later-dated contact (another time zone) counts as today
});

test("several contacts on one day all count; more than 3 is shown as the real number", () => {
  const s = days("2027-03-10", "2027-03-10", "2027-03-10", "2027-03-12", "2027-03-14", "2027-03-15");
  const x = followUpState(live, s, "2027-03-20");
  assert.equal(x.count, 6);
  assert.equal(x.under, false);
  assert.equal(countText(x), "6 in 30 days");
});

test("minimum met but quiet: amber, reminder on; quiet and under: red", () => {
  const met = followUpState(live, days("2027-02-20", "2027-02-21", "2027-02-22"), "2027-03-04");
  assert.equal(met.reminderOn, true);
  assert.equal(met.tone, "amber");
  const under = followUpState(live, days("2027-02-22"), "2027-03-04");
  assert.equal(under.tone, "red");
  assert.equal(countText(under), "1 of 3 in 30 days");
  assert.equal(lastText(under), "No contact for 10 days");
  assert.equal(lastText(followUpState(live, days("2027-03-01"), "2027-03-05")), "Contacted 4 days ago");
  assert.equal(lastText(followUpState(live, days("2027-03-05"), "2027-03-05")), "Contacted today");
  assert.equal(lastText(followUpState(live, st(), "2027-03-05")), "No contact logged");
});

test("the first 30 days: nobody is under the minimum before 30 days since the start", () => {
  const s = days("2027-01-05");
  assert.equal(followUpState(live, s, "2027-02-02").under, false); // 29 days after 4 January
  assert.equal(followUpState(live, s, "2027-02-02").tone, "amber");
  assert.equal(followUpState(live, s, "2027-02-03").under, true); // 30 days
  assert.equal(followUpState(live, s, "2027-02-03").tone, "red");
});

test("weekends: a reminder due on a Saturday starts on the Monday", () => {
  // last contact Wed 3 Feb 2027 -> due Sat 13 Feb -> starts Mon 15 Feb
  const x = followUpState(live, days("2027-02-03"), "2027-02-08");
  assert.equal(x.remindFrom, "2027-02-15");
  assert.equal(nextWorkday("2027-02-14"), "2027-02-15");
  assert.equal(nextWorkday("2027-02-12"), "2027-02-12");
});

test("February: 30 days reach back into January; 10 days cross the month", () => {
  const s = days("2027-01-30", "2027-02-01", "2027-02-27");
  assert.equal(followUpState(live, s, "2027-02-28").count, 3); // 30 Jan to 28 Feb
  assert.equal(followUpState(live, s, "2027-03-01").count, 2); // 30 Jan drops out
  assert.equal(followUpState(live, days("2027-02-24"), "2027-03-06").reminderOn, true); // 24 Feb + 10 = 6 Mar
  assert.equal(followUpState(live, days("2028-02-20"), "2028-02-29").reminderOn, false); // leap year: 9 days
  assert.equal(followUpState(live, days("2028-02-20"), "2028-03-01").reminderOn, true);
});

test("the January spread: 28 clients of one CS owner over Monday 4 to Friday 8, 6-6-6-5-5", () => {
  const clients: { id: string; business: string; cs_id: string | null }[] = Array.from({ length: 28 }, (_, i) => ({ id: `c${i}`, business: `Client ${String(i + 1).padStart(2, "0")}`, cs_id: "cs" }));
  clients.push({ id: "o1", business: "Other", cs_id: "cs2" }, { id: "n1", business: "Nobody's", cs_id: null });
  const m = januarySpread(clients);
  const per = new Map<string, number>();
  for (const c of clients.filter((c) => c.cs_id === "cs")) per.set(m.get(c.id)!, (per.get(m.get(c.id)!) ?? 0) + 1);
  assert.deepEqual([...per].sort(), [["2027-01-04", 6], ["2027-01-05", 6], ["2027-01-06", 6], ["2027-01-07", 5], ["2027-01-08", 5]]);
  assert.equal(m.get("c0"), "2027-01-04");
  assert.equal(m.get("c5"), "2027-01-04");
  assert.equal(m.get("o1"), "2027-01-04");
  // before its spread day, a client with no contact has no reminder; from it, it does
  assert.equal(followUpState(live, st({ first_reminder: "2027-01-07" }), "2027-01-06").reminderOn, false);
  assert.equal(followUpState(live, st({ first_reminder: "2027-01-07" }), "2027-01-07").reminderOn, true);
  assert.equal(followUpState(live, st({ first_reminder: "2027-01-07" }), "2026-12-30").remindFrom, "2027-01-07");
});

test("status: only Active, Past due and Onboarding; coming back restarts the 10 days", () => {
  for (const status of ["On hold", "Churned", "Signed"]) {
    const x = followUpState({ approval: "approved", status }, days("2027-01-04"), "2027-03-01");
    assert.equal(x.reminderOn, false);
    assert.equal(x.under, false);
  }
  assert.equal(followUpState({ approval: "approved", status: "On hold" }, st(), "2027-03-01").off, "Off while on hold");
  assert.equal(followUpState({ approval: "pending", status: "Active" }, st(), "2027-03-01").off, "Off until the client is approved");
  for (const status of ["Active", "Past due", "Onboarding"]) assert.equal(followUpState({ approval: "approved", status }, days("2027-01-04"), "2027-03-01").reminderOn, true);
  // back from On hold on 1 March (the clock's new row): no instant reminder, it starts on 11 March
  const back = days("2027-01-10");
  back.counts_from = "2027-03-01";
  back.first_reminder = "2027-03-11";
  assert.equal(followUpState(live, back, "2027-03-01").reminderOn, false);
  assert.equal(followUpState(live, back, "2027-03-01").under, false); // the 30 days restart too
  assert.equal(followUpState(live, back, "2027-03-11").reminderOn, true);
});

test("removed contacts do not count (the database leaves them out of last_on and recent)", () => {
  // what follow_up_stats sends after a removal: the removed day is simply absent
  assert.equal(followUpState(live, days("2027-02-01"), "2027-02-12").reminderOn, true);
  assert.equal(followUpState(live, st({ last_on: null, recent: [] }), "2027-02-12").quietDays, null);
});

test("time zones around midnight: the same contact, judged on each person's own day", () => {
  // 01:30 UTC on Thu 11 Feb 2027 is Wed 10 Feb in Chicago (the default) and Thu 11 Feb in Karachi (a saved choice)
  const at = new Date("2027-02-11T01:30:00Z");
  const ct = dueNow({ id: "a", name: "A", role: "cs", active: true }, at).date;
  const backendDefault = dueNow({ id: "c", name: "C", role: "backend", active: true }, at).date;
  const pk = dueNow({ id: "b", name: "B", role: "backend", active: true, remind_at: "12 Asia/Karachi" }, at).date;
  assert.equal(ct, "2027-02-10");
  assert.equal(backendDefault, "2027-02-10"); // backend is on US Central by default too
  assert.equal(pk, "2027-02-11");
  const s = days("2027-02-01");
  assert.equal(followUpState(live, s, ct).reminderOn, false); // 9 days in Chicago
  assert.equal(followUpState(live, s, pk).reminderOn, true); // 10 days in Karachi
});

test("who may see it: admins, and the CS owner who is CS or a team lead; never backend or sales", () => {
  assert.equal(canFollowUp({ id: "x", role: "admin" }, { cs_id: null }), true);
  assert.equal(canFollowUp({ id: "c", role: "cs" }, { cs_id: "c" }), true);
  assert.equal(canFollowUp({ id: "l", role: "lead" }, { cs_id: "l" }), true);
  assert.equal(canFollowUp({ id: "l", role: "lead" }, { cs_id: "c" }), false);
  assert.equal(canFollowUp({ id: "c", role: "cs" }, { cs_id: "other" }), false);
  assert.equal(canFollowUp({ id: "b", role: "backend" }, { cs_id: "b" }), false);
  assert.equal(canFollowUp({ id: "s", role: "sales" }, { cs_id: "s" }), false);
});

test("date range: today and 7 days back", () => {
  assert.deepEqual(dateRange("2027-03-02"), { min: "2027-02-23", max: "2027-03-02" });
});

test("history grouped by month, newest first", () => {
  const g = byMonth([{ contact_on: "2027-01-08" }, { contact_on: "2027-02-01" }, { contact_on: "2027-01-20" }]);
  assert.deepEqual(g.map(([k, r]) => [k, r.length]), [["2027-02", 1], ["2027-01", 2]]);
  assert.equal(g[1]![1][0]!.contact_on, "2027-01-20");
});

// ------------------------------------------------------------------ the reminder lines
const people: FuPerson[] = [
  { id: "cs", name: "Cara CS", role: "cs", active: true },
  { id: "lead", name: "Leo Lead", role: "lead", active: true },
  { id: "adm", name: "Ada Admin", role: "admin", active: true },
  { id: "be", name: "Ben Backend", role: "backend", active: true },
  { id: "gone", name: "Gone CS", role: "cs", active: false },
];
const client = (id: string, business: string, cs_id: string | null, o: Partial<FuClient> = {}): FuClient => ({ id, business, status: "Active", approval: "approved", cs_id, ...o });

test("grouping of the line: under the minimum first, then longest quiet first; never summaries", () => {
  const today = "2027-03-15"; // Monday
  const clients = [client("a", "Acme", "cs"), client("b", "Birch", "cs"), client("c", "Cedar", "cs"), client("d", "Dune", "cs"), client("h", "Held", "cs", { status: "On hold" })];
  const stats = new Map<string, FuStats>([
    ["a", days("2027-02-20", "2027-02-25", "2027-03-04")], // 11 days, 3 in 30: met
    ["b", days("2027-03-02")], // 13 days, 1 of 3
    ["c", days("2027-03-12")], // 3 days: no reminder
    ["d", days("2027-02-01")], // 42 days, 0 of 3
    ["h", days("2027-01-04")],
  ]);
  const line = followUpLine(people[0]!, clients, stats, today)!;
  assert.equal(line, "No contact in the last 10 days with 3 clients: Dune (42 days, 0 of 3 in 30 days), Birch (13 days, 1 of 3 in 30 days), Acme (11 days, minimum of 3 already met).");
  assert.equal(followUpLine(people[1]!, clients, stats, today), null); // not their clients
  assert.equal(followUpLine({ ...people[0]!, active: false }, clients, stats, today), null);
  assert.equal(followUpLine({ ...people[3]!, id: "cs" }, clients, stats, today), null); // a backend person in cs_id: nothing
});

test("at most 15 names, then 'and N more'", () => {
  const clients = Array.from({ length: 18 }, (_, i) => client(`k${i}`, `Client ${String(i).padStart(2, "0")}`, "cs"));
  const stats = new Map(clients.map((c) => [c.id, days("2027-02-01")] as [string, FuStats]));
  const line = followUpLine(people[0]!, clients, stats, "2027-03-15")!;
  assert.match(line, /^No contact in the last 10 days with 18 clients: /);
  assert.equal((line.match(/\(42 days/g) ?? []).length, 15);
  assert.match(line, /, and 3 more\.$/);
});

test("no contact ever logged, and the first 30 days", () => {
  const line = followUpLine(people[0]!, [client("n", "New Co", "cs")], new Map([["n", st()]]), "2027-01-20")!;
  assert.equal(line, "No contact in the last 10 days with 1 client: New Co (no contact logged, 0 in 30 days so far).");
});

test("Monday summary for admins: per CS owner, and 'No customer success person'", () => {
  const clients = [client("a", "Acme", "cs"), client("b", "Birch", "cs"), client("g", "Gone's", "gone"), client("n", "Nobody's", null), client("x", "Fine", "lead")];
  const stats = new Map<string, FuStats>([
    ["a", days("2027-03-01")],
    ["b", days("2027-03-10", "2027-03-11", "2027-03-12", "2027-03-01")],
    ["g", days("2027-02-01")],
    ["n", days("2027-03-12")],
    ["x", days("2027-03-10", "2027-03-11", "2027-03-12")],
  ]);
  assert.equal(followUpWeekly(people, clients, stats, "2027-03-15"), "Weekly follow-ups: Cara CS: 1 with no contact in 10 days, 1 under 3 in 30 days; No customer success person: 1 with no contact in 10 days, 2 under 3 in 30 days.");
  assert.equal(followUpWeekly(people, [clients[4]!], stats, "2027-03-15"), null);
});

test("in the daily message: the CS owner's line, the admin's Monday line, and nothing for others", () => {
  const rp: RPerson[] = people.map((p) => ({ ...p }));
  const accounts = [{ id: "a", business: "Acme", status: "Active", approval: "approved", client_since: "2026-01-01", report_due_day: 5, cs_id: "cs", lead_id: "lead", backend: [{ user_id: "be", specialty: "SEO" }] }];
  const input: RInput = { people: rp, accounts, uploaded: new Set(["a:2027-02", "a:2027-01"]), access: [], countingFrom: "2027-01", sentOnce: new Set(), followUps: new Map([["a", days("2027-03-01")]]) };
  const csDigest = digestFor(rp[0]!, "2027-03-15", input)!;
  assert.deepEqual(csDigest.lines, ["No contact in the last 10 days with 1 client: Acme (14 days, 1 of 3 in 30 days)."]);
  assert.equal(csDigest.accountId, "a");
  const adm = digestFor(rp[2]!, "2027-03-15", input)!.lines;
  assert.ok(adm.includes("Weekly follow-ups: Cara CS: 1 with no contact in 10 days, 1 under 3 in 30 days."));
  assert.equal(digestFor(rp[2]!, "2027-03-16", input), null); // Tuesday: no weekly line, and not the CS owner
  assert.equal(digestFor(rp[1]!, "2027-03-15", input), null); // the team lead hears nothing
  assert.equal(digestFor(rp[3]!, "2027-03-15", input), null); // backend hears nothing
  assert.equal(digestFor(rp[0]!, "2027-03-13", input), null); // Saturday
  // without follow-up data (older callers) there is no line at all
  assert.equal(digestFor(rp[0]!, "2027-03-15", { ...input, followUps: undefined }), null);
});

test("a contact dated after the viewer's day (another time zone) counts as today, never '-1 days'", () => {
  // an admin on Pakistan time logs a contact for 5 January while it is still 4 January in New York
  const s = days("2027-01-05", "2027-01-02");
  const x = followUpState(live, s, "2027-01-04");
  assert.equal(x.quietDays, 0);
  assert.equal(x.count, 2); // it counts in the 30 days
  assert.equal(lastText(x), "Contacted today"); // the list
  assert.equal(countText(x), "2 in 30 days");
  assert.equal(x.reminderOn, false); // the tab's Reminder fact
  // the reminder line: it never names such a client, and a quiet one next to it reads normally
  const clients = [client("a", "Ahead", "cs"), client("q", "Quiet", "cs")];
  const stats = new Map<string, FuStats>([["a", s], ["q", days("2026-12-20")]]);
  const line = followUpLine(people[0]!, clients, stats, "2027-01-04")!;
  assert.equal(line, "No contact in the last 10 days with 1 client: Quiet (15 days, 1 in 30 days so far).");
  assert.doesNotMatch(line, /-\d/);
});

const row = (i: number): FuStatsRow => ({ account_id: `c${i}`, last_on: "2027-03-01", recent: ["2027-03-01"], counts_from: "2027-01-04", first_reminder: "2027-01-04" });

test("reminders read the follow-up numbers page by page, past 1,000 rows", async () => {
  const all = Array.from({ length: 2350 }, (_, i) => row(i));
  const asked: [number, number][] = [];
  const m = await readFollowUpStats(async (from, to) => {
    asked.push([from, to]);
    return { data: all.slice(from, to + 1), error: null };
  });
  assert.equal(m?.size, 2350);
  assert.deepEqual(asked, [[0, FU_PAGE - 1], [FU_PAGE, 2 * FU_PAGE - 1], [2 * FU_PAGE, 3 * FU_PAGE - 1]]);
  // exactly 1,000 rows: one more (empty) page is asked for, nothing is lost
  const k = await readFollowUpStats(async (from, to) => ({ data: all.slice(0, 1000).slice(from, to + 1), error: null }));
  assert.equal(k?.size, 1000);
});

test("a failed read leaves follow-ups out: no false 'no contact' lines that day", async () => {
  const codes: string[] = [];
  const failSecond = await readFollowUpStats(async (from) => (from === 0 ? { data: Array.from({ length: FU_PAGE }, (_, i) => row(i)), error: null } : { data: null, error: { code: "57014", message: "canceling statement" } }), (c) => codes.push(c));
  assert.equal(failSecond, undefined);
  const thrown = await readFollowUpStats(async () => { throw new Error("network"); }, (c) => codes.push(c));
  assert.equal(thrown, undefined);
  const empty = await readFollowUpStats(async () => ({ data: null, error: null }), (c) => codes.push(c));
  assert.equal(empty, undefined);
  assert.deepEqual(codes, ["57014", "thrown", "no_data"]); // only a code is logged, never client data
  // and the daily message then has no follow-up line
  const rp: RPerson[] = people.map((p) => ({ ...p }));
  const input: RInput = { people: rp, accounts: [{ id: "a", business: "Acme", status: "Active", approval: "approved", client_since: "2026-01-01", report_due_day: 5, cs_id: "cs", lead_id: "lead", backend: [] }], uploaded: new Set(["a:2027-02", "a:2027-01"]), access: [], countingFrom: "2027-01", sentOnce: new Set(), followUps: failSecond };
  assert.equal(digestFor(rp[0]!, "2027-03-15", input), null);
});
