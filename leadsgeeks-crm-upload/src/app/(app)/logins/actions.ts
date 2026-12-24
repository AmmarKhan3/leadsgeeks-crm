"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { notify, requireAdmin, requireMember, type Notification } from "@/lib/session";
import { announce } from "@/lib/channel";
import { vaultDecrypt, vaultEnabled, vaultEncrypt, VAULT_OFF_MESSAGE } from "@/lib/crypto";
import { cleanUrl } from "@/lib/urls";
import { decisionText, isLoginType, requestText, type LoginType } from "@/lib/vault-core";
import { itemLabel } from "@/lib/constants";

// Server actions for the logins vault. Each one runs the database's own check (vault_* functions, as the signed-in
// person), so a screen can never open more than the rule allows. Passwords are encrypted here before they leave
// the server and decrypted here after vault_reveal() says yes; they never appear in an error, a log line, the
// change log, a notification or Slack. Results are returned as { ok, error } because thrown messages are hidden
// in production.

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const KNOWN = [
  "Not signed in",
  "Not allowed",
  "Needs approval",
  "No such login",
  "No such request",
  "Unknown action",
  "Say what you need them for",
  "Keep the reason to 200 characters",
  "You already have an open request for this client",
  "Only the client's Customer Success owner asks for its passwords",
  "Only admins decide password requests",
  "That request is already closed",
  "This password could not be opened.",
  VAULT_OFF_MESSAGE,
];

/** A message that is safe to show: one of ours, or a plain fallback. Never database details (they can hold values). */
function safe(e: unknown, fallback = "That did not work. Try again."): string {
  const m = String((e as { message?: string })?.message ?? "");
  if (m === "Needs approval") return "An admin needs to approve your request first.";
  if (m === "Not allowed") return "You can't open logins for this client.";
  if (m === "Finish two-step verification first" || m === "Admins only") return m;
  if (KNOWN.includes(m)) return m;
  if (m.includes("vault_logins_login_url_check")) return "The login page must be a web address starting with https://";
  if (m.includes("vault_logins_name_check")) return "Give the login a name (up to 120 characters).";
  if (m.includes("vault_logins_type_check")) return "Pick a login type.";
  if (m.includes("vault_logins_username_check")) return "That username is too long.";
  if (m.includes("vault_secrets_")) return "That password or note is too long.";
  if (m.startsWith("Login page must be")) return m;
  return fallback;
}

function done(accountId?: string) {
  revalidatePath("/logins", "layout");
  if (accountId) revalidatePath(`/accounts/${accountId}`);
  revalidatePath("/dashboard");
}

// ---------------------------------------------------------------- saving

export type LoginInput = {
  id?: string | null;
  accountId: string;
  name: string;
  type: LoginType;
  url: string;
  username: string;
  itemKey?: string | null;
  /** null keeps the stored password; "" removes it */
  password: string | null;
  /** null keeps the stored note; "" removes it */
  note: string | null;
};

