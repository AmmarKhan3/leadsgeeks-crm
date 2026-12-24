// Run with: npm test   (Node's built-in test runner; no Slack token or network needed: fetch is mocked)
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSlackMessage, deliverSlack, findMentions, groupOf, wantsSlack, type SlackDeps, type SlackRecipient } from "../src/lib/notify-core.ts";
import { findOverdue, centralNow } from "../src/lib/overdue.ts";
import { welcomeEmail } from "../src/lib/email-templates.ts";

const APP = "https://crm.leadsgeeks.ai";

test("message: same sentence as the inbox, escaped, with an Open in CRM button to the exact account", () => {
  const m = buildSlackMessage({ type: "request", text: "Sara Ali assigned you a request on Joe's <Plumbing> & Co", account_id: "a1b2" }, APP + "/");
  const blocks = m.blocks as { type: string; text?: { text: string }; elements?: { url: string; text: { text: string } }[] }[];
  assert.equal(blocks[0]!.text!.text, ":memo: Sara Ali assigned you a request on Joe's &lt;Plumbing&gt; &amp; Co");
  assert.equal(blocks[1]!.elements![0]!.url, `${APP}/accounts/a1b2`);
  assert.equal(blocks[1]!.elements![0]!.text.text, "Open in CRM");
  assert.match(m.text, /Open in CRM: https:\/\/crm\.leadsgeeks\.ai\/accounts\/a1b2$/);
});

test("message: no account links to the inbox; a person's text can't become a Slack link or @channel", () => {
  const m = buildSlackMessage({ type: "x", text: "<!channel> <https://evil|click>" }, APP);
  const s = JSON.stringify(m.blocks);
  assert.ok(!s.includes("<!channel>") && !s.includes("<https://evil"));
  assert.ok(s.includes(`${APP}/notifications`));
});

test("groups and settings: missing means on; master switch wins; security stays in-app", () => {
  assert.equal(groupOf("mention"), "tags");
  assert.equal(groupOf("assigned"), "assignments");
  assert.equal(groupOf("approval"), "approvals");
  assert.equal(groupOf("payment"), "reports");
  assert.equal(groupOf("security"), null);
  assert.equal(wantsSlack({}, "tags"), true);
  assert.equal(wantsSlack(null, "reports"), true);
  assert.equal(wantsSlack({ reports: false }, "reports"), false);
  assert.equal(wantsSlack({ slack: false }, "tags"), false);
  assert.equal(wantsSlack({}, null), false);
});

test("mentions: username, full name, unique first name; not emails, not longer names", () => {
  const people = [
    { id: "1", name: "Sara Ali", username: "sara.ali" },
    { id: "2", name: "Omar Khan", username: null },
    { id: "3", name: "Omar Farooq", username: "omar.f" },
    { id: "4", name: "Zain Raza", username: null },
  ];
  assert.deepEqual(findMentions("thanks @sara.ali!", people), ["1"]);
  assert.deepEqual(findMentions("cc @omar khan and @Zain", people), ["2", "4"]);
  assert.deepEqual(findMentions("@Omar please", people), []); // two Omars: ambiguous
  assert.deepEqual(findMentions("mail zain@zain.com or @Sarah", people), []);
  assert.deepEqual(findMentions("(@Sara) done", people), ["1"]);
  assert.deepEqual(findMentions("no tags here", people), []);
});

// ---------------------------------------------------------------- delivery with a mocked Slack API

function mockSlack(users: Record<string, string>) {
  const calls: { method: string; body: Record<string, unknown> | null; auth: string | null }[] = [];
  const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = url.pathname.replace("/api/", "");
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, body, auth: new Headers(init?.headers).get("authorization") });
    let res: Record<string, unknown>;
    if (method === "users.lookupByEmail") {
      const id = users[url.searchParams.get("email") ?? ""];
      res = id ? { ok: true, user: { id } } : { ok: false, error: "users_not_found" };
    } else if (method === "conversations.open") res = { ok: true, channel: { id: `D-${body.users}` } };
    else if (method === "chat.postMessage") res = { ok: true };
    else res = { ok: false, error: "unknown_method" };
    return new Response(JSON.stringify(res), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, fetchMock };
}

