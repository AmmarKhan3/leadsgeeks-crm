// The logins vault: who sees what (the same rule the database enforces), the spreadsheet upload's matching,
// password-request notifications (always sent, never muted, no secrets), and the encryption. Run with: npm test.
// No database, network or Slack: Slack's fetch is mocked. The database side has its own rollback test:
// supabase/tests/0016_vault_roles.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import {
  vaultAccess,
  hasLoginsPage,
  typeForItem,
  toLoginType,
  guessColumns,
  readUploadRows,
  planUpload,
  matchClientNames,
  defaultLoginName,
  isWebAddress,
  requestText,
  decisionText,
} from "../src/lib/vault-core.ts";
import { buildSlackMessage, deliverSlack, notificationHref, wantsSlack, type SlackDeps, type SlackRecipient } from "../src/lib/notify-core.ts";

// crypto.ts starts with `import "server-only"` (a Next.js guard); outside Next that import is an empty module
register("data:text/javascript,export async function resolve(s,c,n){if(s==='server-only')return{url:'data:text/javascript,',shortCircuit:true};return n(s,c)}");

const team = { cs_id: "cs1", lead_id: "lead1", backend: [{ user_id: "be1" }, { user_id: "cs9" }] };

// ---------------------------------------------------------------- access

test("access: admin, the client's lead and assigned backend open; CS owner asks; others get nothing", () => {
  assert.equal(vaultAccess({ id: "a", role: "admin" }, team), "open");
  assert.equal(vaultAccess({ id: "lead1", role: "lead" }, team), "open");
  assert.equal(vaultAccess({ id: "lead2", role: "lead" }, team), null); // lead not on this client
  assert.equal(vaultAccess({ id: "be1", role: "backend" }, team), "open");
  assert.equal(vaultAccess({ id: "be2", role: "backend" }, team), null); // backend not assigned
  assert.equal(vaultAccess({ id: "cs1", role: "cs" }, team), "ask");
  assert.equal(vaultAccess({ id: "cs2", role: "cs" }, team), null); // another CS person
  assert.equal(vaultAccess({ id: "cs9", role: "cs" }, team), null); // role cs set as backend: still not the CS owner
  assert.equal(vaultAccess({ id: "s1", role: "sales" }, { ...team, cs_id: "s1" }), null);
  assert.equal(vaultAccess({ id: "a", role: "admin", active: false }, team), null);
  assert.equal(vaultAccess({ id: "cs1", role: "cs", active: false }, team), null);
  assert.equal(hasLoginsPage("sales"), false);
  assert.ok(["admin", "lead", "cs", "backend"].every(hasLoginsPage));
});

test("types: checklist items and spreadsheet words map to login types", () => {
  assert.equal(typeForItem("cms"), "Website");
  assert.equal(typeForItem("ghl"), "GoHighLevel");
  assert.equal(typeForItem("gbp"), "Google");
  assert.equal(typeForItem("recept"), "Other");
  assert.equal(toLoginType("hosting"), "Hosting");
  assert.equal(toLoginType("", "GoDaddy DNS"), "Domain");
  assert.equal(toLoginType("Facebook"), "Social");
  assert.equal(toLoginType("", "WordPress admin"), "Website");
  assert.equal(toLoginType("whatever"), "Other");
});

test("links: only http(s) addresses open", () => {
  assert.ok(isWebAddress("https://acme.com/wp-admin"));
  assert.ok(!isWebAddress("javascript:alert(1)"));
  assert.ok(!isWebAddress("data:text/html,x"));
  assert.ok(!isWebAddress("acme.com"));
  assert.ok(!isWebAddress(""));
});

// ---------------------------------------------------------------- spreadsheet upload (made-up data)

const accounts = [
  { id: "A", business: "Acme Plumbing" },
  { id: "B", business: "Best  Roofing" },
  { id: "C1", business: "Twin Co" },
  { id: "C2", business: "Twin Co" },
];

