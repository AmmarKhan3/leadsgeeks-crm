// Pure helpers for the logins vault: the access rule (the same one the database enforces in vault_access()),
// login types, and the spreadsheet upload's matching. No imports, so the unit tests run these directly.

export const LOGIN_TYPES = ["Website", "GoHighLevel", "Hosting", "Domain", "Google", "Social", "Ads", "Other"] as const;
export type LoginType = (typeof LOGIN_TYPES)[number];
export const isLoginType = (t: string): t is LoginType => (LOGIN_TYPES as readonly string[]).includes(t);

export type VaultAccess = "open" | "ask" | null;
export type VaultTeam = { cs_id: string | null; lead_id: string | null; backend: { user_id: string }[] };

/**
 * Who may do what with a client's logins. "open": see and open passwords without asking (admins, the client's
 * team lead and its assigned backend people). "ask": role cs on clients where they are the CS owner sees the
 * logins, but passwords and notes need an admin's approval. null: nothing (sales, anyone not on the client).
 * Role cs is always "ask" or nothing, even when the person is also set as lead or backend somewhere.
 * The database checks the same rule again on every call; this copy only decides what the screens show.
 */
export function vaultAccess(me: { id: string; role: string; active?: boolean }, a: VaultTeam): VaultAccess {
  if (me.active === false) return null;
  if (me.role === "admin") return "open";
  if (me.role === "cs") return a.cs_id === me.id ? "ask" : null;
  if (me.role === "lead" || me.role === "backend") return a.lead_id === me.id || a.backend.some((b) => b.user_id === me.id) ? "open" : null;
  return null;
}

/** Everyone but sales gets the Logins page (what is on it still depends on their clients). */
export const hasLoginsPage = (role: string) => role !== "sales";

/** The login type a checklist item usually is. */
const TYPE_OF_ITEM: Record<string, LoginType> = {
  cms: "Website", cmssite: "Website", chatbot: "Website",
  hosting: "Hosting", domain: "Domain", cmsdomain: "Domain",
  gbp: "Google", ga: "Google", gsc: "Google",
  fb: "Social", linkedin: "Social", yelp: "Social",
  gads: "Ads", mads: "Ads", lsa: "Ads",
  ghl: "GoHighLevel", ghlauto: "GoHighLevel", chatbotghl: "GoHighLevel",
};
export const typeForItem = (itemKey: string | null | undefined): LoginType => (itemKey && TYPE_OF_ITEM[itemKey]) || "Other";

/** Only plain web addresses may be opened or saved as a login page. */
export function isWebAddress(u: string | null | undefined): boolean {
  if (!u) return false;
  try {
    const x = new URL(u);
    return (x.protocol === "https:" || x.protocol === "http:") && !!x.hostname;
  } catch {
    return false;
  }
}

/** "3:40 PM" in the viewer's clock. */
export const timeOfDay = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

// ---------------------------------------------------------------- spreadsheet upload

/** Client names match exactly, ignoring only case and spacing. */
export const nameKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export type UploadField = "client" | "website" | "name" | "type" | "url" | "username" | "password" | "note";
export const UPLOAD_FIELDS: { key: UploadField; label: string; required?: boolean }[] = [
  { key: "client", label: "Client", required: true },
  { key: "website", label: "Client website" },
  { key: "name", label: "Login name" },
  { key: "type", label: "Type" },
  { key: "url", label: "Login page" },
  { key: "username", label: "Username" },
  { key: "password", label: "Password" },
  { key: "note", label: "Note" },
];

const GUESS: Record<UploadField, RegExp> = {
  client: /^(client|business|account|company|customer)( name)?$/i,
  website: /^((client|business|company) )?(website|web site|site|domain)$/i,
  name: /^(login|login name|name|title|label|service|platform|item)$/i,
  type: /^(type|category|kind)$/i,
  url: /^(url|link|login (url|page|link)|page|website|site|address)$/i,
  username: /^(user ?name|user|login|email|e-mail|user id|account email)$/i,
  password: /^(pass(word)?|pwd|pw)$/i,
  note: /^(notes?|comments?|details|extra)$/i,
};

/** First guess at which spreadsheet column holds which field (by header text). */
export function guessColumns(headers: string[]): Partial<Record<UploadField, number>> {
  const out: Partial<Record<UploadField, number>> = {};
  const used = new Set<number>();
  for (const f of UPLOAD_FIELDS.map((x) => x.key)) {
    const i = headers.findIndex((h, idx) => !used.has(idx) && GUESS[f].test(h.trim()));
    if (i >= 0) {
      out[f] = i;
      used.add(i);
    }
  }
  return out;
}

