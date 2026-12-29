// @tags in notes and requests. One matching function for the browser (the list while typing, "Will notify …",
// warnings beside the box, highlighting saved notes) and the server (which decides who is notified).
// Pure: no imports, so tests run it directly.

export type TagPerson = {
  id: string;
  name: string;
  username?: string | null;
  role?: string;
  active: boolean;
  /** may open this client (same rule as canSeeAccount below) */
  canSee: boolean;
};

export type TagStatus = "ok" | "self" | "no_access" | "inactive" | "ambiguous" | "none";

export type Tag = {
  /** where the tag starts (the "@") and ends in the text */
  start: number;
  end: number;
  /** what was typed after the "@" */
  text: string;
  status: TagStatus;
  /** the person it names (ok, self, no_access, inactive) */
  person?: TagPerson;
  /** people it could mean (ambiguous) or close matches (none), who can open the client */
  options: TagPerson[];
};

/** Who can open a client: admins and team leads, and the client's CS owner, team lead, sales rep and backend people. */
export function canSeeAccount(p: { id: string; role?: string }, a: { cs_id: string | null; lead_id: string | null; sales_id: string | null; backend: { user_id: string }[] }): boolean {
  return p.role === "admin" || p.role === "lead" || p.id === a.cs_id || p.id === a.lead_id || p.id === a.sales_id || a.backend.some((b) => b.user_id === p.id);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const clean = (s: string) => s.trim().replace(/\s+/g, " ");
const firstOf = (name: string) => clean(name).split(" ")[0] ?? "";

/** Length of `handle` matched at the start of `rest` (spaces in a name match any run of spaces), or 0. */
function matchAt(rest: string, handle: string): number {
  if (!handle) return 0;
  const m = new RegExp(`^${esc(handle).replace(/ /g, "\\s+")}(?![\\w])`, "i").exec(rest);
  return m ? m[0].length : 0;
}

/** A tag may start at the beginning or after anything but a letter, digit, "_", "@" or "." (so emails are not tags). */
const tagStartOk = (body: string, i: number) => i === 0 || !/[\w@.]/.test(body[i - 1]);

/**
 * Every @tag in the text, in order. A tag is "@" and a person's full name, username or first name (a first name
 * only when no other active person shares it). Case does not matter, and punctuation may follow straight after.
 * Deactivated people are matched only by full name or username.
 */
export function readTags(body: string, people: TagPerson[], meId: string | null): Tag[] {
  if (!body.includes("@")) return [];
  const active = people.filter((p) => p.active);
  const firstCount = new Map<string, number>();
  for (const p of active) {
    const f = firstOf(p.name).toLowerCase();
    if (f) firstCount.set(f, (firstCount.get(f) ?? 0) + 1);
  }
  const handlesOf = (p: TagPerson) => {
    const h = [clean(p.name)];
    if (p.username) h.push(p.username.trim());
    const f = firstOf(p.name);
    if (p.active && f && firstCount.get(f.toLowerCase()) === 1) h.push(f);
    return h;
  };
  const reachable = (p: TagPerson) => p.active && p.canSee;
  const out: Tag[] = [];
  for (let i = body.indexOf("@"); i !== -1; i = body.indexOf("@", i + 1)) {
    if (!tagStartOk(body, i)) continue;
    const rest = body.slice(i + 1);
    let best = 0;
    let who: TagPerson[] = [];
    for (const p of people) {
      const len = Math.max(...handlesOf(p).map((h) => matchAt(rest, h)));
      if (len > best) [best, who] = [len, [p]];
      else if (len && len === best && !who.some((w) => w.id === p.id)) who.push(p);
    }
    if (best && who.length === 1) {
      const p = who[0];
      const status: TagStatus = p.id === meId ? "self" : !p.active ? "inactive" : !p.canSee ? "no_access" : "ok";
      out.push({ start: i, end: i + 1 + best, text: rest.slice(0, best), status, person: p, options: [] });
      i += best;
      continue;
    }
    if (best && who.length > 1) {
      out.push({ start: i, end: i + 1 + best, text: rest.slice(0, best), status: "ambiguous", options: who.filter(reachable) });
      i += best;
      continue;
    }
    // a first name more than one active person shares
    const word = /^[\p{L}\p{N}_][\p{L}\p{N}_.'-]*/u.exec(rest)?.[0].replace(/[.'-]+$/, "") ?? "";
    if (!word) continue;
    const shared = active.filter((p) => firstOf(p.name).toLowerCase() === word.toLowerCase());
    if (shared.length > 1 && matchAt(rest, word)) {
      out.push({ start: i, end: i + 1 + word.length, text: word, status: "ambiguous", options: shared.filter(reachable) });
    } else {
      const w = word.toLowerCase();
      const close = people.filter((p) => reachable(p) && (p.name.toLowerCase().includes(w) || (p.username ?? "").toLowerCase().includes(w))).slice(0, 5);
      out.push({ start: i, end: i + 1 + word.length, text: word, status: "none", options: close });
    }
    i += word.length;
  }
  return out;
}

