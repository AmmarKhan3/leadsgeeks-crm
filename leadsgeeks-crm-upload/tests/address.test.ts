// Country / state-province / ZIP-postal code rules used by the account forms and the spreadsheet import.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanAddress, findRegion, importAddress, normalizePostal, parseCountry, regionName, regionSearch, CA_PROVINCES, US_STATES } from "../src/lib/address.ts";

test("no province code is also a US state code", () => {
  const us = new Set(US_STATES.map(([c]) => c));
  assert.deepEqual(CA_PROVINCES.map(([c]) => c).filter((c) => us.has(c)), []);
  assert.deepEqual(CA_PROVINCES.map(([c]) => c).sort(), ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"]);
});

test("import country column", () => {
  for (const v of ["", "  "]) assert.equal(parseCountry(v), null);
  for (const v of ["Canada", "canada", "CA", "ca", "Canada (CA)", "CAN"]) assert.equal(parseCountry(v), "CA", v);
  for (const v of ["United States", "US", "USA", "U.S.A.", "united states (us)"]) assert.equal(parseCountry(v), "US", v);
  assert.throws(() => parseCountry("Mexico"), /unknown country "Mexico"/);
});

test("postal codes", () => {
  assert.equal(normalizePostal("CA", "l4g1a1"), "L4G 1A1");
  assert.equal(normalizePostal("CA", " T4L 1A1 "), "T4L 1A1");
  assert.throws(() => normalizePostal("CA", "80203"), /not a Canadian postal code/);
  assert.throws(() => normalizePostal("CA", "L4G-1A1"), /not a Canadian postal code/);
  assert.equal(normalizePostal("US", "80203"), "80203");
  assert.equal(normalizePostal("US", "80203-1234"), "80203-1234");
  assert.equal(normalizePostal("US", "2134"), "02134"); // a spreadsheet number that lost its leading zero
  assert.equal(normalizePostal("US", ""), null);
  assert.equal(normalizePostal("CA", ""), null);
  assert.throws(() => normalizePostal("US", "L4G 1A1"), /Canadian postal code: set the country to Canada/);
  assert.throws(() => normalizePostal("US", "8020".repeat(2) + "x"), /not a US ZIP/);
});

test("import: old sheets without a Country column import as before", () => {
  assert.deepEqual(importAddress("", "CO", "80203"), { country: "US", state: "CO", zip: "80203" });
  assert.deepEqual(importAddress("", "colorado", ""), { country: "US", state: "CO", zip: null });
  // a genuine California client still imports as California
  assert.deepEqual(importAddress("", "CA", "90210"), { country: "US", state: "CA", zip: "90210" });
  assert.deepEqual(importAddress("", "CA", ""), { country: "US", state: "CA", zip: null });
  assert.throws(() => importAddress("", "Narnia", "80203"), /unknown state "Narnia"/);
  assert.throws(() => importAddress("", "", "80203"), /state is missing/);
});

test("import: Canadian clients", () => {
  assert.deepEqual(importAddress("Canada", "ON", "L4G 1A1"), { country: "CA", state: "ON", zip: "L4G 1A1" });
  assert.deepEqual(importAddress("CA", "Alberta", "t4l1a1"), { country: "CA", state: "AB", zip: "T4L 1A1" });
  assert.deepEqual(importAddress("Canada (CA)", "british columbia", ""), { country: "CA", state: "BC", zip: null });
  assert.deepEqual(importAddress("canada", "Quebec", "H2X 1Y4"), { country: "CA", state: "QC", zip: "H2X 1Y4" });
  assert.throws(() => importAddress("Canada", "CO", "L4G 1A1"), /unknown province "CO"/);
  assert.throws(() => importAddress("Canada", "CA", "L4G 1A1"), /unknown province "CA"/);
  assert.throws(() => importAddress("Canada", "ON", "80203"), /not a Canadian postal code/);
  assert.throws(() => importAddress("Canada", "", "L4G 1A1"), /province is missing/);
});

test("import: a Canadian-looking row with no country is refused, never stored as California", () => {
  assert.throws(() => importAddress("", "CA", "L4G 1A1"), /looks Canadian: add Country = Canada and the province/);
  assert.throws(() => importAddress("", "ca", "t4l1a1"), /looks Canadian/);
  assert.throws(() => importAddress("", "ON", "L4G 1A1"), /looks Canadian/);
  assert.throws(() => importAddress("", "ON", ""), /"ON" is a Canadian province: add Country = Canada/);
  assert.throws(() => importAddress("", "Alberta", ""), /Canadian province/);
  assert.throws(() => importAddress("", "CO", "L4G 1A1"), /Canadian postal code: set the country to Canada/);
  assert.throws(() => importAddress("United States", "CA", "L4G 1A1"), /Canadian postal code/);
});

test("forms: country, state and postal code are checked together", () => {
  assert.deepEqual(cleanAddress("CA", "ON", "l4g 1a1"), { country: "CA", state: "ON", zip: "L4G 1A1" });
  assert.deepEqual(cleanAddress("", "TX", "75001"), { country: "US", state: "TX", zip: "75001" });
  assert.throws(() => cleanAddress("CA", "TX", ""), /Choose the province/);
  assert.throws(() => cleanAddress("US", "ON", ""), /Choose the state/);
  assert.throws(() => cleanAddress("US", "TX", "L4G 1A1"), /Canadian postal code/);
});

test("display names and search", () => {
  assert.equal(regionName("ON"), "Ontario");
  assert.equal(regionName("co"), "Colorado");
  assert.equal(findRegion("CA", "Newfoundland and Labrador"), "NL");
  assert.deepEqual(regionSearch("ontar"), ["state.in.(ON)"]);
  assert.deepEqual(regionSearch("ON"), ["state.in.(ON)"]);
  assert.deepEqual(regionSearch("canada"), ["country.eq.CA"]);
  assert.deepEqual(regionSearch("Roofing"), []);
  assert.deepEqual(regionSearch("al"), ["state.in.(AL)"]); // two letters: codes only, not every name containing "al"
});
