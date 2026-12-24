// The shared "crm" Slack channel (part 3D). Slack is faked: nothing is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHANNEL_KINDS, channelLine, channelHref, postChannel, readChannelSetting, isChannelId, type ChannelEvent } from "../src/lib/channel-core.ts";

const APP = "https://crm.leadsgeeks.ai";
function fake(ok = true) {
  const posts: Record<string, unknown>[] = [];
  const f = (async (_u: string, init?: RequestInit) => {
    posts.push(JSON.parse(String(init!.body)));
    return new Response(JSON.stringify({ ok }));
  }) as typeof fetch;
  return { posts, f };
}
const on = readChannelSetting({ channel_id: "C0123456789", kinds: {} });

const events: ChannelEvent[] = [
  { kind: "account_created", who: "Sara", business: "Acme <Plumbing>", pending: true },
  { kind: "account_approved", who: "Ammar", business: "Acme" },
  { kind: "account_rejected", who: "Ammar", business: "Acme" },
  { kind: "team_changed", who: "Lead", business: "Acme", backend: ["Bilal (SEO)"] },
  { kind: "report_uploaded", who: "Bilal", business: "Acme", month: "2026-12" },
  { kind: "status_changed", who: "Sara", business: "Acme", from: "Onboarding", to: "Active" },
  { kind: "request_sent", who: "Sara", business: "Acme", to: "Bilal" },
  { kind: "request_done", who: "Bilal", business: "Acme", author: "Sara" },
  { kind: "password_request", who: "Sara", business: "Acme" },
  { kind: "password_decision", who: "Ammar", business: "Acme", requester: "Sara", approved: true },
];

test("one short line per kind, escaped, with an Open in CRM button to the right place", async () => {
  assert.equal(events.length, CHANNEL_KINDS.length);
  const { posts, f } = fake();
  for (const e of events) assert.equal(await postChannel(e, "acc1", { token: "t", appUrl: APP, fetch: f, setting: on }), "posted");
  assert.equal(posts.length, events.length);
  assert.ok(posts.every((p) => p.channel === "C0123456789"));
  const first = JSON.stringify(posts[0]);
  assert.ok(first.includes("Acme &lt;Plumbing&gt;") && !first.includes("<Plumbing>"));
  assert.ok(first.includes(`${APP}/accounts/acc1`));
  assert.equal(channelHref(events[4]!, "acc1"), "/accounts/acc1?tab=reports");
  assert.equal(channelHref(events[8]!, "acc1"), "/logins?tab=requests");
  assert.equal(channelLine(events[4]!), ":bar_chart: Bilal uploaded the December 2026 report for *Acme*");
});

test("nothing without a channel id or bot token; a switched-off kind stays quiet", async () => {
  const { posts, f } = fake();
  assert.equal(await postChannel(events[0]!, "a", { token: "t", appUrl: APP, fetch: f, setting: readChannelSetting(null) }), "off");
  assert.equal(await postChannel(events[0]!, "a", { token: undefined, appUrl: APP, fetch: f, setting: on }), "off");
  assert.equal(await postChannel(events[5]!, "a", { token: "t", appUrl: APP, fetch: f, setting: readChannelSetting({ channel_id: "C0123456789", kinds: { status_changed: false } }) }), "off");
  assert.equal(posts.length, 0);
  assert.equal(readChannelSetting({ channel_id: "#crm" }).channel_id, "");
  assert.ok(isChannelId("C0123456789") && isChannelId("G01ABCDEF2") && !isChannelId("c0123") && !isChannelId("#crm"));
});

test("billing never: a change to or from Past due is not posted", async () => {
  const { posts, f } = fake();
  for (const [from, to] of [["Active", "Past due"], ["Past due", "Active"]])
    assert.equal(await postChannel({ kind: "status_changed", who: "S", business: "A", from, to }, "a", { token: "t", appUrl: APP, fetch: f, setting: on }), "skipped");
  assert.equal(posts.length, 0);
});

test("no request text, reasons, passwords, usernames or amounts can reach a line", () => {
  const all = events.map((e) => channelLine(e) ?? "").join("\n");
  // the event shapes have no field for them; check the words too
  assert.ok(!/reason|password:|username|\$|mrr|payment|private/i.test(all.replace(/passwords of|password request/g, "")));
});

test("a failed or broken Slack never throws", async () => {
  const bad = fake(false);
  assert.equal(await postChannel(events[0]!, "a", { token: "t", appUrl: APP, fetch: bad.f, setting: on }), "failed");
  const boom = (async () => { throw new Error("down"); }) as typeof fetch;
  assert.equal(await postChannel(events[0]!, "a", { token: "t", appUrl: APP, fetch: boom, setting: on }), "failed");
});