const person = (p: Partial<SlackRecipient> & { id: string; email: string }): SlackRecipient => ({ active: true, slack_user_id: null, slack_checked_at: null, notify_prefs: {}, ...p });

test("delivery: looks up by email once, caches the id, opens a DM and posts to that person only", async () => {
  const { calls, fetchMock } = mockSlack({ "sara@leadsgeeks.ai": "U0SARA" });
  const saved: [string, string | null][] = [];
  const deps: SlackDeps = { token: "xoxb-test", appUrl: APP, fetch: fetchMock, saveSlackId: async (id, sid) => void saved.push([id, sid]) };
  const sara = person({ id: "p1", email: "sara@leadsgeeks.ai" });
  const out = await deliverSlack(
    [
      { recipient: sara, notification: { type: "assigned", text: "You were made CS owner on Acme", account_id: "acc1" } },
      { recipient: sara, notification: { type: "report", text: "The 2026-11 report for Acme is up", account_id: "acc1" } },
    ],
    deps,
  );
  assert.deepEqual(out.map((o) => o.status), ["sent", "sent"]);
  assert.deepEqual(saved, [["p1", "U0SARA"]]);
  assert.equal(calls.filter((c) => c.method === "users.lookupByEmail").length, 1);
  const posts = calls.filter((c) => c.method === "chat.postMessage");
  assert.equal(posts.length, 2);
  assert.ok(posts.every((p) => p.body!.channel === "D-U0SARA" && p.auth === "Bearer xoxb-test"));
});

test("delivery: deactivated, switched off, not found and old internal logins get no DM", async () => {
  const { calls, fetchMock } = mockSlack({});
  const saved: [string, string | null][] = [];
  const deps: SlackDeps = { token: "t", appUrl: APP, fetch: fetchMock, saveSlackId: async (id, sid) => void saved.push([id, sid]), isUndeliverableEmail: (e) => e.endsWith("@users.leadsgeeks.internal") };
  const n = { type: "mention", text: "x", account_id: "a" };
  const out = await deliverSlack(
    [
      { recipient: person({ id: "off", email: "a@x.com", active: false, slack_user_id: "U1" }), notification: n },
      { recipient: person({ id: "muted", email: "b@x.com", slack_user_id: "U2", notify_prefs: { tags: false } }), notification: n },
      { recipient: person({ id: "nobody", email: "c@x.com" }), notification: n },
      { recipient: person({ id: "legacy", email: "ammar.khan@users.leadsgeeks.internal" }), notification: n },
      { recipient: person({ id: "recent", email: "d@x.com", slack_checked_at: new Date().toISOString() }), notification: n },
    ],
    deps,
  );
  assert.deepEqual(out.map((o) => [o.user_id, o.status]), [["off", "skipped"], ["muted", "skipped"], ["nobody", "not_found"], ["legacy", "not_found"], ["recent", "not_found"]]);
  assert.deepEqual(saved, [["nobody", null]]); // remembered, so it is not looked up again today
  assert.equal(calls.filter((c) => c.method === "chat.postMessage").length, 0);
  assert.equal(calls.filter((c) => c.method === "users.lookupByEmail").length, 1);
});

test("delivery: a Slack outage never throws", async () => {
  const deps: SlackDeps = { token: "t", appUrl: APP, fetch: (async () => { throw new Error("network down"); }) as typeof fetch, saveSlackId: async () => {} };
  const out = await deliverSlack([{ recipient: person({ id: "p", email: "e@x.com", slack_user_id: "U9" }), notification: { type: "request", text: "x" } }], deps);
  assert.equal(out[0]!.status, "failed");
});

// ---------------------------------------------------------------- overdue payments and the welcome email

