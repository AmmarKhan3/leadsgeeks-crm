import "server-only";
import { cache } from "react";
import { createClient, type Profile } from "@/lib/supabase/server";
import { perms } from "@/lib/perms";
import { hasLoginsPage, vaultAccess } from "@/lib/vault-core";
import { listVisibleAccounts } from "@/lib/data";
import type { AttentionViewer } from "@/lib/attention-core";
import { needsLogin } from "@/lib/constants";

/** The rows behind loginCounts; read at the same time as the account list (row-level security limits each). */
const loginRows = cache(async (role: string) => {
  if (!hasLoginsPage(role)) return null;
  const supabase = await createClient();
  const [{ data: logins }, { data: have }] = await Promise.all([
    supabase.from("vault_logins").select("account_id, item_key").not("account_id", "is", null), // CRM clients only, never other clients
    supabase.from("checklist_items").select("account_id, item_key").eq("status", "have"),
  ]);
  return { logins: (logins ?? []) as { account_id: string; item_key: string | null }[], have: ((have ?? []) as { account_id: string; item_key: string }[]).filter((r) => needsLogin(r.item_key)) };
});

/**
 * Logins saved and still to add, over the clients whose logins this person may see (null for Sales: no logins).
 * Same rule as the Logins page's Missing tab (missingLogins): a checklist item marked "Have it" with no login saved
 * for that item. Which clients: vaultAccess(), the app's copy of the database rule, over the accounts the person
 * can see (the database still decides which logins come back at all).
 */
export const loginCounts = cache(async (me: Profile) => {
  const [rows, accounts] = await Promise.all([loginRows(me.role), listVisibleAccounts()]);
  if (!rows) return null;
  const seen = new Set(accounts.filter((a) => vaultAccess(me, a)).map((a) => a.id));
  const mine = rows.logins.filter((l) => seen.has(l.account_id));
  const saved = new Set(mine.filter((l) => l.item_key).map((l) => `${l.account_id}|${l.item_key}`));
  const missing = rows.have.filter((r) => seen.has(r.account_id) && !saved.has(`${r.account_id}|${r.item_key}`));
  return { saved: mine.length, toAdd: missing.length, missingIds: new Set(missing.map((m) => m.account_id)) };
});

export async function attentionViewer(me: Profile): Promise<AttentionViewer> {
  const p = perms(me.role);
  const lc = await loginCounts(me);
  return { id: me.id, billing: p.billing, reassign: p.reassign, manageUsers: p.manageUsers, loginsMissing: lc?.missingIds ?? new Set() };
}

/** Open requests assigned to this person, soonest due first: the dashboard count and the /requests list. */
export const requestsForMe = cache(async (meId: string) => {
  const supabase = await createClient();
  const { data } = await supabase
    .from("notes")
    .select("id, account_id, body, due_on, created_at, author:profiles!notes_author_fkey(name), account:accounts(business)")
    .eq("kind", "request")
    .eq("status", "open")
    .eq("assignee", meId)
    .order("due_on", { ascending: true, nullsFirst: false });
  return (data ?? []) as unknown as { id: string; account_id: string; body: string; due_on: string | null; created_at: string; author: { name: string } | null; account: { business: string } | null }[];
});