test("upload: columns are guessed from the headers", () => {
  const cols = guessColumns(["Business Name", "Service", "Login URL", "Email", "Password", "Notes", "Category"]);
  assert.deepEqual(cols, { client: 0, name: 1, url: 2, username: 3, password: 4, note: 5, type: 6 });
});

test("upload: names match ignoring case and spacing; blanks, duplicates and odd login pages are handled", () => {
  const sheet = [
    ["acme plumbing", "WP", "https://acme.com/wp-admin", "admin@acme", "Pa ss1", "", "Website"],
    ["  BEST roofing ", "GHL", "", "ops@best", "pw2", "", "GoHighLevel"],
    ["Acme Plumbng", "Hosting", "", "h@acme", "pw3", "", "Hosting"], // misspelt client: the admin checks it
    ["", "", "", "", "", "", ""], // blank row: dropped
    ["Acme Plumbing", "WP again", "acme.com/wp-admin/", "ADMIN@acme", "Pa ss1", "", "Website"], // same login as row 1
    ["Acme Plumbing", "Domain", "", "", "", "", "Domain"], // nothing to save
    ["Twin Co", "Ads", "", "x@twin", "pw5", "", "Ads"], // two clients have this name: the admin checks it
    ["Acme Plumbing", "Bad link", "javascript:alert(1)", "u@acme", "pw6", "", "Other"], // kept, page moved to the note
    ["Acme Plumbing", "Already there", "", "g@acme", "pw7", "", "Google"], // saved before
  ];
  const cols = { client: 0, name: 1, url: 2, username: 3, password: 4, note: 5, type: 6 };
  const rows = readUploadRows(sheet, cols);
  assert.equal(rows.length, 8);
  assert.equal(rows[0]!.password, "Pa ss1"); // inner spaces kept
  const accts = accounts.map((a) => ({ ...a, website: null }));
  const saved = [{ place: "A", type: "Google", username: "g@acme", url: "" }];
  const m = matchClientNames(rows, accts, []);
  const p = planUpload(rows, m, {}, saved, []);
  const view = () => p.planned.map((x) => [x.row.line, x.target?.to === "account" ? x.target.id : null, x.skip, x.url, x.movedToNote]);
  assert.deepEqual(view(), [
    [1, "A", null, "https://acme.com/wp-admin", false],
    [2, "B", null, "", false],
    [3, null, "Name not checked yet", "", false],
    [5, "A", "Repeats an earlier row", "https://acme.com/wp-admin/", false],
    [6, "A", "Nothing to save", "", false],
    [7, null, "Name not checked yet", "", false],
    [8, "A", null, "", true],
    [9, "A", "Already saved", "", false],
  ]);
  // the admin decides the two names
  const p2 = planUpload(rows, m, { "acme plumbng": { to: "account", id: "A" }, "twin co": { to: "account", id: "C2" } }, saved, []);
  assert.equal(p2.planned[2]!.skip, null);
  assert.equal(p2.planned[5]!.skip, null);
  assert.equal(defaultLoginName({ name: "", type: "Hosting", username: "h@x" }), "Hosting (h@x)");
});

// ---------------------------------------------------------------- notifications

const APP = "https://crm.leadsgeeks.ai";
const person = (o: Partial<SlackRecipient>): SlackRecipient => ({ id: "p", email: "p@x.com", active: true, slack_user_id: "U1", slack_checked_at: null, notify_prefs: null, ...o });

function mockSlack() {
  const posts: Record<string, unknown>[] = [];
  const fetchMock = (async (url: string, init?: RequestInit) => {
    const method = String(url).split("/api/")[1]!.split("?")[0];
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (method === "conversations.open") return new Response(JSON.stringify({ ok: true, channel: { id: `D-${body.users}` } }));
    if (method === "chat.postMessage") {
      posts.push(body);
      return new Response(JSON.stringify({ ok: true }));
    }
    return new Response(JSON.stringify({ ok: false, error: "unknown" }));
  }) as typeof fetch;
  return { posts, fetchMock };
}