/** The people a note's tags notify: each once, never yourself, only people who are active and can open the client. */
export function tagRecipients(tags: Tag[]): string[] {
  return [...new Set(tags.filter((t) => t.status === "ok").map((t) => t.person!.id))];
}

/** One plain sentence about a tag that will not notify anyone, or null for a tag that will. */
export function tagProblem(t: Tag): string | null {
  switch (t.status) {
    case "ok":
      return null;
    case "self":
      return "That's you: tagging yourself notifies nobody.";
    case "inactive":
      return `${t.person!.name} is deactivated and won't be notified.`;
    case "no_access":
      return `${t.person!.name} can't open this client, so they won't be notified.`;
    case "ambiguous":
      return t.options.length ? `“@${t.text}” could be more than one person. Pick who you mean:` : `“@${t.text}” could be more than one person, and none of them can open this client.`;
    case "none":
      return t.options.length ? `Nobody called “@${t.text}” can open this client. Did you mean:` : `Nobody called “@${t.text}” can open this client, so nobody will be notified for it.`;
  }
}

/** The tag being typed at the caret: the text after an "@" up to the caret, or null when the caret is not in one. */
export function tagAtCaret(body: string, caret: number): { start: number; query: string } | null {
  const before = body.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at === -1 || !tagStartOk(body, at)) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /[\n@]/.test(query) || /\s{2}/.test(query) || /^\s/.test(query)) return null;
  return { start: at, query };
}