test("overdue: past the due day, unpaid, not yet reminded this cycle; short months clamp", () => {
  const acc = (id: string, extra: object = {}) => ({ id, business: id, status: "Active", approval: "approved", client_since: "2025-01-01", cs_id: "cs1", ...extra });
  const res = findOverdue({
    today: "2026-02-28",
    countingFrom: "2020-01",
    accounts: [acc("late"), acc("paid"), acc("reminded"), acc("notyet"), acc("pending", { approval: "pending" }), acc("churned", { status: "Churned" }), acc("day31"), acc("new", { client_since: "2026-02-20" })],
    billing: [
      { account_id: "late", billing_day: 5 }, { account_id: "paid", billing_day: 5 }, { account_id: "reminded", billing_day: 5 },
      { account_id: "notyet", billing_day: 28 }, { account_id: "pending", billing_day: 1 }, { account_id: "churned", billing_day: 1 },
      { account_id: "day31", billing_day: 31 }, { account_id: "new", billing_day: 10 },
    ],
    paidThisMonth: new Set(["paid"]),
    remindedThisMonth: new Set(["reminded"]),
    billable: ["Active", "Past due"],
  });
  assert.deepEqual(res.map((r) => [r.id, r.due, r.cycle]), [["late", "2026-02-05", "2026-02-01"]]);
});

test("central time: 14:00 UTC in December is 08:00, 15:00 UTC is 09:00", () => {
  assert.deepEqual(centralNow(new Date("2026-12-17T15:00:00Z")), { date: "2026-12-17", hour: 9 });
  assert.equal(centralNow(new Date("2026-07-01T14:00:00Z")).hour, 9);
});

test("welcome email: role in plain words, the address, backup codes, admins to ask, brand colours", () => {
  const m = welcomeEmail({ name: "Sara Ali", role: "backend", appUrl: APP, admins: ["Syed Usman Rizvi"] });
  assert.equal(m.subject, "Welcome to LeadsGeeks CRM");
  for (const s of ["Hi Sara", "<b>Backend</b>", "Upload each month", "crm.leadsgeeks.ai", "backup codes", "Ask Syed Usman Rizvi", "#131313", "#FF5F1F"]) assert.ok(m.html.includes(s), s);
  assert.ok(m.text.includes("Your role: Backend"));
  assert.ok(!welcomeEmail({ name: "<b>x</b>", role: "cs", appUrl: APP, admins: [] }).html.includes("<b>x</b>"));
});

// ---------------------------------------------------------------- invitation vs. reset wording

import { readFileSync } from "node:fs";
import { needsInvitation, clearInviteFlag } from "../src/lib/invite-flag.ts";

test("invitation: never signed in, or invited and no password yet -> invitation; signed in before -> reset", () => {
  assert.equal(needsInvitation({ last_sign_in_at: null }), true);
  assert.equal(needsInvitation({ last_sign_in_at: "2026-12-17T10:00:00Z", user_metadata: { crm_invite: true } }), true);
  assert.equal(needsInvitation({ last_sign_in_at: "2026-12-17T10:00:00Z", user_metadata: {} }), false);
  assert.equal(needsInvitation({ last_sign_in_at: "2026-12-17T10:00:00Z", user_metadata: { crm_invite: "yes" } }), false);
  assert.deepEqual(clearInviteFlag({ crm_invite: true, name: "x" }), { crm_invite: null });
  assert.equal(clearInviteFlag({ name: "x" }), null);
});

test("reset template: invitation branch keeps the recovery token type; both branches present", () => {
  const html = readFileSync(new URL("../supabase/templates/reset-password.html", import.meta.url), "utf8");
  const subject = readFileSync(new URL("../supabase/templates/reset-password.subject.txt", import.meta.url), "utf8");
  assert.match(subject, /\{\{ if \.Data\.crm_invite \}\}You're invited to LeadsGeeks CRM\{\{ else \}\}Reset your LeadsGeeks CRM password\{\{ end \}\}/);
  assert.equal((html.match(/\{\{ if /g) ?? []).length, (html.match(/\{\{ end \}\}/g) ?? []).length);
  assert.ok(!/type=invite/.test(html), "a confirmed login needs a recovery link");
  assert.equal((html.match(/&type=recovery\{\{ if \.Data\.crm_invite \}\}&welcome=1\{\{ end \}\}/g) ?? []).length, 2);
});
