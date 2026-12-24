// "Send notification" (part 3C): who it goes to, the message rules, and delivery recording. Slack is faked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { audienceLabel, cleanMessage, isSendKey, readAudience, resolveAudience, statusOf, type Person } from "../src/lib/broadcast-core.ts";
import { deliverSlack, type SlackDeps, type SlackRecipient } from "../src/lib/notify-core.ts";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const people: Person[] = [
  { id: U(1), name: "Zed Admin", role: "admin", active: true },
  { id: U(2), name: "Amy CS", role: "cs", active: true },
  { id: U(3), name: "Bo Backend", role: "backend", active: true },
  { id: U(4), name: "Old CS", role: "cs", active: false },
  { id: U(5), name: "Lee Lead", role: "lead", active: true },
];

test("audiences: people, a group, a client's team, everyone; deactivated people never", () => {
  assert.deepEqual(resolveAudience({ kind: "everyone" }, people, null).map((p) => p.name), ["Amy CS", "Bo Backend", "Lee Lead", "Zed Admin"]);
  assert.deepEqual(resolveAudience({ kind: "group", role: "cs" }, people, null).map((p) => p.id), [U(2)]);
  assert.deepEqual(resolveAudience(readAudience("people", `${U(4)},${U(3)},junk,${U(3)}`)!, people, null).map((p) => p.id), [U(3)]);
  const team = { business: "Acme", cs_id: U(4), lead_id: U(5), sales_id: null, backend: [U(3)] };
  assert.deepEqual(resolveAudience({ kind: "team", accountId: U(9) }, people, team).map((p) => p.id), [U(3), U(5)]);
  assert.equal(audienceLabel({ kind: "team", accountId: U(9) }, team, 2), "Acme's team (2 people)");
  assert.equal(readAudience("group", "owner"), null);
  assert.equal(readAudience("people", ""), null);
  assert.equal(readAudience("nobody", ""), null);
});

test("message: required, at most 500 characters, trimmed", () => {
  assert.deepEqual(cleanMessage("  hi  "), { ok: true, text: "hi" });
  assert.equal(cleanMessage("   ").ok, false);
  assert.equal(cleanMessage("x".repeat(500)).ok, true);
  assert.equal(cleanMessage("x".repeat(501)).ok, false);
  assert.ok(isSendKey("3b8f0c1e-1111-4000-8000-000000000000") && !isSendKey("short") && !isSendKey("bad key with spaces"));
});

test("delivery ignores mute settings, and each person gets sent / not on Slack / failed", async () => {
  const r = (id: string, slack: string | null, prefs: SlackRecipient["notify_prefs"] = null): SlackRecipient => ({ id, email: `${id}@x.com`, active: true, slack_user_id: slack, slack_checked_at: slack ? null : new Date().toISOString(), notify_prefs: prefs });
  const posts: string[] = [];
  const deps: SlackDeps = {
    token: "t",
    appUrl: "https://crm.example",
    saveSlackId: async () => {},
    fetch: (async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (String(url).includes("conversations.open")) return new Response(JSON.stringify(body.users === "UFAIL" ? { ok: false, error: "rate_limited" } : { ok: true, channel: { id: "D" + body.users } }));
      posts.push(body.channel);
      return new Response(JSON.stringify({ ok: true }));
    }) as typeof fetch,
  };
  const n = { type: "broadcast", text: "Zed: Office closed Friday", account_id: null };
  const out = await deliverSlack(
    [
      { recipient: r(U(1), "UMUTED", { slack: false, tags: false, assignments: false, approvals: false, reports: false }), notification: n },
      { recipient: r(U(2), null), notification: n },
      { recipient: r(U(3), "UFAIL"), notification: n },
    ],
    deps,
  );
  assert.deepEqual(posts, ["DUMUTED"]); // muted everything, still gets it
  assert.deepEqual(out.map((o) => statusOf(o, true)), ["sent", "not_on_slack", "failed"]);
  assert.equal(statusOf(undefined, false), "not_on_slack"); // no bot: bell only
});
