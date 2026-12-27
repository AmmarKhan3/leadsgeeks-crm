import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { itemLabel, needsLogin } from "@/lib/constants";
import type { LoginType } from "@/lib/vault-core";

// Reads for the logins vault. Everything here goes through the signed-in person's own row-level security, so it
// returns only what they may see: login names, types, pages and usernames. Passwords and notes are never read
// here; they come only from vault_reveal() (see app/(app)/logins/actions.ts).

export type VaultLogin = {
  id: string;
  /** the CRM client it belongs to, or null for an other client's login */
  account_id: string | null;
  other_client_id: string | null;
  name: string;
  type: LoginType;
  login_url: string;
  username: string;
  item_key: string | null;
  has_password: boolean;
  has_note: boolean;
  updated_at: string;
  updater: { name: string } | null;
};

export type VaultClient = {
  id: string;
  business: string;
  website: string | null;
  cs_id: string | null;
  lead_id: string | null;
  cs: { name: string } | null;
  backend: { user_id: string }[];
};

export type LoginRequest = {
  id: string;
  account_id: string;
  requested_by: string;
  reason: string;
  status: "pending" | "approved" | "declined" | "cancelled" | "ended";
  requested_at: string;
  decided_at: string | null;
  expires_at: string | null;
  ended_at: string | null;
  ended_reason: string | null;
  account: { business: string } | null;
  requester: { name: string } | null;
  decider: { name: string } | null;
};

const LOGIN_COLS = "id, account_id, other_client_id, name, type, login_url, username, item_key, has_password, has_note, updated_at, updater:profiles!vault_logins_updated_by_fkey(name)";
const REQUEST_COLS =
  "id, account_id, requested_by, reason, status, requested_at, decided_at, expires_at, ended_at, ended_reason, account:accounts(business), requester:profiles!login_requests_requested_by_fkey(name), decider:profiles!login_requests_decided_by_fkey(name)";

/** The clients whose logins the person may see (admins: all; lead/backend: their clients; CS: clients they own). */
export const vaultClients = cache(async (): Promise<VaultClient[]> => {
  const supabase = await createClient();
  const { data: ids } = await supabase.rpc("vault_account_ids");
  const list = ((ids ?? []) as unknown as (string | { vault_account_ids: string })[]).map((x) => (typeof x === "string" ? x : x.vault_account_ids));
  if (!list.length) return [];
  const out: VaultClient[] = [];
  // in slices, so a long list of ids never makes the request address too long
  for (let i = 0; i < list.length; i += 150) {
    const { data } = await supabase
      .from("accounts")
      .select("id, business, website, cs_id, lead_id, cs:profiles!accounts_cs_id_fkey(name), backend:account_backend(user_id)")
      .in("id", list.slice(i, i + 150));
    out.push(...((data ?? []) as unknown as VaultClient[]));
  }
  return out.sort((a, b) => a.business.localeCompare(b.business));
});

/** CRM clients' logins (one client's, or all the person may see). Other clients' logins: otherLogins(). */
export async function vaultLogins(accountId?: string): Promise<VaultLogin[]> {
  const supabase = await createClient();
  let q = supabase.from("vault_logins").select(LOGIN_COLS).order("name");
  q = accountId ? q.eq("account_id", accountId) : q.not("account_id", "is", null);
  const { data } = await q;
  return (data ?? []) as unknown as VaultLogin[];
}

// ---------------------------------------------------------------- other clients (not accounts)

export type OtherClient = { id: string; name: string; website: string };

/** Whether the person may see and open other clients' logins (admins, and the people an admin added). */
export const otherAccess = cache(async (role: string): Promise<boolean> => {
  if (role === "admin") return true;
  if (role !== "lead" && role !== "backend") return false;
  const supabase = await createClient();
  const { data } = await supabase.rpc("other_access");
  return data === "open";
});

