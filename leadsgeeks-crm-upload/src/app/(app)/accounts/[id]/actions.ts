"use server";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { createClient, getProfile } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { CHECK_ORDER, CHECK_STATUS, chatbotState, chatbotStore, checkLabel, isChatbotState, itemLabel, type ChatbotState, type CheckStatus } from "@/lib/constants";
import { canSeeAccount, leadToTell, planEditNotices, planNoteNotices, readTags, tagRecipients, toldBefore, type TagPerson } from "@/lib/mentions-core";
import { fmtDate } from "@/lib/format";
import { businessToday } from "@/lib/schedule";
import { getCountingFrom } from "@/lib/data";
import { dayLabel, pickSlot, rangeProblem, reportName, slotAllowed, type SlotPick } from "@/lib/report-range";
import { notify, requireMember, assignmentNotes } from "@/lib/session";
import { cleanUrl } from "@/lib/urls";
import { announce } from "@/lib/channel";
import { canUploadReport } from "@/lib/perms";
import { EDIT_ERRORS, editError, sameText } from "@/lib/edit-core";

const nameOf = async (id: string | null | undefined) => (id ? ((await createAdminClient().from("profiles").select("name").eq("id", id).maybeSingle()).data?.name as string | undefined) ?? null : null);

async function teamFor(accountId: string) {
  const supabase = await createClient();
  const { data } = await supabase.from("accounts").select("id, business, cs_id, lead_id, report_due_day, backend:account_backend(user_id)").eq("id", accountId).maybeSingle();
  return data as { id: string; business: string; cs_id: string | null; lead_id: string | null; report_due_day: number; backend: { user_id: string }[] } | null;
}

async function logChange(accountId: string, area: string, text: string, from = "", to = "") {
  const supabase = await createClient();
  const me = await getProfile();
  await supabase.from("change_log").insert({ account_id: accountId, by: me?.id, area, text, from_value: from, to_value: to });
}

// how a status reads in the change log: the AI chatbot in its three words, every other item as before
const logLabel = (key: string, st: string) => (key === "chatbot" ? checkLabel(key, st as CheckStatus) : CHECK_STATUS[st as CheckStatus]?.label ?? st);
const isCheckStatus = (v: unknown): v is CheckStatus => typeof v === "string" && (CHECK_ORDER as string[]).includes(v);

