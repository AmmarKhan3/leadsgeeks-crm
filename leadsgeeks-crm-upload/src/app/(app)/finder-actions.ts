"use server";
import { createClient, getProfile } from "@/lib/supabase/server";

/** One thing the quick finder can open. Accounts for now; logins can be added as a second kind. */
export type FinderItem = { kind: "account"; id: string; title: string; sub: string; city: string; phone: string; email: string; href: string };

/**
 * What the quick finder searches: the accounts this person may already see (the database's own rules decide),
 * loaded once when the finder is first opened. Name, city, phone and email only.
 */
export async function finderIndex(): Promise<FinderItem[]> {
  const me = await getProfile();
  if (!me) return [];
  const supabase = await createClient();
  const { data } = await supabase.from("accounts").select("id, business, city, state, phone, email, status").order("business");
  return (data ?? []).map((a) => ({
    kind: "account" as const,
    id: a.id,
    title: a.business,
    sub: [[a.city, a.state].filter(Boolean).join(", "), a.status].filter(Boolean).join(" · "),
    city: a.city ?? "",
    phone: a.phone ?? "",
    email: a.email ?? "",
    href: `/accounts/${a.id}`,
  }));
}