/** Turns what a spreadsheet says into one of the login types (anything unknown is Other). */
export function toLoginType(raw: string, fallbackFrom = ""): LoginType {
  const t = raw.trim().toLowerCase();
  const exact = LOGIN_TYPES.find((x) => x.toLowerCase() === t);
  if (exact) return exact;
  const s = `${t} ${fallbackFrom.toLowerCase()}`;
  if (/gohighlevel|\bghl\b|highlevel/.test(s)) return "GoHighLevel";
  if (/host|cpanel|siteground|bluehost|hostinger|kinsta|wp ?engine/.test(s)) return "Hosting";
  if (/domain|dns|godaddy|namecheap|registrar|cloudflare/.test(s)) return "Domain";
  if (/\bads?\b|adwords|lsa|local services|ads manager/.test(s)) return "Ads";
  if (/google|gbp|gmb|analytics|search console/.test(s)) return "Google";
  if (/facebook|instagram|linkedin|yelp|tiktok|twitter|social|\bx\b/.test(s)) return "Social";
  if (/website|wordpress|wp|cms|wix|squarespace|webflow|shopify|site/.test(s)) return "Website";
  return "Other";
}

export type UploadRow = {
  /** row number in the file (1 = first data row) */
  line: number;
  client: string;
  /** the client's own website, when the sheet has one (helps match a client) */
  website: string;
  name: string;
  type: LoginType;
  url: string;
  username: string;
  password: string;
  note: string;
};

export type UploadCheck = {
  /** the matched client id, or null when the name needs fixing by hand */
  accountId: string | null;
  problems: string[];
  /** same client, type and username as an earlier row in the file or a login already saved */
  duplicate: "file" | "saved" | null;
};

export function readUploadRows(rows: string[][], cols: Partial<Record<UploadField, number>>): UploadRow[] {
  const at = (r: string[], f: UploadField) => (cols[f] == null ? "" : String(r[cols[f]!] ?? "").trim());
  return rows
    .map((r, i) => {
      const name = at(r, "name");
      return {
        line: i + 1,
        client: at(r, "client"),
        website: at(r, "website"),
        name,
        type: toLoginType(at(r, "type"), name),
        url: at(r, "url"),
        username: at(r, "username"),
        // passwords are taken exactly as typed (no trimming of inner spaces), but blank edges are dropped
        password: cols.password == null ? "" : String(r[cols.password] ?? "").replace(/^\s+|\s+$/g, ""),
        note: at(r, "note"),
      };
    })
    .filter((r) => r.client || r.name || r.username || r.password || r.url);
}

export const dupKey = (accountId: string, type: string, username: string) => `${accountId}|${type}|${username.trim().toLowerCase()}`;

/**
 * Matches each row to a client (exact name ignoring case and spacing, or the admin's hand-picked fix) and marks
 * problems and duplicates. Rows with problems are not saved; duplicates are skipped unless the admin keeps them.
 */
export function checkUploadRows(
  rows: UploadRow[],
  accounts: { id: string; business: string }[],
  fixes: Record<string, string>,
  saved: { account_id: string; type: string; username: string }[],
): UploadCheck[] {
  const byName = new Map<string, string[]>();
  for (const a of accounts) byName.set(nameKey(a.business), [...(byName.get(nameKey(a.business)) ?? []), a.id]);
  const seen = new Set(saved.map((s) => dupKey(s.account_id, s.type, s.username)));
  const inFile = new Set<string>();
  return rows.map((r) => {
    const problems: string[] = [];
    const ids = byName.get(nameKey(r.client)) ?? [];
    const accountId = fixes[nameKey(r.client)] || (ids.length === 1 ? ids[0] : null);
    if (!r.client) problems.push("No client");
    else if (!accountId) problems.push(ids.length > 1 ? "Two clients have this name: pick one" : "Client not found: pick one");
    if (r.url && !isWebAddress(r.url)) problems.push("Login page is not a web address");
    if (!r.username && !r.password && !r.url) problems.push("Nothing to save");
    if (r.name.length > 120) problems.push("Login name is too long");
    let duplicate: UploadCheck["duplicate"] = null;
    if (accountId && (r.username || r.password)) {
      const k = dupKey(accountId, r.type, r.username);
      if (seen.has(k)) duplicate = "saved";
      else if (inFile.has(k)) duplicate = "file";
      inFile.add(k);
    }
    return { accountId, problems, duplicate };
  });
}

/** The name a login gets when the spreadsheet has none: its type and username. */
export const defaultLoginName = (r: { name: string; type: string; username: string }) => (r.name || `${r.type}${r.username ? ` (${r.username})` : ""}`).slice(0, 120);

// ---------------------------------------------------------------- upload: CRM clients and "Other clients"