export async function setChecklistStatus(accountId: string, itemKey: string, status: CheckStatus) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  if (!isCheckStatus(status)) throw new Error("Unknown status");
  const { data: cur } = await supabase.from("checklist_items").select("status").eq("account_id", accountId).eq("item_key", itemKey).maybeSingle();
  const { error } = await supabase.from("checklist_items").upsert({ account_id: accountId, item_key: itemKey, status, updated_by: me.id, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  const from = cur ? logLabel(itemKey, cur.status) : "";
  if ((!cur || cur.status !== status) && from !== logLabel(itemKey, status)) await logChange(accountId, "Access", itemLabel(itemKey), from, logLabel(itemKey, status));
  revalidatePath(`/accounts/${accountId}`);
}

/**
 * The AI chatbot switch: Implemented / Requested / Not yet, kept in the checklist item "chatbot" (chatbotStore).
 * Same people as the rest of the checklist: Sales never, and the database's checklist rules decide the rest.
 */
export async function setChatbotStatus(accountId: string, choice: ChatbotState): Promise<{ ok: true; state: ChatbotState } | { ok: false; error: string }> {
  const me = await getProfile();
  if (!me || me.role === "sales") return { ok: false, error: "You can't change the AI chatbot status on this client." };
  if (!isChatbotState(choice)) return { ok: false, error: "Unknown status." };
  try {
    return { ok: true, state: await saveChatbot(accountId, me.id, choice) };
  } catch {
    return { ok: false, error: "The AI chatbot status wasn't saved. Check your connection and try again." };
  }
}

async function saveChatbot(accountId: string, meId: string, choice: ChatbotState, extra: { note?: string; external_link?: string } = {}) {
  const supabase = await createClient();
  const [{ data: acc }, { data: cur }] = await Promise.all([
    supabase.from("accounts").select("services").eq("id", accountId).maybeSingle(),
    supabase.from("checklist_items").select("status, note").eq("account_id", accountId).eq("item_key", "chatbot").maybeSingle(),
  ]);
  if (!acc) throw new Error("Not allowed");
  const before = chatbotState(cur?.status as CheckStatus | undefined);
  // choosing the state it already has keeps the stored value (so "pending" and "none" are never swapped needlessly)
  const status = before === choice && cur ? (cur.status as CheckStatus) : chatbotStore(choice, (acc.services as string[]) ?? []);
  const { data: saved, error } = await supabase
    .from("checklist_items")
    .upsert({ account_id: accountId, item_key: "chatbot", status, ...extra, updated_by: meId, updated_at: new Date().toISOString() })
    .select("status");
  if (error || !saved?.length) throw new Error("Not saved");
  if (before !== choice) await logChange(accountId, "Access", itemLabel("chatbot"), checkLabel("chatbot", (cur?.status ?? "none") as CheckStatus), checkLabel("chatbot", status));
  if (cur && extra.note !== undefined && (cur.note ?? "") !== extra.note) await logChange(accountId, "Access", `${itemLabel("chatbot")} note`, cur.note ?? "", extra.note);
  revalidatePath(`/accounts/${accountId}`);
  return choice;
}

export async function saveChecklistItem(accountId: string, itemKey: string, formData: FormData) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  const raw = String(formData.get("status"));
  const note = String(formData.get("note") ?? "");
  const external_link = cleanUrl(String(formData.get("external_link") ?? ""), "Link");
  if (itemKey === "chatbot") {
    // the edit window offers the same three choices as the switch
    if (!isChatbotState(raw)) throw new Error("Unknown status");
    await saveChatbot(accountId, me.id, raw, { note, external_link });
    return;
  }
  if (!isCheckStatus(raw)) throw new Error("Unknown status");
  const status = raw;
  const { data: cur } = await supabase.from("checklist_items").select("status, note, external_link").eq("account_id", accountId).eq("item_key", itemKey).maybeSingle();
  const { error } = await supabase.from("checklist_items").upsert({ account_id: accountId, item_key: itemKey, status, note, external_link, updated_by: me.id, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  const lbl = itemLabel(itemKey);
  if (cur && cur.status !== status) await logChange(accountId, "Access", lbl, CHECK_STATUS[cur.status as CheckStatus].label, CHECK_STATUS[status].label);
  if (cur && cur.note !== note) await logChange(accountId, "Access", `${lbl} note`, cur.note, note);

  // logins are saved in the vault (app/(app)/logins/actions.ts), not here
  revalidatePath(`/accounts/${accountId}`);
}

export type NoteResult = { ok: true; notified: string[]; at: number } | { ok: false; error: string; at: number };

/** The team note and request box (useActionState): says who was actually notified, or why it failed. */
export async function postNote(accountId: string, _prev: NoteResult | null, formData: FormData): Promise<NoteResult> {
  try {
    return { ok: true, notified: await saveNote(accountId, formData), at: Date.now() };
  } catch (e) {
    return { ok: false, error: (e as Error).message || "The note could not be saved. Try again.", at: Date.now() };
  }
}

/** A plain form post (no result shown). */
export async function addNote(accountId: string, formData: FormData) {
  await saveNote(accountId, formData);
}

/** The client's team and everyone, with whether each can open the client: what tags and notices are read against. */
async function tagContext(accountId: string) {
  const admin = createAdminClient();
  const [{ data: acc }, { data: people }] = await Promise.all([
    admin.from("accounts").select("business, cs_id, lead_id, sales_id, backend:account_backend(user_id)").eq("id", accountId).maybeSingle(),
    admin.from("profiles").select("id, name, username, role, active"),
  ]);
  if (!acc) return null;
  const team = acc as unknown as { business: string; cs_id: string | null; lead_id: string | null; sales_id: string | null; backend: { user_id: string }[] };
  const list: TagPerson[] = ((people ?? []) as { id: string; name: string; username: string | null; role: string; active: boolean }[]).map((p) => ({ ...p, canSee: canSeeAccount(p, team) }));
  return { team, list, byId: new Map(list.map((p) => [p.id, p])) };
}

const FILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Saves a note or request (with its files) and notifies the assignee, the people tagged and, for a request to a backend person, the client's team lead. Returns the names notified. */
async function saveNote(accountId: string, formData: FormData): Promise<string[]> {
  const supabase = await createClient();
  const me = await requireMember();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  const body = String(formData.get("body") ?? "").trim();
  if (!body) throw new Error("Write something first.");
  const kind = formData.get("kind") === "request" ? "request" : "note";
  const assignee = String(formData.get("assignee") ?? "") || null;
  const due_on = String(formData.get("due_on") ?? "") || null;
  const is_private = formData.get("is_private") === "1";
  const files = [...new Set(formData.getAll("file_id").map(String))];
  if (files.length > 5) throw new Error("Up to 5 files per message.");
  if (files.some((f) => !FILE_ID.test(f))) throw new Error("A file wasn't ready. Remove it and add it again.");
  // the note and its files in one go: if a file can't be attached, the note isn't saved either (and stays in the box)
  const { data: saved, error } = await supabase.rpc("note_post", {
    p_account: accountId, p_body: body, p_kind: kind, p_assignee: kind === "request" ? assignee : null,
    p_due: kind === "request" ? due_on : null, p_private: is_private, p_files: files,
  });
  if (error) {
    if (error.message.includes("same_message")) throw new Error("You posted the same message a moment ago. Change the text, or wait a few seconds and post again. Your files are still here.");
    if (error.message.includes("files_missing")) throw new Error("A file wasn't ready or was already posted. Remove it and add it again.");
    if (error.message.includes("Up to 5")) throw new Error("Up to 5 files per message.");
    if (error.code === "42501") throw new Error("You can't post on this client.");
    throw new Error("The note could not be saved. Try again.");
  }
  revalidatePath(`/accounts/${accountId}`);
  // The database skips an identical note from the same person on this account within 10 seconds (a double
  // click or a slow connection resending). Then the first copy stands, its files are not attached twice, and
  // nobody is notified twice.
  if (!saved || is_private) return [];
  // Who hears about it: the request's assignee, the client's team lead when the assignee is a backend person, and
  // anyone @tagged who can open the client (mentions-core decides, with the same matching the browser used). The
  // note's text and its files' names are not sent.
  const ctx = await tagContext(accountId);
  if (!ctx) return [];
  const { team, list, byId } = ctx;
  const a = assignee ? byId.get(assignee) : undefined;
  const tags = readTags(body, list, me.id);
  const leadId = leadToTell({ kind, isPrivate: is_private, meId: me.id, assignee: a, lead: team.lead_id ? byId.get(team.lead_id) : null, tagged: tagRecipients(tags) });
  const notices = planNoteNotices({
    me, accountId, business: team.business, kind, isPrivate: is_private,
    assignee: a && a.active && a.canSee ? a.id : null, due: due_on ? fmtDate(due_on) : null,
    tags, lead: leadId && a ? { id: leadId, assigneeName: a.name } : null, files: files.length,
  });
  await notify(notices);
  // the shared channel hears who asked whom, never the text or the files; private notes and requests are never posted
  if (kind === "request") announce({ kind: "request_sent", who: me.name, business: team.business, to: a?.name ?? null }, accountId);
  return notices.map((n) => byId.get(n.user_id)?.name ?? "someone");
}

export type EditResult = { ok: true; changed: boolean; notified: string[]; at: number } | { ok: false; error: string; at: number };

/**
 * Edits the text of the signed-in person's own note, request or private note (note_edit decides, in one
 * transaction). `from` is the text they started from. Saving unchanged text does nothing; the same save sent again
 * succeeds quietly. Only people the new text newly tags are told (toldBefore, mentions-core); never the text, and
 * nothing goes to the shared channel.
 */
export async function editNote(accountId: string, noteId: string, _prev: EditResult | null, formData: FormData): Promise<EditResult> {
  const at = Date.now();
  let me;
  try {
    me = await requireMember();
  } catch {
    return { ok: false, error: "Your session has ended. Sign in again.", at };
  }
  // trimmed like a posted note, so a space or an empty line added at the end is not an edit
  const body = String(formData.get("body") ?? "").trim();
  const from = String(formData.get("from") ?? "");
  if (!body) return { ok: false, error: EDIT_ERRORS[2][1], at };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("note_edit", { p_note: noteId, p_from: from, p_body: body });
  let saved = false;
  if (error) {
    const known = editError(error.message);
    // changed in another tab, or finished by someone: refresh the page so Cancel shows the newest note (the open
    // box keeps what was typed)
    if (known?.refresh) revalidatePath(`/accounts/${accountId}`);
    if (known) return { ok: false, error: known.text, at };
    if (error.code === "42501") return { ok: false, error: "Only the person who wrote this can edit it, on a client they can still open.", at };
    // the database may have saved it and only its reply was lost: look before saying it failed
    const { data: now } = await supabase.from("notes").select("body").eq("id", noteId).maybeSingle();
    if (now?.body == null || !sameText(now.body, body)) return { ok: false, error: "It wasn't saved. Try again.", at };
    saved = true;
  } else {
    saved = (data as { status?: string } | null)?.status === "saved";
  }
  revalidatePath(`/accounts/${accountId}`);
  if (!saved) return { ok: true, changed: false, notified: [], at };
  // who hears about it: only people the new text tags who were not told about this note before
  const admin = createAdminClient();
  const [{ data: note }, { data: versions }, ctx] = await Promise.all([
    admin.from("notes").select("author, kind, assignee, is_private").eq("id", noteId).maybeSingle(),
    admin.from("note_versions").select("body").eq("note_id", noteId).order("replaced_at").order("id"),
    tagContext(accountId),
  ]);
  if (!note || note.is_private || !ctx) return { ok: true, changed: true, notified: [], at };
  const kind = note.kind as "note" | "request";
  const told = toldBefore({
    authorId: note.author, kind, assignee: note.assignee ? ctx.byId.get(note.assignee) : null,
    lead: ctx.team.lead_id ? ctx.byId.get(ctx.team.lead_id) : null, earlier: (versions ?? []).map((v) => v.body as string), people: ctx.list,
  });
  const notices = planEditNotices({ me, accountId, business: ctx.team.business, kind, isPrivate: false, tags: readTags(body, ctx.list, me.id), told });
  await notify(notices);
  return { ok: true, changed: true, notified: notices.map((n) => ctx.byId.get(n.user_id)?.name ?? "someone"), at };
}

/** Earlier versions of a note: the database shows them only to its author, and to admins for a team note. */
export async function noteVersions(noteId: string): Promise<{ ok: true; versions: { body: string; written_at: string; replaced_at: string; by: string | null }[] } | { ok: false; error: string }> {
  try {
    await requireMember();
  } catch {
    return { ok: false, error: "Your session has ended. Sign in again." };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.from("note_versions").select("body, written_at, replaced_at, by:profiles!note_versions_replaced_by_fkey(name)").eq("note_id", noteId).order("replaced_at", { ascending: false }).order("id", { ascending: false });
  if (error) return { ok: false, error: "The earlier versions couldn't be loaded. Try again." };
  return { ok: true, versions: (data ?? []).map((v) => ({ body: v.body as string, written_at: v.written_at as string, replaced_at: v.replaced_at as string, by: (v.by as unknown as { name: string } | null)?.name ?? null })) };
}

export async function setRequestDone(accountId: string, noteId: string, done: boolean) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  const { data: note } = await supabase.from("notes").select("author, kind, status, is_private").eq("id", noteId).eq("account_id", accountId).maybeSingle();
  const { error } = await supabase.from("notes").update({ status: done ? "done" : "open", done_at: done ? new Date().toISOString() : null }).eq("id", noteId);
  if (error) throw new Error(error.message);
  if (done && note?.kind === "request" && note.status !== "done" && note.author !== me.id) {
    const team = await teamFor(accountId);
    await notify({ user_id: note.author, type: "request_done", text: `${me.name} marked your request on ${team?.business ?? "an account"} as done`, account_id: accountId });
  }
  if (done && note?.kind === "request" && note.status !== "done" && !note.is_private) {
    const team = await teamFor(accountId);
    if (team) announce({ kind: "request_done", who: me.name, business: team.business, author: await nameOf(note.author) }, accountId);
  }
  revalidatePath(`/accounts/${accountId}`);
}

export async function togglePin(accountId: string, noteId: string, pinned: boolean) {
  const supabase = await createClient();
  await supabase.from("notes").update({ pinned }).eq("id", noteId);
  revalidatePath(`/accounts/${accountId}`);
}

export async function setStatus(accountId: string, status: string) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  const { data: cur } = await supabase.from("accounts").select("status").eq("id", accountId).single();
  const { error } = await supabase.from("accounts").update({ status }).eq("id", accountId);
  if (error) throw new Error(error.message);
  if (cur && cur.status !== status) {
    await logChange(accountId, "Status", "Status changed", cur.status, status);
    const team = await teamFor(accountId);
    // changes to or from "Past due" are billing events and are not posted (see channel-core)
    if (team) announce({ kind: "status_changed", who: me.name, business: team.business, from: cur.status, to: status }, accountId);
  }
  revalidatePath(`/accounts/${accountId}`);
}

export async function decideApproval(accountId: string, approve: boolean, reason = "") {
  const supabase = await createClient();
  const me = await requireMember();
  if (!me || me.role !== "admin") throw new Error("Admins only");
  const { data: a } = await supabase.from("accounts").select("business, approval_requested_by").eq("id", accountId).single();
  const { error } = await supabase.from("accounts").update({ approval: approve ? "approved" : "rejected", approval_decided_by: me.id, approval_decided_at: new Date().toISOString(), approval_reason: approve ? null : reason }).eq("id", accountId);
  if (error) throw new Error(error.message);
  await logChange(accountId, "Approval", approve ? "Approved" : "Rejected", "", approve ? "" : reason);
  if (a) announce({ kind: approve ? "account_approved" : "account_rejected", who: me.name, business: a.business }, accountId); // never the reason
  if (a?.approval_requested_by && a.approval_requested_by !== me.id) await notify({ user_id: a.approval_requested_by, type: "approval", text: `${me.name} ${approve ? "approved" : "rejected"} ${a.business}${reason ? `: ${reason}` : ""}`, account_id: accountId });
  revalidatePath(`/accounts/${accountId}`);
  revalidatePath("/dashboard");
}

/** Resubmit a rejected account: only the person who asked for approval, or an admin. */
export async function resubmit(accountId: string) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me) throw new Error("Not signed in");
  const { data: a } = await supabase.from("accounts").select("business, approval, approval_requested_by").eq("id", accountId).maybeSingle();
  if (!a || a.approval !== "rejected") throw new Error("Only a rejected account can be resubmitted");
  if (me.role !== "admin" && a.approval_requested_by !== me.id) throw new Error("Only the person who asked for approval can resubmit");
  const { error } = await supabase.from("accounts").update({ approval: "pending", approval_requested_at: new Date().toISOString(), approval_reason: null }).eq("id", accountId);
  if (error) throw new Error(error.message);
  await logChange(accountId, "Approval", "Resubmitted for approval");
  const { data: admins } = await createAdminClient().from("profiles").select("id").eq("role", "admin").eq("active", true);
  await notify((admins ?? []).filter((ad) => ad.id !== me.id).map((ad) => ({ user_id: ad.id, type: "approval", text: `${me.name} resubmitted ${a.business}, awaiting your approval`, account_id: accountId })));
  revalidatePath(`/accounts/${accountId}`);
}

