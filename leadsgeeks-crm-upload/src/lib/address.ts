// Business addresses: United States or Canada. One place for the state/province lists, ZIP/postal code
// formats and the rules the forms, the importer and the database (migration 0010) all follow.
// Pure (no imports), so tests can load it directly.

export type Country = "US" | "CA";
export const COUNTRIES: [Country, string][] = [["US", "United States"], ["CA", "Canada"]];

export const US_STATES: [string, string][] = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"], ["CO", "Colorado"],
  ["CT", "Connecticut"], ["DE", "Delaware"], ["DC", "District of Columbia"], ["FL", "Florida"], ["GA", "Georgia"],
  ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"], ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"],
  ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"], ["MD", "Maryland"], ["MA", "Massachusetts"],
  ["MI", "Michigan"], ["MN", "Minnesota"], ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"],
  ["NE", "Nebraska"], ["NV", "Nevada"], ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"],
  ["NY", "New York"], ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"], ["OK", "Oklahoma"],
  ["OR", "Oregon"], ["PA", "Pennsylvania"], ["RI", "Rhode Island"], ["SC", "South Carolina"], ["SD", "South Dakota"],
  ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"], ["WA", "Washington"],
  ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
];

// None of these codes is also a US state code, so a code alone says which country it belongs to.
export const CA_PROVINCES: [string, string][] = [
  ["AB", "Alberta"], ["BC", "British Columbia"], ["MB", "Manitoba"], ["NB", "New Brunswick"], ["NL", "Newfoundland and Labrador"],
  ["NS", "Nova Scotia"], ["NT", "Northwest Territories"], ["NU", "Nunavut"], ["ON", "Ontario"], ["PE", "Prince Edward Island"],
  ["QC", "Quebec"], ["SK", "Saskatchewan"], ["YT", "Yukon"],
];

export const regionsOf = (c: Country) => (c === "CA" ? CA_PROVINCES : US_STATES);
export const countryName = (c: string | null | undefined) => (c === "CA" ? "Canada" : "United States");
export const regionLabel = (c: Country) => (c === "CA" ? "Province" : "State");
export const postalLabel = (c: Country) => (c === "CA" ? "Postal code" : "ZIP code");
/** For the HTML pattern attribute (the browser anchors it). */
export const POSTAL_PATTERN: Record<Country, string> = { US: "[0-9]{5}(-[0-9]{4})?", CA: "[A-Za-z][0-9][A-Za-z] ?[0-9][A-Za-z][0-9]" };
export const POSTAL_PLACEHOLDER: Record<Country, string> = { US: "12345", CA: "A1A 1A1" };

/** A country value from a form: anything but "CA" is the United States (the default). */
export const asCountry = (v: unknown): Country => (String(v ?? "").trim().toUpperCase() === "CA" ? "CA" : "US");

/** Full name of a state or province code, from either list ("ON" -> "Ontario"); the code itself if unknown. */
export function regionName(code: string | null | undefined): string {
  const c = (code ?? "").trim().toUpperCase();
  return [...US_STATES, ...CA_PROVINCES].find(([k]) => k === c)?.[1] ?? c;
}

/**
 * Extra account-search conditions (PostgREST filter syntax) for a search text: a state/province code or part
 * of its name ("ON", "ontar", "Alberta") finds accounts there, and a country name finds that country's accounts.
 */
/** States/provinces and countries a search text names (by code, or 3+ letters of the name). */
export function regionMatch(q: string): { codes: string[]; countries: string[] } {
  const v = q.trim().toLowerCase();
  if (!v) return { codes: [], countries: [] };
  const all = [...US_STATES, ...CA_PROVINCES];
  const codes = all.filter(([k, n]) => k.toLowerCase() === v || (v.length >= 3 && n.toLowerCase().includes(v))).map(([k]) => k);
  const countries: string[] = [];
  for (const [c, n] of COUNTRIES) if (v.length >= 3 && (n.toLowerCase().startsWith(v) || (c === "US" && ["usa", "united states"].includes(v)))) countries.push(c);
  return { codes, countries };
}

export function regionSearch(q: string): string[] {
  const { codes, countries } = regionMatch(q);
  return [...(codes.length ? [`state.in.(${codes.join(",")})`] : []), ...countries.map((c) => `country.eq.${c}`)];
}

