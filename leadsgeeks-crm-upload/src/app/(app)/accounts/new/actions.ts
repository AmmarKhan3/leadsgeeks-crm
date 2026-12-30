"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { assignmentNotes, notify, requireMember, type Notification } from "@/lib/session";
import { cleanUrl } from "@/lib/urls";
import { cleanAddress } from "@/lib/address";
import { CHECKLIST_ITEMS, neededItems, type CheckStatus } from "@/lib/constants";
import { postCompanyChannel } from "@/lib/slack";
import { announce, channelPostsNewAccounts } from "@/lib/channel";
import { slackEscape } from "@/lib/notify-core";
import { businessToday } from "@/lib/schedule";

export async function createAccount(formData: FormData) {
  const supabase = await createClient();
  const me = await requireMember();
  if (!["admin", "lead", "cs"].includes(me.role)) throw new Error("Not allowed");
  const s = (k: string) => String(formData.get(k) ?? "").trim();
  const services = formData.getAll("services").map(String);
  const platform = s("platform") || "WordPress";
  const cs_id = me.role === "cs" ? me.id : s("cs_id") || null;
  const lead_id = s("lead_id") || (me.role === "lead" ? me.id : null);
  if (me.role === "cs" && !lead_id) throw new Error("Pick a team lead");
  const approved = me.role === "admin"; // the database forces "pending" for everyone else anyway
  const website = cleanUrl(s("website"), "Website") || null;
  const gbp_url = cleanUrl(s("gbp_url"), "Google Business Profile link") || null;
  const address = cleanAddress(s("country"), s("state"), s("zip"));

  // The id is made here and the insert asks for nothing back: reading the new row back in the same request
  // is not needed, and the follow-up inserts below only need the id.
  const a = { id: randomUUID() };
  const { error } = await supabase
    .from("accounts")
    .insert({
      id: a.id,
      business: s("business"), industry: s("industry"), industry_other: s("industry_other") || null, status: s("status") || "Signed",
      phone: s("phone") || null, email: s("email") || null, website, gbp_url,
      street: s("street") || null, city: s("city"), ...address,
      platform, built_by: s("built_by") || "us", built_by_name: s("built_by_name") || null,
      hosted_by: s("hosted_by") || "us", hosted_by_name: s("hosted_by_name") || null,
      domain_by: s("domain_by") || "client", domain_by_name: s("domain_by_name") || null,
      services, service_other: s("service_other") || null, cs_id, lead_id, sales_id: s("sales_id") || null,
      client_since: s("client_since") || businessToday(),
      approval: approved ? "approved" : "pending", approval_requested_by: me.id, approval_requested_at: new Date().toISOString(),
      approval_decided_by: approved ? me.id : null, approval_decided_at: approved ? new Date().toISOString() : null, created_by: me.id,
    });
  if (error) throw new Error(error.message);

  // primary contact
  if (s("contact_name")) {
    await supabase.from("account_contacts").insert({ account_id: a.id, name: s("contact_name"), title: s("contact_title") || "Owner", phone: s("contact_phone") || null, email: s("contact_email") || null, is_primary: true });
  }
  // backend team (admins and leads only)
  const backendRows: { user_id: string; specialty: string }[] = [];
  if (me.role !== "cs") {
    formData.getAll("backend_user").forEach((u, i) => {
      const sp = String(formData.getAll("backend_specialty")[i] ?? "SEO");
      if (u && !backendRows.some((r) => r.user_id === u && r.specialty === sp)) backendRows.push({ user_id: String(u), specialty: sp });
    });
    if (backendRows.length) await supabase.from("account_backend").insert(backendRows.map((r) => ({ ...r, account_id: a.id })));
  }
  // checklist seeded from the "what we'll need" panel
  const needed = new Set(neededItems(services, platform).map((i) => i.key));
  const items = CHECKLIST_ITEMS.map((i) => {
    const st = (s(`check_${i.key}`) || (needed.has(i.key) ? "pending" : "none")) as CheckStatus;
    return { account_id: a.id, item_key: i.key, status: needed.has(i.key) ? st : "none", updated_by: me.id };
  });
  await supabase.from("checklist_items").insert(items);
  await supabase.from("change_log").insert({ account_id: a.id, by: me.id, area: "Account", text: "Account created", to_value: approved ? "live" : "pending approval" });

  // notifications (in-app + private Slack messages): the creator, admins when it waits for approval, and
  // everyone put on the account
  const business = s("business");
  const toNotify: Notification[] = [
    { user_id: me.id, type: "created", text: approved ? `You created ${business}. It's live.` : `You created ${business}. It's waiting for admin approval.`, account_id: a.id },
  ];
  if (!approved) {
    const { data: admins } = await supabase.from("profiles").select("id").eq("role", "admin").eq("active", true);
    (admins ?? []).forEach((ad) => toNotify.push({ user_id: ad.id, type: "approval", text: `${me.name} created ${business}, awaiting your approval`, account_id: a.id }));
  }
  const assigned = assignmentNotes(me, business, a.id, { cs: cs_id, lead: lead_id, sales: s("sales_id") || null, backend: backendRows }, true);
  if (me.role === "cs") assigned.forEach((n) => { if (n.user_id === lead_id) n.text += ". Assign the backend team."; });
  await notify([...toNotify, ...assigned]);
  // the shared channel posts it when it is set up; then the old webhook stays quiet, so it is never posted twice
  if (await channelPostsNewAccounts()) announce({ kind: "account_created", who: me.name, business, pending: !approved }, a.id);
  else await postCompanyChannel(`:new: ${me.name} created *${slackEscape(business)}*${approved ? "" : " (waiting for admin approval)"}`, a.id);

  // the lists, dashboard and sidebar count the browser kept for a moment must show the new account
  revalidatePath("/", "layout");
  redirect(`/accounts/${a.id}`);
}