export async function saveLogin(input: LoginInput): Promise<Result<{ id: string }>> {
  try {
    await requireMember();
    if (!vaultEnabled()) return { ok: false, error: VAULT_OFF_MESSAGE };
    if (!isLoginType(input.type)) return { ok: false, error: "Pick a login type." };
    const name = input.name.trim();
    if (!name) return { ok: false, error: "Give the login a name." };
    const url = cleanUrl(input.url, "Login page");
    if (input.password != null && input.password.length > 1000) return { ok: false, error: "That password is too long." };
    if (input.note != null && input.note.length > 4000) return { ok: false, error: "That note is too long (4,000 characters at most)." };
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("vault_save", {
      p_id: input.id ?? null,
      p_account: input.accountId,
      p_name: name,
      p_type: input.type,
      p_url: url,
      p_username: input.username.trim(),
      p_item_key: input.itemKey || null,
      p_password: input.password == null ? null : vaultEncrypt(input.password),
      p_note: input.note == null ? null : vaultEncrypt(input.note),
      p_import_key: null,
      p_item_label: input.itemKey ? itemLabel(input.itemKey) : null,
    });
    if (error) return { ok: false, error: safe(error) };
    done(input.accountId);
    return { ok: true, id: String(data) };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}

export async function deleteLogin(id: string, accountId: string): Promise<Result> {
  try {
    await requireMember();
    const supabase = await createClient();
    const { error } = await supabase.rpc("vault_delete", { p_id: id });
    if (error) return { ok: false, error: safe(error) };
    done(accountId);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}

// ---------------------------------------------------------------- opening

export type RevealAction = "revealed the password" | "copied the password" | "revealed the note" | "copied the username" | "opened the login page";

/** Asks the database (which checks the rule and records who and when), then decrypts what it returned. Never cached. */
export async function revealLogin(id: string, action: RevealAction): Promise<Result<{ url: string; username: string; secret: string }>> {
  try {
    await requireMember();
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("vault_reveal", { p_login: id, p_action: action }).single();
    if (error) return { ok: false, error: safe(error) };
    const row = data as { login_url: string; username: string; password_ciphertext: string; note_ciphertext: string };
    const secret = action === "revealed the note" ? vaultDecrypt(row.note_ciphertext) : action.endsWith("password") ? vaultDecrypt(row.password_ciphertext) : "";
    return { ok: true, url: row.login_url, username: row.username, secret };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}

// ---------------------------------------------------------------- password requests

async function activeAdmins() {
  const { data } = await createAdminClient().from("profiles").select("id").eq("role", "admin").eq("active", true);
  return (data ?? []) as { id: string }[];
}

async function businessOf(accountId: string) {
  const { data } = await createAdminClient().from("accounts").select("business").eq("id", accountId).maybeSingle();
  return (data?.business as string | undefined) ?? "a client";
}

export async function askForPasswords(accountId: string, reason: string): Promise<Result<{ id: string }>> {
  try {
    const me = await requireMember();
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("vault_request", { p_account: accountId, p_reason: reason });
    if (error) return { ok: false, error: safe(error) };
    // every active admin hears about it (Slack when they are on it, the bell always); a Slack failure changes nothing
    try {
      const business = await businessOf(accountId);
      const text = requestText(me.name, business, reason);
      await notify((await activeAdmins()).filter((a) => a.id !== me.id).map((a): Notification => ({ user_id: a.id, type: "login_request", text, account_id: accountId })));
      announce({ kind: "password_request", who: me.name, business }, accountId); // who and which client, never the reason
    } catch {
      // the request stands even if telling the admins failed
    }
    done(accountId);
    return { ok: true, id: String(data) };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}

export async function decideRequest(requestId: string, approve: boolean): Promise<Result<{ status: string; already: boolean; by?: string }>> {
  try {
    const me = await requireAdmin();
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("vault_decide", { p_request: requestId, p_approve: approve }).single();
    if (error) return { ok: false, error: safe(error) };
    const r = data as { status: string; already: boolean };
    const { data: req } = await createAdminClient()
      .from("login_requests")
      .select("account_id, requested_by, reason, decider:profiles!login_requests_decided_by_fkey(name), requester:profiles!login_requests_requested_by_fkey(name)")
      .eq("id", requestId)
      .maybeSingle();
    if (r.already) {
      done(req?.account_id as string | undefined);
      const by = (req?.decider as unknown as { name: string } | null)?.name;
      return { ok: true, status: r.status, already: true, by };
    }
    if (req) {
      try {
        const business = await businessOf(req.account_id as string);
        const text = decisionText(me.name, business, String(req.reason), approve);
        await notify({ user_id: req.requested_by as string, type: "login_decision", text, account_id: req.account_id as string });
        const requester = (req.requester as unknown as { name: string } | null)?.name ?? "Someone";
        announce({ kind: "password_decision", who: me.name, business, requester, approved: approve }, req.account_id as string);
      } catch {
        // the decision stands even if telling the person failed
      }
    }
    done(req?.account_id as string | undefined);
    return { ok: true, status: r.status, already: false };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}

/** Cancel a waiting request, or end an approval early ("I'm done"). Only the person who asked. */
export async function endRequest(requestId: string, accountId: string): Promise<Result<{ status: string }>> {
  try {
    await requireMember();
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("vault_end_request", { p_request: requestId });
    if (error) return { ok: false, error: safe(error) };
    done(accountId);
    return { ok: true, status: String(data) };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}

// ---------------------------------------------------------------- spreadsheet upload (admins)

export type ImportLogin = {
  /** made in the browser once per row of one upload, so sending the same rows again never adds them twice */
  importKey: string;
  accountId: string;
  name: string;
  type: LoginType;
  url: string;
  username: string;
  password: string;
  note: string;
};

export async function importLogins(rows: ImportLogin[]): Promise<Result<{ saved: number; failed: { importKey: string; error: string }[] }>> {
  try {
    await requireAdmin();
    if (!vaultEnabled()) return { ok: false, error: VAULT_OFF_MESSAGE };
    if (!Array.isArray(rows) || rows.length > 2000) return { ok: false, error: "Upload at most 2,000 logins at a time." };
    const supabase = await createClient();
    const failed: { importKey: string; error: string }[] = [];
    let saved = 0;
    const touched = new Set<string>();
    const one = async (r: ImportLogin) => {
      try {
        if (!/^[A-Za-z0-9-]{8,200}$/.test(r.importKey)) throw new Error("Bad row");
        if (!isLoginType(r.type)) throw new Error("Pick a login type.");
        const { error } = await supabase.rpc("vault_save", {
          p_id: null,
          p_account: r.accountId,
          p_name: (r.name || r.type).trim().slice(0, 120),
          p_type: r.type,
          p_url: cleanUrl(r.url, "Login page"),
          p_username: String(r.username ?? "").trim(),
          p_item_key: null,
          p_password: vaultEncrypt(String(r.password ?? "")),
          p_note: vaultEncrypt(String(r.note ?? "").slice(0, 4000)),
          p_import_key: r.importKey,
          p_item_label: null,
        });
        if (error) throw error;
        saved++;
        touched.add(r.accountId);
      } catch (e) {
        failed.push({ importKey: r.importKey, error: safe(e, "Could not save this row.") });
      }
    };
    // a few at a time: quick, without flooding the database
    for (let i = 0; i < rows.length; i += 8) await Promise.all(rows.slice(i, i + 8).map(one));
    revalidatePath("/logins", "layout");
    touched.forEach((id) => revalidatePath(`/accounts/${id}`));
    return { ok: true, saved, failed };
  } catch (e) {
    return { ok: false, error: safe(e) };
  }
}