export async function saveTeam(accountId: string, formData: FormData) {
  const supabase = await createClient();
  const me = await requireMember();
  if (!me || !["admin", "lead"].includes(me.role)) throw new Error("Admins and team leads only");
  const cs_id = String(formData.get("cs_id") ?? "") || null;
  const lead_id = String(formData.get("lead_id") ?? "") || null;
  const sales_id = String(formData.get("sales_id") ?? "") || null;
  const rows: { user_id: string; specialty: string }[] = [];
  formData.getAll("backend_user").forEach((u, i) => {
    const sp = String(formData.getAll("backend_specialty")[i] ?? "SEO");
    if (u && !rows.some((r) => r.user_id === u && r.specialty === sp)) rows.push({ user_id: String(u), specialty: sp });
  });
  const { data: before } = await supabase.from("accounts").select("business, cs_id, lead_id, sales_id, backend:account_backend(user_id, specialty)").eq("id", accountId).single();
  const { error } = await supabase.from("accounts").update({ cs_id, lead_id, sales_id }).eq("id", accountId);
  if (error) throw new Error(error.message);
  await supabase.from("account_backend").delete().eq("account_id", accountId);
  if (rows.length) {
    const { error: e2 } = await supabase.from("account_backend").insert(rows.map((r) => ({ ...r, account_id: accountId })));
    if (e2) throw new Error(e2.message);
  }
  await logChange(accountId, "Team", "Team updated", "", rows.length ? `${rows.length} backend assignment${rows.length === 1 ? "" : "s"}` : "no backend");
  const oldBackend = (before?.backend as unknown as { user_id: string; specialty: string }[] | undefined) ?? [];
  const business = before?.business ?? "an account";
  const sig = (l: { user_id: string; specialty: string }[]) => l.map((r) => `${r.user_id}/${r.specialty}`).sort().join(",");
  if (sig(oldBackend) !== sig(rows)) {
    const { data: ppl } = rows.length ? await createAdminClient().from("profiles").select("id, name").in("id", rows.map((r) => r.user_id)) : { data: [] };
    const nm = new Map((ppl ?? []).map((p) => [p.id as string, p.name as string]));
    announce({ kind: "team_changed", who: me.name, business, backend: rows.map((r) => `${nm.get(r.user_id) ?? "someone"} (${r.specialty})`) }, accountId);
  }
  await notify(
    assignmentNotes(me, business, accountId, {
      cs: cs_id !== before?.cs_id ? cs_id : null,
      lead: lead_id !== before?.lead_id ? lead_id : null,
      sales: sales_id !== before?.sales_id ? sales_id : null,
      backend: rows.filter((r) => !oldBackend.some((o) => o.user_id === r.user_id && o.specialty === r.specialty)),
    }),
  );
  revalidatePath(`/accounts/${accountId}`);
}