/** The bare domain of a web address or a typed domain ("https://www.Acme.com/x" and "acme.com" are both acme.com). */
export function domainOf(u: string | null | undefined): string | null {
  const t = (u ?? "").trim();
  if (!t) return null;
  try {
    const x = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    const h = x.hostname.toLowerCase().replace(/^www\./, "");
    return h.includes(".") && !/\s/.test(h) ? h : null;
  } catch {
    return null;
  }
}

/** A client website as saved for an other client: a full https:// address, or "" when it is not a web address. */
export function cleanWebsite(u: string): string {
  const t = u.trim();
  if (!t) return "";
  const full = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  return isWebAddress(full) && domainOf(full) && full.length <= 2000 && !/\s/.test(full) ? full : "";
}

// words that say nothing about which business it is
const NOISE = new Set(["the", "llc", "inc", "co", "company", "corp", "corporation", "ltd", "limited", "pllc", "pc", "group", "services", "service", "and"]);

/** A client name boiled down for comparing: lower case, no punctuation, "&" as "and", no "LLC", "Inc", "The"… */
export function looseName(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w && !NOISE.has(w))
    .join(" ");
}

/** How alike two client names are, from 0 to 1 (pairs of letters in common, after looseName). */
export function nameLikeness(a: string, b: string): number {
  const x = looseName(a).replace(/ /g, ""), y = looseName(b).replace(/ /g, "");
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const pairs = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const px = pairs(x), py = pairs(y);
  let common = 0;
  for (const [k, n] of px) common += Math.min(n, py.get(k) ?? 0);
  return (2 * common) / (x.length - 1 + (y.length - 1));
}

/** Names at least this alike are offered under "Check these names". */
export const CLOSE_NAME = 0.8;

export type MatchAccount = { id: string; business: string; website: string | null };
export type Suggestion = { id: string; business: string; why: "same name" | "similar name" | "same website" };

/** One client name from the sheet and what it matched. */
export type NameMatch = {
  /** nameKey of the name in the sheet */
  key: string;
  /** the name as first written in the sheet */
  name: string;
  /** rows in the sheet with this name */
  rows: number;
  /** "exact": one CRM client has this name. "check": close to one or more CRM clients, the admin decides.
   *  "other": nothing close, preset to Other clients. */
  kind: "exact" | "check" | "other";
  accountId: string | null;
  /** for "check": the likely clients, most likely first */
  suggestions: Suggestion[];
  /** the existing other client of this name, if there is one */
  existingOther: string | null;
  /** a website for the client from the sheet, when one was given */
  website: string;
};

/**
 * Matches every client name in the sheet. Exact (ignoring case and spacing) to one CRM client: that client. Several
 * CRM clients with that exact name, a similar name, or the same website domain (from the client website column or the
 * login page): "check", never decided here. Nothing close: "other", grouped so one name is one entry.
 */