/** Country of a state/province code, or null when it is neither. */
export function countryOfRegion(code: string): Country | null {
  const c = code.trim().toUpperCase();
  if (US_STATES.some(([k]) => k === c)) return "US";
  if (CA_PROVINCES.some(([k]) => k === c)) return "CA";
  return null;
}

/** A state/province of that country by code or full name (any case), as its code; null if it is not one. */
export function findRegion(c: Country, raw: string): string | null {
  const v = raw.trim().replace(/\.$/, "").toLowerCase();
  if (!v) return null;
  return regionsOf(c).find(([k, n]) => k.toLowerCase() === v || n.toLowerCase() === v)?.[0] ?? null;
}

const CA_POSTAL = /^([A-Z][0-9][A-Z]) ?([0-9][A-Z][0-9])$/;
export const isCanadianPostal = (raw: string) => CA_POSTAL.test(raw.trim().toUpperCase());

/** The ZIP/postal code as stored: US 12345 or 12345-6789; Canada uppercase "A1A 1A1". Blank -> null. Throws if malformed. */
export function normalizePostal(c: Country, raw: string): string | null {
  const v = raw.trim().toUpperCase();
  if (!v) return null;
  if (c === "CA") {
    const m = CA_POSTAL.exec(v);
    if (!m) throw new Error(`postal code "${raw.trim()}" is not a Canadian postal code (like A1A 1A1)`);
    return `${m[1]} ${m[2]}`;
  }
  // a spreadsheet stores 02134 as the number 2134: put the leading zero back
  const z = /^[0-9]{4}$/.test(v) ? `0${v}` : /^[0-9]{8}$/.test(v) ? `0${v.slice(0, 4)}-${v.slice(4)}` : v;
  if (/^[0-9]{5}(-[0-9]{4})?$/.test(z)) return z;
  if (isCanadianPostal(v)) throw new Error(`ZIP "${raw.trim()}" is a Canadian postal code: set the country to Canada`);
  throw new Error(`ZIP "${raw.trim()}" is not a US ZIP code (12345 or 12345-6789)`);
}

export type Address = { country: Country; state: string; zip: string | null };

/** Checks a country / state / ZIP from the account forms (state is a code from the form's list). Throws a readable error. */
export function cleanAddress(countryRaw: unknown, stateRaw: string, zipRaw: string): Address {
  const country = asCountry(countryRaw);
  const state = findRegion(country, stateRaw);
  if (!state) throw new Error(country === "CA" ? "Choose the province" : "Choose the state");
  return { country, state, zip: normalizePostal(country, zipRaw) };
}

/** "Canada", "CA", "Canada (CA)", "United States", "US", "USA"… -> code; blank -> null (not given). Throws if unknown. */
export function parseCountry(raw: string): Country | null {
  const v = raw.trim().toLowerCase().replace(/\./g, "");
  if (!v) return null;
  if (["ca", "can", "canada", "canada (ca)"].includes(v)) return "CA";
  if (["us", "usa", "united states", "united states of america", "united states (us)", "america"].includes(v)) return "US";
  throw new Error(`unknown country "${raw.trim()}" (use United States or Canada)`);
}

/**
 * The address of one spreadsheet row. A blank or missing Country column means the United States, as before,
 * except that what is plainly a Canadian address is refused with the reason rather than stored as a US one
 * (the old importer turned "CA" into California).
 */
export function importAddress(countryRaw: string, stateRaw: string, zipRaw: string): Address {
  const given = parseCountry(countryRaw);
  const state = stateRaw.trim();
  const zip = zipRaw.trim();
  if (!given) {
    if (isCanadianPostal(zip) && (state.toUpperCase() === "CA" || countryOfRegion(state) === "CA" || findRegion("CA", state))) {
      throw new Error("looks Canadian: add Country = Canada and the province");
    }
    if (findRegion("CA", state) && !findRegion("US", state)) throw new Error(`"${state}" is a Canadian province: add Country = Canada`);
  }
  const country = given ?? "US";
  if (!state) throw new Error(country === "CA" ? "province is missing" : "state is missing");
  const code = findRegion(country, state);
  if (!code) {
    throw new Error(country === "CA"
      ? `unknown province "${state}" (use a code like ON or AB, or the name)`
      : `unknown state "${state}"`);
  }
  return { country, state: code, zip: normalizePostal(country, zip) };
}
