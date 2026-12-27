"use server";
import { createClient, getProfile } from "@/lib/supabase/server";
import { hasLoginsPage } from "@/lib/vault-core";

/** One thing the quick finder can open: an account, or a saved login (name, type and username only, never a password). */
export type FinderItem = { kind: "account" | "login"; id: string; title: string; sub: string; city: string; phone: string; email: string; href: string; extra?: string };

/**
 * What the quick finder searches: the accounts this person may already see (the database's own rules decide),
 * loaded once when the finder is first opened. Name, city, phone and email only. Plus the logins the person may
 * see (row-level security again): login name, type, client and username.
 */
export async function finderIndex(): Promise<FinderItem[]> {
  const me = await getProfile();
  if (!me) return [];
  const supabase = await createClient();
  const [{ data }, { data: logins }] = await Promise.all([
    supabase.from("accounts").select("id, business, city, state, phone, email, status").order("business"),
    hasLoginsPage(me.role)
      ? supabase.from("vault_logins").select("id, account_id, other_client_id, name, type, username, account:accounts(business), other:other_clients(name, website)").order("name")
      : Promise.resolve({ data: [] }),
  ]);
  const accounts: FinderItem[] = (data ?? []).map((a) => ({
    kind: "account" as const,
    id: a.id,
    title: a.business,
    sub: [[a.city, a.state].filter(Boolean).join(", "), a.status].filter(Boolean).join(" · "),
    city: a.city ?? "",
    phone: a.phone ?? "",
    email: a.email ?? "",
    href: `/accounts/${a.id}`,
  }));
  type L = { id: string; account_id: string | null; other_client_id: string | null; name: string; type: string; username: string; account: { business: string } | null; other: { name: string; website: string } | null };
  // other clients' logins come back only to admins and the people an admin added (row-level security)
  const vault: FinderItem[] = ((logins ?? []) as unknown as L[]).map((l) => ({
    kind: "login" as const,
    id: l.id,
    title: l.name,
    sub: [l.account?.business ?? (l.other ? `${l.other.name} (other client)` : ""), l.type, l.username].filter(Boolean).join(" · "),
    city: "",
    phone: "",
    email: l.username,
    extra: `${l.account?.business ?? l.other?.name ?? ""} ${l.other?.website ?? ""} ${l.type}`,
    href: l.account_id ? `/accounts/${l.account_id}?tab=logins` : `/logins?q=${encodeURIComponent(l.other?.name ?? l.name)}`,
  }));
  return [...accounts, ...vault];
}
