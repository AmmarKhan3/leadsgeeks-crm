// Upload matching for "Other clients": exact, close (name or website), none, grouping, totals and repeated uploads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanWebsite, defaultTarget, domainOf, guessColumns, looseName, matchClientNames, nameLikeness, planUpload, readUploadRows, type UploadTarget } from "../src/lib/vault-core.ts";

const accounts = [
  { id: "A", business: "Acme Plumbing LLC", website: "https://www.acmeplumbing.com" },
  { id: "B", business: "Best Roofing", website: "bestroof.co" },
  { id: "T1", business: "Twin Co", website: null },
  { id: "T2", business: "Twin Co", website: null },
  { id: "S", business: "Summit Heating & Air", website: "https://summit-air.example" },
];
const cols = { client: 0, website: 1, name: 2, type: 3, url: 4, username: 5, password: 6, note: 7 };
const sheet = (rows: string[][]) => readUploadRows(rows, cols);

test("domains and websites", () => {
  assert.equal(domainOf("https://www.Acme.com/wp-admin"), "acme.com");
  assert.equal(domainOf("acme.com"), "acme.com");
  assert.equal(domainOf("not a site"), null);
  assert.equal(cleanWebsite("bakery.example"), "https://bakery.example");
  assert.equal(cleanWebsite("javascript:alert(1)"), "");
  assert.equal(cleanWebsite(""), "");
});

test("names are compared loosely only to suggest, never to decide", () => {
  assert.equal(looseName("The Acme Plumbing, LLC"), "acme plumbing");
  assert.equal(nameLikeness("Summit Heating and Air", "Summit Heating & Air"), 1);
  assert.ok(nameLikeness("Acme Plumbng", "Acme Plumbing LLC") >= 0.8);
  assert.ok(nameLikeness("Bob's Bakery", "Best Roofing") < 0.5);
});

test("exact, close by name, close by website, two of the same name, and no match", () => {
  const rows = sheet([
    ["best roofing", "", "GHL", "GoHighLevel", "", "ops@best", "pw", ""], // exact (case)
    ["Acme Plumbng", "", "WP", "Website", "", "admin", "pw", ""], // misspelt -> check, Acme suggested
    ["Acme Plumbng", "", "Host", "Hosting", "", "host", "pw", ""], // same name: one entry, 2 rows
    ["A.P. Services", "acmeplumbing.com", "cPanel", "Hosting", "", "cp", "pw", ""], // website matches Acme
    ["Roofs R Us", "", "Login", "Other", "https://bestroof.co/admin", "u", "pw", ""], // login page domain matches Best
    ["Twin Co", "", "Ads", "Ads", "", "x", "pw", ""], // two clients -> check
    ["Sunny Bakery", "sunnybakery.example", "Hosting", "Hosting", "", "sun", "pw", ""], // nothing close -> other
    ["sunny  BAKERY", "", "Domain", "Domain", "", "dns", "pw", ""], // same other client, one entry
    ["Old Mill Dental", "", "WP", "Website", "", "dr", "pw", ""], // existing other client
  ]);
  const m = matchClientNames(rows, accounts, [{ name: "Old Mill Dental" }]);
  const v = Object.fromEntries(m.map((x) => [x.name, [x.kind, x.accountId, x.rows, x.suggestions.map((s) => `${s.id}:${s.why}`).join(","), x.existingOther, x.website]]));
  assert.deepEqual(v["best roofing"], ["exact", "B", 1, "", null, ""]);
  assert.deepEqual(v["Acme Plumbng"], ["check", null, 2, "A:similar name", null, ""]);
  assert.deepEqual(v["A.P. Services"], ["check", null, 1, "A:same website", null, "https://acmeplumbing.com"]);
  assert.deepEqual(v["Roofs R Us"], ["check", null, 1, "B:same website", null, ""]);
  assert.deepEqual(v["Twin Co"], ["check", null, 1, "T1:same name,T2:same name", null, ""]);
  assert.deepEqual(v["Sunny Bakery"], ["other", null, 2, "", null, "https://sunnybakery.example"]);
  assert.deepEqual(v["Old Mill Dental"], ["other", null, 1, "", "Old Mill Dental", ""]);
  assert.equal(m.length, 7);
  // starting choices: exact to its client, none to Other clients, close ones wait for the admin
  const t = Object.fromEntries(m.map((x) => [x.name, defaultTarget(x)]));
  assert.deepEqual(t["best roofing"], { to: "account", id: "B" });
  assert.deepEqual(t["Sunny Bakery"], { to: "other", name: "Sunny Bakery" });
  assert.equal(t["Acme Plumbng"], null);
});