export async function markPaid(accountId: string, formData: FormData) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || !["admin", "cs"].includes(me.role)) throw new Error("Not allowed");
  const month = String(formData.get("month")) + "-01";
  const amount = Number(formData.get("amount") ?? 0);
  const { error } = await supabase.from("payments").upsert({ account_id: accountId, month, amount, collected_by: me.id, collected_on: String(formData.get("collected_on") ?? "") || businessToday(), note: String(formData.get("note") ?? "") || null });
  if (error) throw new Error(error.message);
  revalidatePath(`/accounts/${accountId}`);
}

export async function saveBilling(accountId: string, formData: FormData) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || !["admin", "cs"].includes(me.role)) throw new Error("Not allowed");
  const { error } = await supabase.from("billing").upsert({
    account_id: accountId, mrr: Number(formData.get("mrr") ?? 0), billing_day: Number(formData.get("billing_day") ?? 1),
    method: String(formData.get("method") ?? "Card"), started_on: String(formData.get("started_on") ?? "") || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/accounts/${accountId}`);
}

export async function addUpsell(accountId: string, formData: FormData) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || !["admin", "cs"].includes(me.role)) throw new Error("Not allowed");
  const { error } = await supabase.from("upsells").insert({
    account_id: accountId, name: String(formData.get("name")), amount: Number(formData.get("amount") ?? 0),
    recurring: formData.get("recurring") === "1", sold_on: String(formData.get("sold_on") ?? "") || businessToday(), sold_by: me.id,
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/accounts/${accountId}`);
}

