// The accounts list filters now run in the browser, and the top-bar finder ranks accounts: same rules as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchAccount, searchText } from "../src/lib/account-match.ts";
import { regionMatch, regionSearch } from "../src/lib/address.ts";
import { findItems } from "../src/lib/finder-match.ts";
import type { AccountRow } from "../src/lib/data.ts";
import type { FinderItem } from "../src/app/(app)/finder-actions.ts";

const row = (o: Partial<AccountRow>): AccountRow => ({
  id: "1", report_due_day: 5, business: "Charlotte Window Cleaning", industry: "Window cleaning", status: "Active", city: "Charlotte", state: "NC", country: "US",
  phone: "(704) 555-0100", email: "hello@cwc.example", zip: "28202", website: null, approval: "approved", approval_requested_by: null, approval_requested_at: null,
  created_at: "", cs_id: "cs1", lead_id: null, sales_id: null, services: ["SEO", "GBP"], platform: "WordPress", client_since: "2025-01-01",
  cs: null, lead: null, requester: null, backend: [{ user_id: "be1", specialty: "SEO", profile: null }], ...o,
});
const m = (a: AccountRow, f: Parameters<typeof matchAccount>[1]) => {
  const { codes, countries } = regionMatch(searchText(f.q));
  return matchAccount(a, f, codes, countries);
};

test("search looks in business, city, industry, email, phone, ZIP, region and country", () => {
  const a = row({});
  for (const q of ["charlotte", "WINDOW", "cleaning", "cwc.example", "555-0100", "28202", "NC", "north carolina", "nc", "united states", "usa"]) assert.ok(m(a, { q }), q);
  for (const q of ["toronto", "ON", "canada", "99999"]) assert.ok(!m(a, { q }), q);
  assert.ok(m(row({ state: "ON", country: "CA", city: "Toronto" }), { q: "ontario" }));
  assert.ok(m(row({ state: "ON", country: "CA" }), { q: "canada" }));
});

test("region matching gives the same codes the database filter used", () => {
  for (const q of ["nc", "carolina", "ontario", "canada", "usa", "ab"]) {
    const { codes, countries } = regionMatch(q);
    assert.deepEqual(regionSearch(q), [...(codes.length ? [`state.in.(${codes.join(",")})`] : []), ...countries.map((c) => `country.eq.${c}`)]);
  }
});

test("filters: status (any case, unknown ignored), service, industry, state, owner", () => {
  const a = row({});
  assert.ok(m(a, { status: "active" }));
  assert.ok(!m(a, { status: "On hold" }));
  assert.ok(m(a, { status: "not-a-status" }), "an unknown status is ignored, as before");
  assert.ok(m(a, { service: "SEO" }) && !m(a, { service: "PPC" }));
  assert.ok(m(a, { industry: "Window cleaning" }) && !m(a, { industry: "Roofing" }));
  assert.ok(m(a, { state: "NC" }) && !m(a, { state: "SC" }));
  assert.ok(m(a, { owner: "cs1" }) && m(a, { owner: "be1" }) && !m(a, { owner: "x" }));
  assert.ok(m(a, { q: "charlotte", status: "Active", service: "GBP" }));
  assert.ok(m(a, { q: "  ", status: "" }), "empty filters match everything");
});

test("finder ranks name starts first, then words, then other fields; phone by digits", () => {
  const it = (title: string, o: Partial<FinderItem> = {}): FinderItem => ({ kind: "account", id: title, title, sub: "", city: "", phone: "", email: "", href: `/accounts/${title}`, ...o });
  const items = [it("Best Roofing"), it("Roof Pros"), it("Acme Plumbing", { city: "Roofton" }), it("Proroofing"), it("Zed", { phone: "(704) 555-0100", email: "z@roof.example" })];
  assert.deepEqual(findItems(items, "roof").map((x) => x.title), ["Roof Pros", "Best Roofing", "Proroofing", "Acme Plumbing", "Zed"]);
  assert.deepEqual(findItems(items, "7045550100").map((x) => x.title), ["Zed"]);
  assert.deepEqual(findItems(items, "12").map((x) => x.title), []);
  assert.equal(findItems(items, "").length, 5);
  assert.equal(findItems(Array.from({ length: 20 }, (_, i) => it(`A${i}`)), "").length, 8);
});