test("requests: always sent to Slack even when the person switched Slack off; never to deactivated people", async () => {
  assert.equal(wantsSlack({ slack: false, tags: false }, null, "login_request"), true);
  assert.equal(wantsSlack({ slack: false }, null, "login_decision"), true);
  const { posts, fetchMock } = mockSlack();
  const deps: SlackDeps = { token: "t", appUrl: APP, fetch: fetchMock, saveSlackId: async () => {} };
  const n = { type: "login_request", text: requestText("Sara Ali", "Acme Plumbing", "Fix the\ncontact form"), account_id: "A" };
  const out = await deliverSlack(
    [
      { recipient: person({ id: "admin1", slack_user_id: "UA", notify_prefs: { slack: false } }), notification: n },
      { recipient: person({ id: "admin2", slack_user_id: "UB", active: false }), notification: n },
      { recipient: person({ id: "admin3", slack_user_id: null, email: "nobody@x.com", slack_checked_at: new Date().toISOString() }), notification: n },
    ],
    deps,
  );
  assert.deepEqual(out.map((o) => [o.user_id, o.status]), [["admin1", "sent"], ["admin2", "skipped"], ["admin3", "not_found"]]);
  assert.equal(posts.length, 1);
  // the button goes to the requests list; the text is one line with client, person and reason only
  assert.match(JSON.stringify(posts[0]), /\/logins\?tab=requests/);
  assert.equal(n.text, "Sara Ali asked for the passwords of Acme Plumbing: “Fix the contact form”");
});

test("requests: links, and decision text names who decided, the client and the reason", () => {
  assert.equal(notificationHref({ type: "login_request", account_id: "A" }), "/logins?tab=requests");
  assert.equal(notificationHref({ type: "login_decision", account_id: "A" }), "/accounts/A?tab=logins");
  assert.equal(notificationHref({ type: "mention", account_id: "A" }), "/accounts/A");
  assert.equal(notificationHref({ type: "security" }), "/notifications");
  assert.equal(decisionText("Ammar", "Acme", "fix form", true), "Ammar approved your request for the passwords of Acme (open for 1 hour): “fix form”");
  assert.equal(decisionText("Ammar", "Acme", "fix form", false), "Ammar declined your request for the passwords of Acme: “fix form”");
  const m = buildSlackMessage({ type: "login_decision", text: decisionText("A", "<Acme>", "x", true), account_id: "A" }, APP);
  assert.ok(!JSON.stringify(m.blocks).includes("<Acme>"));
});

// ---------------------------------------------------------------- encryption

test("encryption: off without a key, with the agreed message; round trip; no plain text in the stored value", async () => {
  const c = await import("../src/lib/crypto.ts");
  delete process.env.VAULT_ENCRYPTION_KEY;
  assert.equal(c.vaultEnabled(), false);
  assert.throws(() => c.vaultEncrypt("x"), { message: "Saving logins is not switched on yet." });
  process.env.VAULT_ENCRYPTION_KEY = Buffer.from("short").toString("base64");
  assert.equal(c.vaultEnabled(), false); // not 32 bytes: still off
  process.env.VAULT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  assert.equal(c.vaultEnabled(), true);
  const secret = "Hunter2-very-secret";
  const ct = c.vaultEncrypt(secret);
  assert.ok(ct.startsWith("v1.") && !ct.includes(secret) && !ct.includes(Buffer.from(secret).toString("base64")));
  assert.notEqual(c.vaultEncrypt(secret), ct); // a fresh IV every time
  assert.equal(c.vaultDecrypt(ct), secret);
  assert.equal(c.vaultEncrypt(""), "");
  // another key, or a changed value, fails with a plain message that never repeats the value
  process.env.VAULT_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString("base64");
  assert.throws(() => c.vaultDecrypt(ct), (e: Error) => e.message === "This password could not be opened." && !e.message.includes(secret));
  delete process.env.VAULT_ENCRYPTION_KEY;
  // the old key is not read at all any more
  process.env.LOGIN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  assert.equal(c.vaultEnabled(), false);
  delete process.env.LOGIN_ENCRYPTION_KEY;
});