// Report PDFs go straight from the browser to storage (no size limit from the app server): the server checks
// permission and hands out a one-time upload ticket for a NEW path, the browser uploads, then the server checks the
// file really is a PDF and the database switches the month to it (report_put). The month's old file is removed
// only after that, so a failed, refused or cancelled replacement leaves the old report working.
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// a path this code hands out: <client>/<YYYY-MM>-<random>.pdf (older uploads used <client>/<YYYY-MM>.pdf)
const newReportPath = (accountId: string, month: string, path: string) => new RegExp(`^${accountId}/${month}-${UUID}\\.pdf$`).test(path);

export type ReportResult = { ok: true } | { ok: false; error: string };
const CHANGED = "Someone else changed this month's report a moment ago. Close this, check the list, and try again if you still need to.";

async function reportUploader(accountId: string, month: string) {
  const me = await requireMember();
  if (!MONTH_RE.test(month)) throw new Error("Pick the month the report covers.");
  const team = await teamFor(accountId);
  if (!team) throw new Error("Account not found.");
  if (!canUploadReport(me, team)) throw new Error("Only admins, team leads and the client's backend team upload reports.");
  return { me, team };
}

/** Removes report files this code uploaded that no row uses, a day after they were left (a closed tab mid-upload). */
async function tidyReportFolder(accountId: string) {
  try {
    const admin = createAdminClient();
    const { data: files } = await admin.storage.from("reports").list(accountId, { limit: 200 });
    const old = (files ?? []).filter((f) => new RegExp(`^\\d{4}-\\d{2}-${UUID}\\.pdf$`).test(f.name) && f.created_at && Date.now() - Date.parse(f.created_at) > 86400000).map((f) => `${accountId}/${f.name}`);
    if (!old.length) return;
    const { data: used } = await admin.from("reports").select("file_path").in("file_path", old);
    const keep = new Set((used ?? []).map((r) => r.file_path as string));
    const drop = old.filter((p) => !keep.has(p));
    if (drop.length) await admin.storage.from("reports").remove(drop);
  } catch {
    // tidying never gets in the way
  }
}

