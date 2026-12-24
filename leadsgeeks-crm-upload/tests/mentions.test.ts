// @tags: one matching rule for the browser and the server, and who gets notified.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planNoteNotices, readTags, suggest, tagAtCaret, tagParts, tagProblem, tagRecipients, canSeeAccount, type TagPerson } from "../src/lib/mentions-core.ts";

const P = (id: string, name: string, o: Partial<TagPerson> = {}): TagPerson => ({ id, name, username: name.toLowerCase().replace(/ /g, "."), role: "backend", active: true, canSee: true, ...o });
const people = [
  P("asad", "Asad Shoukat"),
  P("m1", "Muhammad Ali"),
  P("m2", "Muhammad Khan", { canSee: false }),
  P("s1", "Syed Raza"),
  P("s2", "Syed Hamid"),
  P("noacc", "Zara Noor", { canSee: false }),
  P("gone", "Bilal Old", { active: false }),
  P("me", "Owner Person", { role: "admin" }),
];
const tags = (b: string) => readTags(b, people, "me");
const ids = (b: string) => tagRecipients(tags(b));

test("every way of typing a tag", () => {
  for (const b of ["@asad", "@ASAD please", "@asad.shoukat", "@Asad Shoukat", "@asad   shoukat", "hi @Asad Shoukat."]) assert.deepEqual(ids(b), ["asad"], b);
});

test("punctuation straight after, several tags, emails", () => {
  assert.deepEqual(ids("@asad, @muhammad ali; (@Syed Raza)!"), ["asad", "m1", "s1"]);
  assert.deepEqual(ids("@asad's call"), ["asad"]);
  assert.deepEqual(tags("mail asad@client.com or a.b@asad"), []); // an email address is not a tag
  assert.deepEqual(ids("@asadx"), []);
});

test("shared first names are not guessed, and offer the people they could mean", () => {
  const t = tags("@Muhammad can you check");
  assert.equal(t.length, 1);
  assert.equal(t[0].status, "ambiguous");
  assert.deepEqual(t[0].options.map((p) => p.id), ["m1"]); // Muhammad Khan cannot open this client
  assert.deepEqual(tags("@syed").map((x) => [x.status, x.options.map((p) => p.id)]), [["ambiguous", ["s1", "s2"]]]);
  assert.match(tagProblem(t[0])!, /more than one person/);
});

