"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient, getProfile } from "@/lib/supabase/server";
import { neededItems } from "@/lib/constants";
import { cleanUrl } from "@/lib/urls";
import { cleanAddress } from "@/lib/address";

const LABELS: Record<string, string> = {
  business: "Business name", industry: "Industry", industry_other: "Industry (other)", phone: "Phone", email: "Email", street: "Street", city: "City",
  country: "Country", state: "State/province", zip: "ZIP/postal code", website: "Website", gbp_url: "GBP link", client_since: "Client since", platform: "Platform", built_by: "Built by",
  built_by_name: "Built by (name)", hosted_by: "Hosted by", hosted_by_name: "Hosted by (name)", domain_by: "Domain held by", domain_by_name: "Domain holder (name)",
  service_other: "Other service",
};

export async function updateAccount(accountId: string, formData: FormData) {
  const supabase = await createClient();
  const me = await getProfile();
  if (!me || me.role === "sales") throw new Error("Not allowed");
  const s = (k: string) => String(formData.get(k) ?? "").trim();
  const { data: before } = await supabase.from("accounts").select("*").eq("id", accountId).single();
  if (!before) throw new Error("Account not found");

  const next: Record<string, string | string[] | null> = {
    business: s("business"), industry: s("industry"), industry_other: s("industry_other") || null, phone: s("phone") || null, email: s("email") || null,
    street: s("street") || null, city: s("city"), ...cleanAddress(s("country"), s("state"), s("zip")), website: cleanUrl(s("website"), "Website") || null, gbp_url: cleanUrl(s("gbp_url"), "Google Business Profile link") || null,
    client_since: s("client_since") || before.client_since, platform: s("platform"), built_by: s("built_by"), built_by_name: s("built_by_name") || null,
    hosted_by: s("hosted_by"), hosted_by_name: s("hosted_by_name") || null, domain_by: s("domain_by"), domain_by_name: s("domain_by_name") || null,
    services: formData.getAll("services").map(String), service_other: s("service_other") || null,
  };
  const { error } = await supabase.from("accounts").update(next).eq("id", accountId);
  if (error) throw new Error(error.message);

  const changes: { account_id: string; by: string; area: string; text: string; from_value: string; to_value: string }[] = [];
  for (const [k, v] of Object.entries(next)) {
    if (k === "services") {
      const a = [...(before.services as string[])].sort().join(", "), b = [...(v as string[])].sort().join(", ");
      if (a !== b) changes.push({ account_id: accountId, by: me.id, area: "Details", text: "Services changed", from_value: a, to_value: b });
    } else if ((before[k] ?? "") !== (v ?? "")) {
      changes.push({ account_id: accountId, by: me.id, area: "Details", text: `${LABELS[k] ?? k} changed`, from_value: String(before[k] ?? ""), to_value: String(v ?? "") });
    }
  }

  // contacts: rows in order; first is primary; empty name = removed
  const ids = formData.getAll("contact_id").map(String);
  const names = formData.getAll("contact_name").map((x) => String(x).trim());
  const titles = formData.getAll("contact_title").map((x) => String(x).trim());
  const phones = formData.getAll("contact_phone").map((x) => String(x).trim());
  const emails = formData.getAll("contact_email").map((x) => String(x).trim());
  const { data: oldContacts } = await supabase.from("account_contacts").select("id, name").eq("account_id", accountId);
  const keep = new Set<string>();
  for (let i = 0; i < names.length; i++) {
    const row = { account_id: accountId, name: names[i], title: titles[i] || null, phone: phones[i] || null, email: emails[i] || null, is_primary: i === 0 };
    if (!names[i]) continue;
    if (ids[i]) {
      await supabase.from("account_contacts").update(row).eq("id", ids[i]);
      keep.add(ids[i]);
    } else {
      const { data: ins } = await supabase.from("account_contacts").insert(row).select("id").single();
      if (ins) keep.add(ins.id);
      changes.push({ account_id: accountId, by: me.id, area: "Contacts", text: `Contact added`, from_value: "", to_value: names[i] });
    }
  }
  for (const c of oldContacts ?? []) {
    if (!keep.has(c.id)) {
      await supabase.from("account_contacts").delete().eq("id", c.id);
      changes.push({ account_id: accountId, by: me.id, area: "Contacts", text: `Contact removed`, from_value: c.name, to_value: "" });
    }
  }
  // services or platform changed: items that are now needed and were not before go on the checklist as Pending
  const wasNeededItems = neededItems(before.services as string[], before.platform as string);
  const wasNeeded = new Set(wasNeededItems.map((i) => i.key));
  const stillNeeded = new Set(neededItems(next.services as string[], String(next.platform)).map((i) => i.key));
  const nowNeeded = neededItems(next.services as string[], String(next.platform)).filter((i) => !wasNeeded.has(i.key));
  // ...and items no longer needed that were still only waiting (Pending or Requested) come off the checklist.
  // Anything already in hand / set up, denied or removed is left as it is.
  const dropped = wasNeededItems.filter((i) => !stillNeeded.has(i.key));
  if (dropped.length) {
    const { data: off, error: offErr } = await supabase
      .from("checklist_items")
      .update({ status: "none", updated_by: me.id, updated_at: new Date().toISOString() })
      .eq("account_id", accountId)
      .in("item_key", dropped.map((i) => i.key))
      .in("status", ["pending", "requested"])
      .select("item_key");
    if (offErr) throw new Error(offErr.message);
    const offKeys = new Set((off ?? []).map((r) => r.item_key as string));
    if (offKeys.size) changes.push({ account_id: accountId, by: me.id, area: "Access", text: "Checklist items no longer needed", from_value: dropped.filter((i) => offKeys.has(i.key)).map((i) => i.label).join(", "), to_value: "" });
  }
  if (nowNeeded.length) {
    const keys = nowNeeded.map((i) => i.key);
    const { data: existing } = await supabase.from("checklist_items").select("item_key, status").eq("account_id", accountId).in("item_key", keys);
    const have = new Map((existing ?? []).map((r) => [r.item_key as string, r.status as string]));
    const missing = keys.filter((k) => !have.has(k));
    const wasOff = keys.filter((k) => have.get(k) === "none");
    if (missing.length) await supabase.from("checklist_items").insert(missing.map((item_key) => ({ account_id: accountId, item_key, status: "pending", updated_by: me.id })));
    if (wasOff.length) await supabase.from("checklist_items").update({ status: "pending", updated_by: me.id, updated_at: new Date().toISOString() }).eq("account_id", accountId).in("item_key", wasOff);
    const added = [...missing, ...wasOff];
    if (added.length) changes.push({ account_id: accountId, by: me.id, area: "Access", text: "Checklist items added", from_value: "", to_value: nowNeeded.filter((i) => added.includes(i.key)).map((i) => i.label).join(", ") });
  }
  if (changes.length) await supabase.from("change_log").insert(changes);
  revalidatePath(`/accounts/${accountId}`);
  redirect(`/accounts/${accountId}`);
}
