// The accounts list filters, as the browser applies them to rows already loaded (accounts page).
// Pure (no server imports), so the browser and tests can load it.
import { STATUSES } from "./constants.ts";
import type { AccountFilters, AccountRow } from "@/lib/data";

/** The search text with the characters the database filter cannot take turned into spaces, lower case. */
export function searchText(q: string | undefined) {
  return (q ?? "").replace(/[,()\\*%:"]/g, " ").trim().toLowerCase();
}

/**
 * Same rules as listAccounts() in the database: a status that is not one of ours is ignored, and the search looks
 * in business, city, industry, email, phone and ZIP and matches a state, province or country by name or code
 * (regionMatch() gives those for the search text).
 */
export function matchAccount(a: AccountRow, opts: AccountFilters, regionCodes: string[], countries: string[]): boolean {
  const status = STATUSES.find((x) => x.toLowerCase() === (opts.status ?? "").toLowerCase());
  if (status && a.status !== status) return false;
  if (opts.industry && a.industry !== opts.industry) return false;
  if (opts.state && a.state !== opts.state) return false;
  if (opts.service && !a.services.includes(opts.service)) return false;
  if (opts.owner && a.cs_id !== opts.owner && !a.backend.some((b) => b.user_id === opts.owner)) return false;
  const q = searchText(opts.q);
  if (!q) return true;
  const has = (v: string | null | undefined) => !!v && v.toLowerCase().includes(q);
  return has(a.business) || has(a.city) || has(a.industry) || has(a.email) || has(a.phone) || has(a.zip) || (!!a.state && regionCodes.includes(a.state)) || countries.includes(a.country);
}