test("no match, no access, deactivated and yourself never notify, and each says so", () => {
  const none = tags("@nobody here")[0];
  assert.equal(none.status, "none");
  assert.match(tagProblem(none)!, /Nobody called “@nobody”/);
  assert.deepEqual(tags("@Zara").map((t) => t.status), ["no_access"]);
  assert.match(tagProblem(tags("@Zara")[0])!, /can't open this client/);
  assert.deepEqual(tags("@Bilal Old").map((t) => t.status), ["inactive"]);
  assert.deepEqual(tags("@Bilal").map((t) => t.status), ["none"]); // deactivated people only by full name or username
  assert.deepEqual(tags("@owner").map((t) => t.status), ["self"]);
  assert.deepEqual(ids("@Zara @Bilal Old @owner @nobody"), []);
  assert.deepEqual(tags("@ash").map((t) => t.options.map((p) => p.id)), [[]]);
  assert.deepEqual(tags("@shou")[0].options.map((p) => p.id), ["asad"]); // close match on part of a name
});

test("assigned and tagged is one notification that says both; nobody is told twice; private notes tell nobody", () => {
  const base = { me: { id: "me", name: "Owner Person" }, accountId: "a1", business: "Acme", due: null };
  const n = planNoteNotices({ ...base, kind: "request", isPrivate: false, assignee: "asad", tags: tags("@asad @Asad Shoukat @muhammad ali @owner") });
  assert.deepEqual(n.map((x) => [x.user_id, x.type]), [["asad", "request"], ["m1", "mention"]]);
  assert.match(n[0].text, /assigned you a request on Acme and mentioned you in it/);
  assert.equal(n[1].text, "Owner Person mentioned you in a request on Acme");
  assert.deepEqual(planNoteNotices({ ...base, kind: "note", isPrivate: true, assignee: null, tags: tags("@asad") }), []);
  assert.deepEqual(planNoteNotices({ ...base, kind: "request", isPrivate: false, assignee: "me", tags: [] }), []); // yourself
  assert.deepEqual(planNoteNotices({ ...base, kind: "note", isPrivate: false, assignee: "asad", tags: [] }), []); // a note has no assignee
});

test("the list while typing", () => {
  assert.deepEqual(tagAtCaret("hi @as", 6), { start: 3, query: "as" });
  assert.deepEqual(tagAtCaret("hi @Asad Sh", 11), { start: 3, query: "Asad Sh" });
  assert.equal(tagAtCaret("mail a@b", 8), null);
  assert.equal(tagAtCaret("@asad\nnext", 10), null);
  assert.deepEqual(suggest(people, "KHAT").map((p) => p.id), []);
  assert.deepEqual(suggest(people, "shou").map((p) => p.id), ["asad"]);
  assert.deepEqual(suggest(people, "muh").map((p) => p.id), ["m1"]); // only people who can open the client, and active
  assert.ok(!suggest(people, "").some((p) => p.id === "gone" || p.id === "noacc"));
});

test("saved notes: recognised tags are marked, the rest stays plain text", () => {
  const parts = tagParts("<b>hi</b> @asad and @nobody", people);
  assert.deepEqual(parts.map((p) => [p.text, p.person?.id ?? null]), [["<b>hi</b> ", null], ["@asad", "asad"], [" and @nobody", null]]);
});

test("who can open a client", () => {
  const a = { cs_id: "c", lead_id: "l", sales_id: "s", backend: [{ user_id: "b" }] };
  assert.ok(canSeeAccount({ id: "x", role: "admin" }, a));
  assert.ok(canSeeAccount({ id: "x", role: "lead" }, a));
  assert.ok(canSeeAccount({ id: "b", role: "backend" }, a));
  assert.ok(!canSeeAccount({ id: "x", role: "backend" }, a));
  assert.ok(!canSeeAccount({ id: "x", role: "cs" }, a));
});

test("each person gets one bell row and one Slack attempt; deactivated people get none; outcomes carry the type", async () => {
  const { deliverSlack } = await import("../src/lib/notify-core.ts");
  const base = { me: { id: "me", name: "Owner Person" }, accountId: "a1", business: "Acme", due: null };
  const notices = planNoteNotices({ ...base, kind: "request", isPrivate: false, assignee: "asad", tags: tags("@asad @asad.shoukat @Muhammad Ali @muhammad ali @Syed Raza") });
  assert.deepEqual(notices.map((n) => n.user_id), ["asad", "m1", "s1"]);
  const posts: string[] = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (u.includes("conversations.open")) return new Response(JSON.stringify({ ok: true, channel: { id: `D-${body.users}` } }));
    if (u.includes("chat.postMessage")) { posts.push(body.channel); return new Response(JSON.stringify({ ok: true })); }
    return new Response(JSON.stringify({ ok: false, error: "unexpected" }));
  }) as typeof fetch;
  const rec = (id: string, active = true) => ({ id, email: `${id}@x.test`, active, slack_user_id: `U${id}`, slack_checked_at: null, notify_prefs: null });
  const out = await deliverSlack(
    [...notices.map((n) => ({ recipient: rec(n.user_id, n.user_id !== "s1"), notification: n }))],
    { token: "t", appUrl: "https://crm.test", fetch: fakeFetch, saveSlackId: async () => {} },
  );
  assert.deepEqual(posts.sort(), ["D-Uasad", "D-Um1"]);
  assert.deepEqual(out.map((o) => [o.user_id, o.type, o.status]), [["asad", "request", "sent"], ["m1", "mention", "sent"], ["s1", "mention", "skipped"]]);
});