test("totals, skips with reasons, and close names never saved until checked", () => {
  const rows = sheet([
    ["Best Roofing", "", "GHL", "GoHighLevel", "", "ops@best", "pw", ""],
    ["Acme Plumbng", "", "WP", "Website", "", "admin", "pw", ""],
    ["Sunny Bakery", "", "Hosting", "Hosting", "", "sun", "pw", ""],
    ["Sunny Bakery", "", "Hosting again", "Hosting", "", "SUN", "pw", ""], // repeats row 3
    ["Old Mill Dental", "", "WP", "Website", "", "dr", "pw", ""],
    ["Old Mill Dental", "", "Saved before", "Google", "", "g@mill", "pw", ""], // already saved there
    ["", "", "No client", "Other", "", "who", "pw", ""],
    ["Best Roofing", "", "Bad", "Other", "javascript:alert(1)", "b", "pw", ""],
    ["Best Roofing", "", "Empty", "Domain", "", "", "", ""],
  ]);
  const others = [{ name: "Old Mill Dental" }];
  const m = matchClientNames(rows, accounts, others);
  const saved = [{ place: "other:old mill dental", type: "Google", username: "g@mill" }];
  let p = planUpload(rows, m, {}, saved, others);
  assert.deepEqual(p.totals, {
    toClients: 1, toOthers: 2, newOtherNames: 1, skipped: 6, toCheck: 1,
    skippedWhy: { "Name not checked yet": 1, "Repeats an earlier row": 1, "Already saved": 1, "No client": 1, "Login page is not a web address": 1, "Nothing to save": 1 },
  });
  // the admin picks Acme for the misspelt name, and sends Best Roofing's rows to an other client instead
  const choices: Record<string, UploadTarget> = { "acme plumbng": { to: "account", id: "A" }, "best roofing": { to: "other", name: "Best Roofing (old site)" } };
  p = planUpload(rows, m, choices, saved, others);
  assert.equal(p.totals.toClients, 1);
  assert.equal(p.totals.toOthers, 3);
  assert.equal(p.totals.newOtherNames, 2);
  assert.equal(p.totals.toCheck, 0);
});

test("the same sheet uploaded again: every login is spotted as already saved", () => {
  const rows = sheet([
    ["Best Roofing", "", "GHL", "GoHighLevel", "", "ops@best", "pw", ""],
    ["Sunny Bakery", "", "Hosting", "Hosting", "", "sun", "pw", ""],
    ["Sunny Bakery", "", "Domain", "Domain", "", "dns", "pw", ""],
  ]);
  const first = planUpload(rows, matchClientNames(rows, accounts, []), {}, [], []);
  assert.equal(first.totals.skipped, 0);
  // what the vault holds afterwards
  const saved = first.planned.map((x) => ({ place: x.target!.to === "account" ? x.target!.id : `other:${(x.target as { name: string }).name.toLowerCase()}`, type: x.row.type, username: x.row.username }));
  const others = [{ name: "Sunny Bakery" }];
  const again = planUpload(rows, matchClientNames(rows, accounts, others), {}, saved, others);
  assert.deepEqual(again.totals, { toClients: 0, toOthers: 0, newOtherNames: 0, skipped: 3, toCheck: 0, skippedWhy: { "Already saved": 3 } });
});

test("a client website column is recognised", () => {
  const c = guessColumns(["Client", "Website", "Login", "Login URL", "Username", "Password"]);
  assert.equal(c.website, 1);
  assert.equal(c.url, 3);
});