export async function startReportUpload(accountId: string, month: string): Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }> {
  try {
    await reportUploader(accountId, month);
    const path = `${accountId}/${month}-${crypto.randomUUID()}.pdf`;
    const { data, error } = await createAdminClient().storage.from("reports").createSignedUploadUrl(path);
    if (error || !data) return { ok: false, error: "The upload couldn't start. Try again." };
    after(() => tidyReportFolder(accountId));
    return { ok: true, path: data.path, token: data.token };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Removes a report file only when a lookup confirms that no report row points at it. If the lookup itself fails,
 * the file stays (the tidy-up takes an unused one later): a live report's file is never removed on a guess.
 */
async function removeIfUnused(path: string): Promise<void> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.from("reports").select("id").eq("file_path", path).limit(1);
    if (error || !data || data.length) return;
    await admin.storage.from("reports").remove([path]);
  } catch {
    // left for the tidy-up
  }
}

/** The file this month's report row points at (null: no report), or undefined when the lookup failed. */
async function monthFile(accountId: string, month: string): Promise<string | null | undefined> {
  try {
    const { data, error } = await createAdminClient().from("reports").select("file_path").eq("account_id", accountId).eq("month", `${month}-01`).maybeSingle();
    if (error) return undefined;
    return (data?.file_path as string | undefined) ?? null;
  } catch {
    return undefined;
  }
}

