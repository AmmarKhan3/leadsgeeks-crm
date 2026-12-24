"use server";
import { revalidatePath } from "next/cache";
import { createClient, getProfile } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { CHECK_ORDER, CHECK_STATUS, chatbotState, chatbotStore, checkLabel, isChatbotState, itemLabel, type ChatbotState, type CheckStatus } from "@/lib/constants";
import { canSeeAccount, planNoteNotices, readTags, type TagPerson } from "@/lib/mentions-core";
import { fmtDate } from "@/lib/format";
import { notify, requireMember, assignmentNotes } from "@/lib/session";
import { cleanUrl } from "@/lib/urls";
import { announce } from "@/lib/channel";

const nameOf = async (id: string | null | undefined) => (id ? ((await createAdminClient().from("profiles").select("name").eq("id", id).maybeSingle()).data?.name as string | undefined) ?? null : null);

async function teamFor(accountId: string) {
  const supabase = await createClient();
  const { data } = await supabase.from("accounts").select("id, business, cs_id, lead_id, backend:account_backend(user_id)").eq("id", accountId).maybeSingle();
  return data as { id: string; business: string; cs_id: string | null; lead_id: string | null; backend: { user_id: string }[] } | null;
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

/** Private notes (a plain form). */
export async function addNote(accountId: string, formData: FormData) {
  await saveNote(accountId, formData);
}

/** Saves a note or request and notifies the assignee and the people tagged in it. Returns the names notified. */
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
  const { data: saved, error } = await supabase.from("notes").insert({
    account_id: accountId, author: me.id, body, kind, is_private,
    assignee: kind === "request" ? assignee : null, due_on: kind === "request" ? due_on : null, status: kind === "request" ? "open" : null,
  }).select("id");
  if (error) throw new Error(error.message);
  revalidatePath(`/accounts/${accountId}`);
  // The database skips an identical note from the same person on this account within 10 seconds (a double
  // click or a slow connection resending). Then the first copy stands and nobody is notified twice.
  if (!saved?.length || is_private) return [];
  // Who hears about it: the request's assignee, and anyone @tagged who can open the client (mentions-core decides,
  // with the same matching the browser used). The note's text itself is not sent.
  const admin = createAdminClient();
  const [{ data: acc }, { data: people }] = await Promise.all([
    admin.from("accounts").select("business, cs_id, lead_id, sales_id, backend:account_backend(user_id)").eq("id", accountId).maybeSingle(),
    admin.from("profiles").select("id, name, username, role, active"),
  ]);
  if (!acc) return [];
  const team = acc as unknown as { business: string; cs_id: string | null; lead_id: string | null; sales_id: string | null; backend: { user_id: string }[] };
  const list: TagPerson[] = ((people ?? []) as { id: string; name: string; username: string | null; role: string; active: boolean }[]).map((p) => ({ ...p, canSee: canSeeAccount(p, team) }));
  const byId = new Map(list.map((p) => [p.id, p]));
  const a = assignee ? byId.get(assignee) : undefined;
  const notices = planNoteNotices({
    me, accountId, business: team.business, kind, isPrivate: is_private,
    assignee: a && a.active && a.canSee ? a.id : null, due: due_on ? fmtDate(due_on) : null,
    tags: readTags(body, list, me.id),
  });
  await notify(notices);
  // the shared channel hears who asked whom, never the text; private notes and requests are never posted
  if (kind === "request") announce({ kind: "request_sent", who: me.name, business: team.business, to: a?.name ?? null }, accountId);
  return notices.map((n) => byId.get(n.user_id)?.name ?? "someone");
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
  const { error } = await supabase.from("payments").upsert({ account_id: accountId, month, amount, collected_by: me.id, collected_on: String(formData.get("collected_on") ?? "") || new Date().toISOString().slice(0, 10), note: String(formData.get("note") ?? "") || null });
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
    recurring: formData.get("recurring") === "1", sold_on: String(formData.get("sold_on") ?? "") || new Date().toISOString().slice(0, 10), sold_by: me.id,
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/accounts/${accountId}`);
}

// Report PDFs go straight from the browser to storage (no size limit from the app server): the server checks
// permission and hands out a one-time upload ticket, the browser uploads, then the server checks the file
// really is a PDF and records it.
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

async function reportUploader(accountId: string, month: string) {
  const me = await requireMember();
  if (!["admin", "backend"].includes(me.role)) throw new Error("Only admins and the account's backend team upload reports");
  if (!MONTH_RE.test(month)) throw new Error("Pick the month the report covers");
  const team = await teamFor(accountId);
  if (!team) throw new Error("Account not found");
  if (me.role !== "admin" && !team.backend.some((b) => b.user_id === me.id)) throw new Error("Only the account's backend team uploads reports");
  return { me, team, path: `${accountId}/${month}.pdf` };
}

export async function startReportUpload(accountId: string, month: string): Promise<{ path: string; token: string }> {
  const { path } = await reportUploader(accountId, month);
  const { data, error } = await createAdminClient().storage.from("reports").createSignedUploadUrl(path, { upsert: true });
  if (error || !data) throw new Error(error?.message ?? "Could not start the upload");
  return { path: data.path, token: data.token };
}

export async function finishReportUpload(accountId: string, month: string, fileName: string) {
  const { me, team, path } = await reportUploader(accountId, month);
  const admin = createAdminClient();
  // the file must start with %PDF-
  const { data: signed } = await admin.storage.from("reports").createSignedUrl(path, 60);
  const head = signed ? await fetch(signed.signedUrl, { headers: { Range: "bytes=0-4" }, cache: "no-store" }).then((r) => (r.ok ? r.text() : ""), () => "") : "";
  if (!head.startsWith("%PDF-")) {
    await admin.storage.from("reports").remove([path]);
    throw new Error("That file is not a PDF");
  }
  const supabase = await createClient();
  const name = fileName.replace(/[\u0000-\u001f]/g, "").slice(0, 200) || `${month}.pdf`;
  const { error } = await supabase.from("reports").upsert({ account_id: accountId, month: month + "-01", file_path: path, file_name: name, uploaded_by: me.id, uploaded_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  await logChange(accountId, "Reports", `Report uploaded`, "", month);
  if (team.cs_id && team.cs_id !== me.id) await notify({ user_id: team.cs_id, type: "report", text: `${me.name} uploaded the ${month} report for ${team.business}`, account_id: accountId });
  announce({ kind: "report_uploaded", who: me.name, business: team.business, month }, accountId);
  revalidatePath(`/accounts/${accountId}`);
}

export async function reportUrl(path: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.storage.from("reports").createSignedUrl(path, 300);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}
