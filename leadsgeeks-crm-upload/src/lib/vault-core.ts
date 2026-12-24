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

export type UploadField = "client" | "name" | "type" | "url" | "username" | "password" | "note";
export const UPLOAD_FIELDS: { key: UploadField; label: string; required?: boolean }[] = [
  { key: "client", label: "Client", required: true },
  { key: "name", label: "Login name" },
  { key: "type", label: "Type" },
  { key: "url", label: "Login page" },
  { key: "username", label: "Username" },
  { key: "password", label: "Password" },
  { key: "note", label: "Note" },
];

const GUESS: Record<UploadField, RegExp> = {
  client: /^(client|business|account|company|customer)( name)?$/i,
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