/** The browser's upload failed or was cancelled: remove what it may have left (never a file a report row uses). */
export async function cancelReportUpload(accountId: string, month: string, path: string): Promise<void> {
  try {
    await reportUploader(accountId, month);
    if (!newReportPath(accountId, month, path)) return;
    await removeIfUnused(path);
  } catch {
    // nothing to undo
  }
}

/** The report list and the dashboard show the month as it now is. */
const refreshReports = (accountId: string) => {
  revalidatePath(`/accounts/${accountId}`);
  revalidatePath("/dashboard");
};

/** The report in a slot as the database has it now (null: none), or undefined when the lookup failed. */
async function slotRow(accountId: string, month: string) {
  try {
    const { data, error } = await createAdminClient().from("reports").select("month, file_path, period_start, period_end").eq("account_id", accountId).eq("month", `${month}-01`).maybeSingle();
    if (error) return undefined;
    return (data as { month: string; file_path: string; period_start: string | null; period_end: string | null } | null) ?? null;
  } catch {
    return undefined;
  }
}

/** The client's slots that have a report (YYYY-MM). */
async function takenSlots(accountId: string): Promise<Set<string> | null> {
  const { data, error } = await createAdminClient().from("reports").select("month").eq("account_id", accountId);
  if (error) return null;
  return new Set((data ?? []).map((r) => String(r.month).slice(0, 7)));
}

/**
 * Why these dates can't be saved into this slot (null: they can). The slot must be the due date the dates count for,
 * or the one before or after it. `own` is the slot the report itself is in now (a replace or a correction), which
 * counts as free.
 */
async function checkSlot(accountId: string, reportDay: number, month: string, from: string, to: string, own: string | null): Promise<string | null> {
  const problem = rangeProblem(from, to, businessToday());
  if (problem) return problem;
  const [taken, countingFrom] = await Promise.all([takenSlots(accountId), getCountingFrom()]);
  if (!taken) return "The report wasn't saved. Try again.";
  const pick: SlotPick = pickSlot(to, reportDay, countingFrom, (s) => s !== own && taken.has(s));
  if (!slotAllowed(month, pick)) return `These dates count for the report due ${dayLabel(pick.due)}. Pick that due date, or the one just before or after it.`;
  return null;
}

/** The person-facing words for the database's refusals about dates (null: not one of them). */
function rangeError(msg: string): string | null {
  if (msg.includes("report_changed")) return CHANGED;
  if (msg.includes("slot_taken")) return "That due date already has a report. Pick another due date, or replace or delete that report first.";
  if (msg.includes("bad_slot")) return "Those dates don't count for that due date. Check the dates and the due date.";
  if (msg.includes("bad_range")) return "Check the dates: From on or before To, To not after today, at most 92 days.";
  return null;
}

const UNSURE = "The answer didn't come back, so it isn't clear whether the new file was saved. Close this window and check the list before trying again.";

/**
 * The upload is in storage: check it is a PDF, then switch the month to it. `expect` is the file the person saw for
 * that month (null: none), so a report someone else uploaded or deleted meanwhile is never overwritten by surprise.
 * The same call sent again (a retry, or a reply that got lost) succeeds without a second Timeline line, bell or
 * channel post, and never removes the file.
 */