/** Other clients, for people with access (row-level security returns none to anyone else). */
export const otherClients = cache(async (): Promise<OtherClient[]> => {
  const supabase = await createClient();
  const { data } = await supabase.from("other_clients").select("id, name, website").order("name");
  return (data ?? []) as OtherClient[];
});

export async function otherLogins(): Promise<VaultLogin[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("vault_logins").select(LOGIN_COLS).not("other_client_id", "is", null).order("name");
  return (data ?? []) as unknown as VaultLogin[];
}

/** The people an admin allowed to open other clients' logins (admins only; empty for anyone else). */
export async function otherOpeners(): Promise<{ user_id: string; added_at: string; person: { name: string; role: string; active: boolean } | null }[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("other_client_openers").select("user_id, added_at, person:profiles!other_client_openers_user_id_fkey(name, role, active)").order("added_at");
  return (data ?? []) as unknown as { user_id: string; added_at: string; person: { name: string; role: string; active: boolean } | null }[];
}

/** Admins: every request. Everyone else: their own. Newest first. */
export async function loginRequests(opts: { accountId?: string; mineOnly?: string; limit?: number } = {}): Promise<LoginRequest[]> {
  const supabase = await createClient();
  let q = supabase.from("login_requests").select(REQUEST_COLS).order("requested_at", { ascending: false }).limit(opts.limit ?? 200);
  if (opts.accountId) q = q.eq("account_id", opts.accountId);
  if (opts.mineOnly) q = q.eq("requested_by", opts.mineOnly);
  const { data } = await q;
  return (data ?? []) as unknown as LoginRequest[];
}

/** The server's clock, for request outcomes worked out while rendering. */
export const clockNow = () => Date.now();

export async function pendingRequestCount(): Promise<number> {
  const supabase = await createClient();
  const { count } = await supabase.from("login_requests").select("id", { count: "exact", head: true }).eq("status", "pending");
  return count ?? 0;
}

/** The state of one person's access to one client's passwords, for role cs. */
export type AskState = { kind: "none" } | { kind: "pending"; id: string } | { kind: "open"; id: string; until: string };

export function askStateFor(requests: LoginRequest[], accountId: string, userId: string, now = Date.now()): AskState {
  for (const r of requests) {
    if (r.account_id !== accountId || r.requested_by !== userId) continue;
    if (r.status === "pending") return { kind: "pending", id: r.id };
    if (r.status === "approved" && r.expires_at && Date.parse(r.expires_at) > now) return { kind: "open", id: r.id, until: r.expires_at };
  }
  return { kind: "none" };
}

export type MissingItem = { account_id: string; business: string; cs: string | null; item_key: string; label: string };

/** Checklist items marked "Have it" that have no saved login, on the clients the person may see logins for. */
export async function missingLogins(clients: VaultClient[], logins: VaultLogin[]): Promise<MissingItem[]> {
  if (!clients.length) return [];
  const supabase = await createClient();
  const byId = new Map(clients.map((c) => [c.id, c]));
  const saved = new Set(logins.filter((l) => l.item_key).map((l) => `${l.account_id}|${l.item_key}`));
  const out: MissingItem[] = [];
  const ids = clients.map((c) => c.id);
  for (let i = 0; i < ids.length; i += 150) {
    const { data } = await supabase.from("checklist_items").select("account_id, item_key").eq("status", "have").in("account_id", ids.slice(i, i + 150));
    for (const r of (data ?? []) as { account_id: string; item_key: string }[]) {
      if (saved.has(`${r.account_id}|${r.item_key}`) || !needsLogin(r.item_key)) continue;
      const c = byId.get(r.account_id)!;
      out.push({ account_id: r.account_id, business: c.business, cs: c.cs?.name ?? null, item_key: r.item_key, label: itemLabel(r.item_key) });
    }
  }
  return out.sort((a, b) => a.business.localeCompare(b.business) || a.label.localeCompare(b.label));
}