export function matchClientNames(rows: UploadRow[], accounts: MatchAccount[], others: { name: string }[]): NameMatch[] {
  const byKey = new Map<string, MatchAccount[]>();
  for (const a of accounts) byKey.set(nameKey(a.business), [...(byKey.get(nameKey(a.business)) ?? []), a]);
  const byDomain = new Map<string, MatchAccount[]>();
  for (const a of accounts) {
    const d = domainOf(a.website);
    if (d) byDomain.set(d, [...(byDomain.get(d) ?? []), a]);
  }
  const otherByKey = new Map(others.map((o) => [nameKey(o.name), o.name]));
  const groups = new Map<string, { name: string; rows: UploadRow[] }>();
  for (const r of rows) {
    if (!r.client) continue;
    const k = nameKey(r.client);
    const g = groups.get(k);
    if (g) g.rows.push(r);
    else groups.set(k, { name: r.client.trim().replace(/\s+/g, " "), rows: [r] });
  }
  const out: NameMatch[] = [];
  for (const [key, g] of groups) {
    const website = cleanWebsite(g.rows.find((r) => cleanWebsite(r.website))?.website ?? "");
    const base = { key, name: g.name, rows: g.rows.length, existingOther: otherByKey.get(key) ?? null, website };
    const exact = byKey.get(key) ?? [];
    if (exact.length === 1) {
      out.push({ ...base, kind: "exact", accountId: exact[0].id, suggestions: [] });
      continue;
    }
    const sugg = new Map<string, Suggestion & { score: number }>();
    const add = (a: MatchAccount, why: Suggestion["why"], score: number) => {
      const cur = sugg.get(a.id);
      if (!cur || cur.score < score) sugg.set(a.id, { id: a.id, business: a.business, why, score });
    };
    for (const a of exact) add(a, "same name", 3);
    const domains = new Set(g.rows.flatMap((r) => [domainOf(r.website), domainOf(r.url)]).filter((d): d is string => !!d));
    for (const d of domains) for (const a of byDomain.get(d) ?? []) add(a, "same website", 2);
    for (const a of accounts) {
      const like = nameLikeness(g.name, a.business);
      if (like >= CLOSE_NAME) add(a, "similar name", 1 + like);
    }
    const suggestions = [...sugg.values()].sort((x, y) => y.score - x.score || x.business.localeCompare(y.business)).slice(0, 5).map(({ id, business, why }) => ({ id, business, why }));
    out.push({ ...base, kind: suggestions.length ? "check" : "other", accountId: null, suggestions });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Where the admin sends one name's logins. */
export type UploadTarget = { to: "account"; id: string } | { to: "other"; name: string };

/** The starting choice for a name: exact matches go to their client, unmatched names to Other clients, close ones wait. */
export function defaultTarget(m: NameMatch): UploadTarget | null {
  if (m.kind === "exact") return { to: "account", id: m.accountId! };
  if (m.kind === "other") return { to: "other", name: m.existingOther ?? m.name };
  return null;
}

export type SkipReason = "No client" | "Name not checked yet" | "Login page is not a web address" | "Nothing to save" | "Login name is too long" | "Already saved" | "Repeats an earlier row";

export type PlannedRow = { row: UploadRow; target: UploadTarget | null; skip: SkipReason | null };

/** The key that spots a login already saved: same place, same type, same username. */
export const placeKey = (t: UploadTarget) => (t.to === "account" ? t.id : `other:${nameKey(t.name)}`);

/**
 * What saving would do, row by row, with plain totals: logins to CRM clients, to Other clients (and how many names
 * are new), and rows skipped with the reason. `saved` lists logins already in the vault by placeKey, type, username.
 */
export function planUpload(
  rows: UploadRow[],
  matches: NameMatch[],
  choices: Record<string, UploadTarget | null | undefined>,
  saved: { place: string; type: string; username: string }[],
  existingOthers: { name: string }[],
  keepDupes = false,
) {
  const byKey = new Map(matches.map((m) => [m.key, m]));
  const seen = new Set(saved.map((s) => `${s.place}|${s.type}|${s.username.trim().toLowerCase()}`));
  const inFile = new Set<string>();
  const planned: PlannedRow[] = rows.map((r) => {
    const m = r.client ? byKey.get(nameKey(r.client)) : undefined;
    const target = m ? (choices[m.key] !== undefined ? choices[m.key]! : defaultTarget(m)) : null;
    let skip: SkipReason | null = null;
    if (!r.client) skip = "No client";
    else if (!target || (target.to === "other" && !target.name.trim())) skip = "Name not checked yet";
    else if (r.url && !isWebAddress(r.url)) skip = "Login page is not a web address";
    else if (!r.username && !r.password && !r.url) skip = "Nothing to save";
    else if (r.name.length > 120) skip = "Login name is too long";
    if (!skip && target && (r.username || r.password)) {
      const k = `${placeKey(target)}|${r.type}|${r.username.trim().toLowerCase()}`;
      if (seen.has(k)) skip = keepDupes ? null : "Already saved";
      else if (inFile.has(k)) skip = keepDupes ? null : "Repeats an earlier row";
      inFile.add(k);
    }
    return { row: r, target: skip === "No client" ? null : target, skip };
  });
  const go = planned.filter((p) => !p.skip);
  const known = new Set(existingOthers.map((o) => nameKey(o.name)));
  const otherNames = new Set(go.filter((p) => p.target!.to === "other").map((p) => nameKey((p.target as { name: string }).name)));
  const skipped: Partial<Record<SkipReason, number>> = {};
  for (const p of planned) if (p.skip) skipped[p.skip] = (skipped[p.skip] ?? 0) + 1;
  return {
    planned,
    totals: {
      toClients: go.filter((p) => p.target!.to === "account").length,
      toOthers: go.filter((p) => p.target!.to === "other").length,
      newOtherNames: [...otherNames].filter((k) => !known.has(k)).length,
      skipped: planned.length - go.length,
      skippedWhy: skipped,
      toCheck: matches.filter((m) => m.kind === "check" && !choices[m.key]).length,
    },
  };
}

// ---------------------------------------------------------------- notification text

/** One line, no line breaks, so a reason cannot fake a second message. */
export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** What admins are told about a new request: who, which client, and the reason. Nothing else. */
export const requestText = (who: string, business: string, reason: string) => `${who} asked for the passwords of ${business}: “${oneLine(reason).slice(0, 200)}”`;

/** What the person who asked is told: who decided, which client, the reason. */
export const decisionText = (who: string, business: string, reason: string, approved: boolean) =>
  approved
    ? `${who} approved your request for the passwords of ${business} (open for 1 hour): “${oneLine(reason).slice(0, 200)}”`
    : `${who} declined your request for the passwords of ${business}: “${oneLine(reason).slice(0, 200)}”`;