export async function finishReportUpload(accountId: string, month: string, path: string, fileName: string, expect: string | null, from: string, to: string): Promise<ReportResult> {
  let me, team;
  try {
    ({ me, team } = await reportUploader(accountId, month));
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  if (!newReportPath(accountId, month, path)) return { ok: false, error: "The upload couldn't be found. Try again." };
  // the dates, and the due date they count for, are worked out again here
  const slotError = await checkSlot(accountId, team.report_due_day, month, from, to, expect ? month : null);
  if (slotError) {
    await removeIfUnused(path);
    return { ok: false, error: slotError };
  }
  // already done (this exact call went through before): nothing more to do, and nothing to remove
  const before = await monthFile(accountId, month);
  if (before === path) {
    refreshReports(accountId);
    return { ok: true };
  }
  if (before === undefined) return { ok: false, error: UNSURE };
  const admin = createAdminClient();
  // the file must start with %PDF-
  let head: string | null = null;
  try {
    const { data: signed } = await admin.storage.from("reports").createSignedUrl(path, 60);
    if (signed) {
      const r = await fetch(signed.signedUrl, { headers: { Range: "bytes=0-4" }, cache: "no-store" });
      if (r.ok || r.status === 206) head = await r.text();
    }
  } catch {
    head = null;
  }
  if (head === null) {
    await removeIfUnused(path);
    return { ok: false, error: "The file couldn't be checked, so nothing changed. Try again." };
  }
  if (!head.startsWith("%PDF-")) {
    await removeIfUnused(path); // only the new upload, and only if nothing uses it: the current report is untouched
    return { ok: false, error: "That file is not a PDF. The current report, if there is one, is unchanged." };
  }
  const supabase = await createClient();
  const name = fileName.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || `${month}.pdf`;
  const { data, error } = await supabase.rpc("report_put_range", { p_account: accountId, p_month: `${month}-01`, p_start: from, p_end: to, p_path: path, p_name: name, p_expect: expect });
  let old: string | null = null;
  if (error) {
    // The database may have saved it and only the reply was lost: look before touching anything.
    const now = await monthFile(accountId, month);
    if (now === undefined) return { ok: false, error: UNSURE }; // the file stays; the tidy-up removes it if unused
    if (now !== path) {
      await removeIfUnused(path);
      return { ok: false, error: rangeError(error.message) ?? "The report wasn't saved. Try again." };
    }
    // saved by this call: carry on; the month's previous file goes only if nothing uses it
    old = before;
  } else {
    const answer = (data ?? {}) as { status?: string; old?: string | null };
    if (answer.status === "repeat") {
      // the same call twice at once: the other copy tells people
      refreshReports(accountId);
      return { ok: true };
    }
    old = answer.old ?? null;
  }
  if (old) await removeIfUnused(old);
  const replaced = !!expect;
  const label = reportName({ month, period_start: from, period_end: to });
  if (team.cs_id && team.cs_id !== me.id) await notify({ user_id: team.cs_id, type: "report", text: `${me.name} ${replaced ? "replaced" : "uploaded"} the ${label} report for ${team.business}`, account_id: accountId });
  announce({ kind: replaced ? "report_replaced" : "report_uploaded", who: me.name, business: team.business, month, name: label }, accountId);
  refreshReports(accountId);
  return { ok: true };
}

/** Deletes a month's report (the row first, then the file). `expect` is the file the person saw. */
export async function deleteReport(accountId: string, month: string, expect: string): Promise<ReportResult> {
  let me, team;
  try {
    ({ me, team } = await reportUploader(accountId, month));
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const supabase = await createClient();
  const seen = await slotRow(accountId, month);
  const { data: path, error } = await supabase.rpc("report_delete", { p_account: accountId, p_month: `${month}-01`, p_expect: expect });
  if (error) return { ok: false, error: error.message.includes("report_changed") ? CHANGED : "The report wasn't deleted. Try again." };
  if (typeof path === "string" && path) await removeIfUnused(path);
  const label = reportName(seen && seen.file_path === expect ? seen : { month });
  if (team.cs_id && team.cs_id !== me.id) await notify({ user_id: team.cs_id, type: "report", text: `${me.name} deleted the ${label} report for ${team.business}`, account_id: accountId });
  announce({ kind: "report_deleted", who: me.name, business: team.business, month, name: label }, accountId);
  revalidatePath(`/accounts/${accountId}`);
  revalidatePath("/dashboard");
  return { ok: true };
}

/**
 * Corrects a report's dates (and so, possibly, the due date it counts for) without uploading it again. The report
 * is named by the slot, file and dates the person saw, so a report changed meanwhile is refused; it never moves
 * onto a due date that already has a report. The Timeline says "Report dates changed"; nobody is messaged.
 */
export async function setReportDates(accountId: string, month: string, expect: string, seenFrom: string | null, seenTo: string | null, from: string, to: string, newMonth: string): Promise<ReportResult> {
  let team;
  try {
    ({ team } = await reportUploader(accountId, month));
    if (!MONTH_RE.test(newMonth)) throw new Error("Pick the due date the report counts for.");
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const slotError = await checkSlot(accountId, team.report_due_day, newMonth, from, to, month);
  if (slotError) return { ok: false, error: slotError };
  const supabase = await createClient();
  const { error } = await supabase.rpc("report_set_dates", {
    p_account: accountId, p_month: `${month}-01`, p_expect: expect, p_expect_start: seenFrom, p_expect_end: seenTo, p_start: from, p_end: to, p_new_month: `${newMonth}-01`,
  });
  if (error) {
    // the reply may have been lost after the save: look before saying it failed
    const now = await slotRow(accountId, newMonth);
    if (now && now.file_path === expect && now.period_start === from && now.period_end === to) {
      refreshReports(accountId);
      return { ok: true };
    }
    return { ok: false, error: rangeError(error.message) ?? "The dates weren't saved. Try again." };
  }
  refreshReports(accountId);
  return { ok: true };
}

export async function reportUrl(path: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.storage.from("reports").createSignedUrl(path, 300);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}
