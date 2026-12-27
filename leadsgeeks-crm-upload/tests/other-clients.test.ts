// Upload matching for "Other clients": exact, close (name or website), none, grouping, totals and repeated uploads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import * as XLSX from "xlsx";
import { cleanWebsite, defaultTarget, domainOf, guessColumns, loginKey, looseName, matchClientNames, nameLikeness, noteWithPage, pageKey, planUpload, readUploadRows, webAddress, type UploadTarget } from "../src/lib/vault-core.ts";
import { readSheets } from "../src/lib/upload-file.ts";

// src/lib files import each other without ".ts" (as Next does); outside Next, add it
register("data:text/javascript,export async function resolve(s,c,n){if(s.startsWith('./')&&!/\\.[a-z]+$/.test(s)&&c.parentURL&&c.parentURL.includes('/src/lib/'))return n(s+'.ts',c);return n(s,c)}");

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
  const saved = [{ place: "other:old mill dental", type: "Google", username: "g@mill", url: "" }];
  let p = planUpload(rows, m, {}, saved, others);
  assert.deepEqual(p.totals, {
    toClients: 2, toOthers: 2, newOtherNames: 1, skipped: 5, toCheck: 1,
    toPick: 0, movedToNote: 1,
    skippedWhy: { "Name not checked yet": 1, "Repeats an earlier row": 1, "Already saved": 1, "No client": 1, "Nothing to save": 1 },
  });
  // the admin picks Acme for the misspelt name, and sends Best Roofing's rows to an other client instead
  const choices: Record<string, UploadTarget> = { "acme plumbng": { to: "account", id: "A" }, "best roofing": { to: "other", name: "Best Roofing (old site)" } };
  p = planUpload(rows, m, choices, saved, others);
  assert.equal(p.totals.toClients, 1);
  assert.equal(p.totals.toOthers, 4);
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
  const saved = first.planned.map((x) => ({ place: x.target!.to === "account" ? x.target!.id : `other:${(x.target as { name: string }).name.toLowerCase()}`, type: x.row.type, username: x.row.username, url: x.url }));
  const others = [{ name: "Sunny Bakery" }];
  const again = planUpload(rows, matchClientNames(rows, accounts, others), {}, saved, others);
  assert.deepEqual(again.totals, { toClients: 0, toOthers: 0, newOtherNames: 0, skipped: 3, toCheck: 0, toPick: 0, movedToNote: 0, skippedWhy: { "Already saved": 3 } });
});

test("a client website column is recognised", () => {
  const c = guessColumns(["Client", "Website", "Login", "Login URL", "Username", "Password"]);
  assert.equal(c.website, 1);
  assert.equal(c.url, 3);
});

// ---------------------------------------------------------------- login pages, same logins, tabs