/** People for the list while typing: active, can open the client, name or username contains what was typed. */
export function suggest(people: TagPerson[], query: string, limit = 8): TagPerson[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  return people
    .filter((p) => p.active && p.canSee && (!q || clean(p.name).toLowerCase().includes(q) || (p.username ?? "").toLowerCase().includes(q)))
    .sort((a, b) => Number(!clean(b.name).toLowerCase().startsWith(q)) - Number(!clean(a.name).toLowerCase().startsWith(q)) || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** The text split into plain parts and recognised tags, for highlighting saved notes (the caller escapes the text). */
export function tagParts(body: string, people: TagPerson[]): { text: string; person?: TagPerson }[] {
  const tags = readTags(body, people, null).filter((t) => t.person);
  const out: { text: string; person?: TagPerson }[] = [];
  let at = 0;
  for (const t of tags) {
    if (t.start > at) out.push({ text: body.slice(at, t.start) });
    out.push({ text: body.slice(t.start, t.end), person: t.person });
    at = t.end;
  }
  if (at < body.length) out.push({ text: body.slice(at) });
  return out;
}

export type NoteNotice = { user_id: string; type: "request" | "mention" | "team_request"; text: string; account_id: string };

/**
 * The client's team lead also hears about a request assigned to one of its backend people: one rule for the box
 * ("Will notify …") and the server. Returns the lead's id, or null when there is nothing extra to send: not a
 * request, a private note, no assignee or not a backend person, no lead (or deactivated, or cannot open the
 * client), or the lead wrote it, is the assignee, or is already tagged in it.
 */
export function leadToTell(i: {
  kind: "note" | "request";
  isPrivate: boolean;
  meId: string;
  /** the request's assignee, as a TagPerson (role, active, canSee) */
  assignee: TagPerson | null | undefined;
  /** the client's team lead (accounts.lead_id), as a TagPerson */
  lead: TagPerson | null | undefined;
  /** ids the note's tags will notify (tagRecipients) */
  tagged: string[];
}): string | null {
  const { assignee: a, lead: l } = i;
  if (i.kind !== "request" || i.isPrivate || !a || !l) return null;
  if (a.role !== "backend" || !a.active || !a.canSee) return null;
  if (!l.active || !l.canSee || l.id === i.meId || l.id === a.id || i.tagged.includes(l.id)) return null;
  return l.id;
}

const withFiles = (n: number | undefined) => (n ? ` (with ${n} file${n === 1 ? "" : "s"})` : "");

/**
 * Who hears about a new note or request, and what each is told: the request's assignee, the client's team lead
 * when the assignee is a backend person (leadToTell), and every person tagged (active, can open the client), each
 * once. Assigned and tagged in the same request is one notification that says both. Never the author; private
 * notes notify nobody. The note's own text and its files' names are never included; the number of files may be.
 */
export function planNoteNotices(i: {
  me: { id: string; name: string };
  accountId: string;
  business: string;
  kind: "note" | "request";
  isPrivate: boolean;
  /** the request's assignee, only when active and able to open the client */
  assignee: string | null;
  due: string | null;
  tags: Tag[];
  /** from leadToTell, with the assignee's name for the sentence */
  lead?: { id: string; assigneeName: string } | null;
  /** how many files the note carries */
  files?: number;
}): NoteNotice[] {
  if (i.isPrivate) return [];
  const tagged = tagRecipients(i.tags).filter((id) => id !== i.me.id);
  const to = i.kind === "request" && i.assignee && i.assignee !== i.me.id ? i.assignee : null;
  const where = i.kind === "request" ? "a request" : "a note";
  const due = i.due ? ` (due ${i.due})` : "";
  const out: NoteNotice[] = [];
  if (to) {
    const alsoTagged = tagged.includes(to);
    out.push({ user_id: to, type: "request", account_id: i.accountId, text: `${i.me.name} assigned you a request on ${i.business}${due}${alsoTagged ? " and mentioned you in it" : ""}${withFiles(i.files)}` });
  }
  const lead = i.kind === "request" && i.lead && i.lead.id !== i.me.id && i.lead.id !== to && !tagged.includes(i.lead.id) ? i.lead : null;
  if (lead) out.push({ user_id: lead.id, type: "team_request", account_id: i.accountId, text: `${i.me.name} sent ${lead.assigneeName} a request on ${i.business}${due}${withFiles(i.files)}` });
  for (const id of tagged) if (id !== to) out.push({ user_id: id, type: "mention", account_id: i.accountId, text: `${i.me.name} mentioned you in ${where} on ${i.business}${withFiles(i.files)}` });
  return out;
}

/**
 * Editing a team note: who was already told about it, so nobody hears twice. The request's assignee, the client's
 * team lead when the assignee is a backend person (the request rule), the author, and everyone tagged in any earlier
 * text of the note (the posted text and every version since, so a tag taken out and put back later tells nobody).
 * The same rule for the edit box ("Will notify …") and the server.
 */
export function toldBefore(i: {
  authorId: string;
  kind: "note" | "request";
  /** the request's assignee and the client's team lead, as TagPersons (role matters for the lead rule) */
  assignee: TagPerson | null | undefined;
  lead: TagPerson | null | undefined;
  /** every earlier text of the note, oldest first, including the text being replaced */
  earlier: string[];
  people: TagPerson[];
}): Set<string> {
  const out = new Set<string>([i.authorId]);
  if (i.kind === "request" && i.assignee) {
    out.add(i.assignee.id);
    if (i.lead && i.assignee.role === "backend") out.add(i.lead.id);
  }
  for (const text of i.earlier) for (const id of tagRecipients(readTags(text, i.people, i.authorId))) out.add(id);
  return out;
}

/** The people an edit tells: those its text now tags (active, can open the client) who were not told before. */
export function newlyTagged(tags: Tag[], told: Set<string>): string[] {
  return tagRecipients(tags).filter((id) => !told.has(id));
}

/**
 * What an edit sends: a mention to each newly tagged person, never the text. Private notes notify nobody, and
 * nothing goes to the shared channel for an edit.
 */
export function planEditNotices(i: {
  me: { id: string; name: string };
  accountId: string;
  business: string;
  kind: "note" | "request";
  isPrivate: boolean;
  tags: Tag[];
  told: Set<string>;
}): NoteNotice[] {
  if (i.isPrivate) return [];
  const where = i.kind === "request" ? "a request" : "a note";
  return newlyTagged(i.tags, i.told)
    .filter((id) => id !== i.me.id)
    .map((id) => ({ user_id: id, type: "mention" as const, account_id: i.accountId, text: `${i.me.name} mentioned you in ${where} on ${i.business} (edited)` }));
}
