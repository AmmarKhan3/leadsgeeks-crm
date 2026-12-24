"use server";
import { revalidatePath } from "next/cache";
import { createClient, getProfile } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { encrypt, decrypt } from "@/lib/crypto";
import { CHECK_STATUS, itemLabel, type CheckStatus } from "@/lib/constants";
import { canOpenLogins } from "@/lib/perms";
import { findMentions } from "@/lib/notify-core";
import { fmtDate } from "@/lib/format";
import { notify, requireMember, assignmentNotes, type Notification } from "@/lib/session";
import { cleanUrl } from "@/lib/urls";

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

export async function setChecklistStatus(accountId: string, itemKey: string, status: CheckStatus) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  const { data: cur } = await supabase.from("checklist_items").select("status").eq("account_id", accountId).eq("item_key", itemKey).maybeSingle();
  const { error } = await supabase.from("checklist_items").upsert({ account_id: accountId, item_key: itemKey, status, updated_by: me.id, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  if (!cur || cur.status !== status) await logChange(accountId, "Access", itemLabel(itemKey), cur ? CHECK_STATUS[cur.status as CheckStatus].label : "", CHECK_STATUS[status].label);
  revalidatePath(`/accounts/${accountId}`);
}

export async function saveChecklistItem(accountId: string, itemKey: string, formData: FormData) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  const status = String(formData.get("status")) as CheckStatus;
  const note = String(formData.get("note") ?? "");
  const external_link = cleanUrl(String(formData.get("external_link") ?? ""), "Link");
  const { data: cur } = await supabase.from("checklist_items").select("status, note, external_link").eq("account_id", accountId).eq("item_key", itemKey).maybeSingle();
  const { error } = await supabase.from("checklist_items").upsert({ account_id: accountId, item_key: itemKey, status, note, external_link, updated_by: me.id, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  const lbl = itemLabel(itemKey);
  if (cur && cur.status !== status) await logChange(accountId, "Access", lbl, CHECK_STATUS[cur.status as CheckStatus].label, CHECK_STATUS[status].label);
  if (cur && cur.note !== note) await logChange(accountId, "Access", `${lbl} note`, cur.note, note);

  // login (vault) fields: only when the caller is on the account team
  const team = await teamFor(accountId);
  if (team && canOpenLogins(me, team) && formData.has("login_url")) {
    const login_url = cleanUrl(String(formData.get("login_url") ?? ""), "Login page");
    const username = String(formData.get("username") ?? "").trim();
    const password = String(formData.get("password") ?? "");
    const keep = formData.get("password_unchanged") === "1";
    const { data: old } = await supabase.from("checklist_logins").select("login_url, username, password_ciphertext").eq("account_id", accountId).eq("item_key", itemKey).maybeSingle();
    const has = !!(login_url || username || password || (keep && old?.password_ciphertext));
    if (!has && old) {
      await supabase.from("checklist_logins").delete().eq("account_id", accountId).eq("item_key", itemKey);
      await logChange(accountId, "Login", `${lbl} login removed`, old.login_url || old.username, "");
    } else if (has) {
      const password_ciphertext = keep && old ? old.password_ciphertext : password ? encrypt(password) : "";
      const { error: e2 } = await supabase.from("checklist_logins").upsert({ account_id: accountId, item_key: itemKey, login_url, username, password_ciphertext, updated_by: me.id, updated_at: new Date().toISOString() });
      if (e2) throw new Error(e2.message);
      if (!old) await logChange(accountId, "Login", `${lbl} login added`, "", login_url || username);
      else {
        const changed = [login_url !== old.login_url ? "URL" : "", username !== old.username ? "username" : "", !keep && password ? "password" : ""].filter(Boolean);
        if (changed.length) await logChange(accountId, "Login", `${lbl} login updated`, "", changed.join(", "));
      }
    }
  }
  revalidatePath(`/accounts/${accountId}`);
}

export type RevealResult = { url: string; username: string; password: string };

/** Decrypts a stored login for an allowed caller and writes the audit row. Never cached. */
export async function revealLogin(accountId: string, itemKey: string, action: "revealed the password" | "copied the password" | "copied the username" | "opened the login page"): Promise<RevealResult> {
  // the decrypt below uses the service role, so check active + two-step verification here explicitly as well
  const me = await requireMember();
  if (!me.active) throw new Error("Not signed in");
  const team = await teamFor(accountId);
  if (!team || !canOpenLogins(me, team)) throw new Error("Only the account team and admins can open this login");
  const admin = createAdminClient();
  const { data } = await admin.from("checklist_logins").select("login_url, username, password_ciphertext").eq("account_id", accountId).eq("item_key", itemKey).maybeSingle();
  if (!data) throw new Error("No login stored");
  await admin.from("login_reveals").insert({ account_id: accountId, item_key: itemKey, user_id: me.id, action });
  const wantsPassword = action === "revealed the password" || action === "copied the password";
  return { url: data.login_url, username: data.username, password: wantsPassword && data.password_ciphertext ? decrypt(data.password_ciphertext) : "" };
}

export async function addNote(accountId: string, formData: FormData) {
  const supabase = await createClient();
  const me = await requireMember();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  const body = String(formData.get("body") ?? "").trim();
  if (!body) return;
  const kind = formData.get("kind") === "request" ? "request" : "note";
  const assignee = String(formData.get("assignee") ?? "") || null;
  const due_on = String(formData.get("due_on") ?? "") || null;
  const is_private = formData.get("is_private") === "1";
  const { data: saved, error } = await supabase.from("notes").insert({
    account_id: accountId, author: me.id, body, kind, is_private,
    assignee: kind === "request" ? assignee : null, due_on: kind === "request" ? due_on : null, status: kind === "request" ? "open" : null,
  }).select("id");
  if (error) throw new Error(error.message);
  // The database skips an identical note from the same person on this account within 10 seconds (a double
  // click or a slow connection resending). Then the first copy stands and nobody is notified twice.
  if (!saved?.length) {
    revalidatePath(`/accounts/${accountId}`);
    return;
  }
  // Who hears about it: the request's assignee, and anyone @tagged in a team note who can see the account.
  // The note's text itself is not sent (it may hold things that should stay in the CRM).
  const team = await teamFor(accountId);
  if (team) {
    const out: Notification[] = [];
    const to = kind === "request" && assignee && assignee !== me.id ? assignee : null;
    if (to) out.push({ user_id: to, type: "request", text: `${me.name} assigned you a request on ${team.business}${due_on ? ` (due ${fmtDate(due_on)})` : ""}`, account_id: accountId });
    if (!is_private && body.includes("@")) {
      const { data: people } = await createAdminClient().from("profiles").select("id, name, username, role").eq("active", true);
      const { data: acc } = await createAdminClient().from("accounts").select("sales_id").eq("id", accountId).maybeSingle();
      const canSee = (p: { id: string; role: string }) =>
        p.role === "admin" || p.role === "lead" || p.id === team.cs_id || p.id === team.lead_id || p.id === acc?.sales_id || team.backend.some((b) => b.user_id === p.id);
      const tagged = findMentions(body, (people ?? []).filter(canSee)).filter((id) => id !== me.id && id !== to);
      tagged.forEach((user_id) => out.push({ user_id, type: "mention", text: `${me.name} mentioned you in ${kind === "request" ? "a request" : "a note"} on ${team.business}`, account_id: accountId }));
    }
    await notify(out);
  }
  revalidatePath(`/accounts/${accountId}`);
}

export async function setRequestDone(accountId: string, noteId: string, done: boolean) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  const { data: note } = await supabase.from("notes").select("author, kind, status").eq("id", noteId).eq("account_id", accountId).maybeSingle();
  const { error } = await supabase.from("notes").update({ status: done ? "done" : "open", done_at: done ? new Date().toISOString() : null }).eq("id", noteId);
  if (error) throw new Error(error.message);
  if (done && note?.kind === "request" && note.status !== "done" && note.author !== me.id) {
    const team = await teamFor(accountId);
    await notify({ user_id: note.author, type: "request_done", text: `${me.name} marked your request on ${team?.business ?? "an account"} as done`, account_id: accountId });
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
  if (cur && cur.status !== status) await logChange(accountId, "Status", "Status changed", cur.status, status);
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
  revalidatePath(`/accounts/${accountId}`);
}

export async function reportUrl(path: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.storage.from("reports").createSignedUrl(path, 300);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}