test("login pages: typed without https:// are completed; anything else is never a link", async () => {
  assert.equal(webAddress("acme.com"), "https://acme.com");
  assert.equal(webAddress("acme.com/wp-admin"), "https://acme.com/wp-admin");
  assert.equal(webAddress("www.Acme.com/Login?x=1"), "https://www.Acme.com/Login?x=1");
  assert.equal(webAddress("http://acme.com/a"), "http://acme.com/a");
  assert.equal(webAddress("  https://acme.com  "), "https://acme.com");
  assert.equal(webAddress(""), "");
  for (const bad of ["ask Bob", "see note", "javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "acme", "//acme.com", "https://", "ftp://acme.com"]) assert.equal(webAddress(bad), null, bad);
  // the server's rule is the same one
  const { cleanUrl } = await import("../src/lib/urls.ts");
  assert.equal(cleanUrl("acme.com/wp-admin", "Login page"), "https://acme.com/wp-admin");
  assert.equal(cleanUrl("", "Login page"), "");
  assert.throws(() => cleanUrl("javascript:alert(1)", "Login page"));
  assert.throws(() => cleanUrl("ask Bob", "Login page"));
});

const one = [{ id: "A", business: "Acme Plumbing", website: null }];
const plan = (rows: string[][], saved: { place: string; type: string; username: string; url: string }[] = [], picks = {}) => {
  const r = sheet(rows);
  return planUpload(r, matchClientNames(r, one, []), {}, saved, [], false, picks);
};

test("login pages in the upload: bare domains saved with https://, plain text and javascript: moved to the note", () => {
  const p = plan([
    ["Acme Plumbing", "", "WP", "Website", "acme.com", "a1", "pw", ""],
    ["Acme Plumbing", "", "WP2", "Website", "acme.com/wp-admin", "a2", "pw", ""],
    ["Acme Plumbing", "", "Ask", "Other", "ask Bob", "a3", "pw", "front desk"],
    ["Acme Plumbing", "", "Bad", "Other", "javascript:alert(1)", "a4", "pw", ""],
  ]);
  assert.deepEqual(p.planned.map((x) => [x.skip, x.url, x.movedToNote]), [
    [null, "https://acme.com", false],
    [null, "https://acme.com/wp-admin", false],
    [null, "", true],
    [null, "", true],
  ]);
  assert.equal(p.totals.movedToNote, 2);
  assert.equal(noteWithPage(p.planned[2]!.row, true), "Login page (as written in the sheet): ask Bob\nfront desk");
  assert.equal(noteWithPage(p.planned[3]!.row, true), "Login page (as written in the sheet): javascript:alert(1)");
  assert.equal(noteWithPage(p.planned[0]!.row, false), "");
});

test("the login page is part of what makes a login the same", () => {
  assert.equal(pageKey("https://www.Acme.com/wp-admin/"), "acme.com/wp-admin");
  assert.equal(pageKey("https://acme.com/wp-admin"), "acme.com/wp-admin");
  assert.equal(loginKey("A", "Website", "Admin", "https://www.ACME.com/"), loginKey("A", "Website", "admin", "https://acme.com"));
  // one client, two websites, both with "admin": two logins
  const p = plan([
    ["Acme Plumbing", "", "Site 1", "Website", "https://acme.com/wp-admin", "admin", "pw1", ""],
    ["Acme Plumbing", "", "Site 2", "Website", "acme-two.com/wp-admin", "admin", "pw2", ""],
    ["Acme Plumbing", "", "Site 1 again", "Website", "www.acme.com/wp-admin/", "ADMIN", "pw1", ""], // same as row 1
  ]);
  assert.deepEqual(p.planned.map((x) => x.skip), [null, null, "Repeats an earlier row"]);
  // already in the vault: matched with the cleaned page
  const q = plan([["Acme Plumbing", "", "Site 1", "Website", "acme.com/wp-admin", "admin", "pw1", ""]], [{ place: "A", type: "Website", username: "admin", url: "https://www.acme.com/wp-admin/" }]);
  assert.equal(q.planned[0]!.skip, "Already saved");
});

test("same login with different passwords waits for the admin, who picks one row, all, or none", () => {
  const rows = [
    ["Acme Plumbing", "", "GHL", "GoHighLevel", "", "ops", "old-pass", ""],
    ["Acme Plumbing", "", "GHL", "GoHighLevel", "", "OPS", "new-pass", ""],
    ["Acme Plumbing", "", "GHL", "GoHighLevel", "", "ops", "new-pass", ""],
  ];
  let p = plan(rows);
  assert.deepEqual(p.planned.map((x) => x.skip), Array(3).fill("Same login, different password"));
  assert.equal(p.clashes.length, 1);
  assert.deepEqual(p.clashes[0]!.lines, [1, 2, 3]);
  assert.equal(p.totals.toPick, 1);
  // nothing in what the screen gets about the clash holds or hints at a password
  assert.ok(!JSON.stringify(p.clashes).includes("pass"));
  const key = p.clashes[0]!.key;
  p = plan(rows, [], { [key]: 2 });
  assert.deepEqual(p.planned.map((x) => x.skip), ["Another row was chosen", null, "Another row was chosen"]);
  p = plan(rows, [], { [key]: "all" });
  assert.deepEqual(p.planned.map((x) => x.skip), [null, null, "Repeats an earlier row"]);
  p = plan(rows, [], { [key]: "none" });
  assert.deepEqual(p.planned.map((x) => x.skip), Array(3).fill("Skipped by you"));
});

test("repeat upload adds nothing, including rows whose login page moved to the note", () => {
  const rows = [
    ["Acme Plumbing", "", "WP", "Website", "acme.com/wp-admin", "a1", "pw", ""],
    ["Acme Plumbing", "", "Ask", "Other", "ask Bob", "a3", "pw", ""],
    ["Acme Plumbing", "", "Only a note", "Other", "see note", "", "", ""],
  ];
  const first = plan(rows);
  assert.equal(first.totals.skipped, 0);
  const saved = first.planned.map((x) => ({ place: "A", type: x.row.type, username: x.row.username, url: x.url }));
  const again = plan(rows, saved);
  assert.deepEqual(again.planned.map((x) => x.skip), ["Already saved", "Already saved", "Already saved"]);
});

test("workbooks: every tab with data is offered; empty tabs are left out; a .csv is one tab", () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Client", "Username"], ["Acme Plumbing", "a1"]]), "Website logins");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), "Empty");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Client", "Username"], ["Best Roofing", "b1"], ["Best Roofing", "b2"]]), "Hosting");
  const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  const tabs = readSheets(XLSX as never, buf, false);
  assert.deepEqual(tabs.map((t) => [t.name, t.rows.length]), [["Website logins", 2], ["Hosting", 3]]);
  assert.deepEqual(tabs[1]!.rows[2], ["Best Roofing", "b2"]);
  const csv = readSheets(XLSX as never, "Client,Username\nAcme Plumbing,a1\n", true);
  assert.equal(csv.length, 1);
  assert.deepEqual(csv[0]!.rows, [["Client", "Username"], ["Acme Plumbing", "a1"]]);
});
