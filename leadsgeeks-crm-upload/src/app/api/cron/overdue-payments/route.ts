import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { BILLABLE_STATUSES } from "@/lib/constants";
import { fmtDate } from "@/lib/format";
import { notify, type Notification } from "@/lib/session";
import { centralNow, findOverdue } from "@/lib/overdue";

// Overdue-payment reminder. OFF: no schedule, and the route returns early (see below). Vercel calls it at 14:00 and 15:00 UTC; only
// the run that falls on 09:00 US Central does anything, so it follows daylight saving. Each account is reminded
// at most once per billing cycle (payment_reminders). The CS owner and the admins get it in the inbox and on
// Slack, without the amount. Vercel sends "Authorization: Bearer <CRON_SECRET>"; nothing runs without it.
export const dynamic = "force-dynamic";
const PAYMENT_REMINDERS_OFF = true;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not set" }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Payment reminders are off (owner's decision, part 3B): the schedule was removed from vercel.json, and this
  // route sends nothing even when called by hand with CRON_SECRET. Remove these two lines to bring them back.
  if (PAYMENT_REMINDERS_OFF) return NextResponse.json({ off: "Payment reminders are switched off" });
  const now = centralNow();
  if (now.hour !== 9 && request.nextUrl.searchParams.get("force") !== "1") return NextResponse.json({ skipped: `It is ${now.hour}:00 in US Central, not 9:00` });

  const admin = createAdminClient();
  const month = now.date.slice(0, 7);
  const cycle = `${month}-01`;
  const [{ data: accounts }, { data: billing }, { data: paid }, { data: reminded }, { data: admins }, { data: start }] = await Promise.all([
    admin.from("accounts").select("id, business, status, approval, client_since, cs_id").eq("approval", "approved").in("status", BILLABLE_STATUSES),
    admin.from("billing").select("account_id, billing_day"),
    admin.from("payments").select("account_id").eq("month", cycle),
    admin.from("payment_reminders").select("account_id").eq("cycle", cycle),
    admin.from("profiles").select("id").eq("role", "admin").eq("active", true),
    admin.from("app_settings").select("value").eq("key", "counting_from").maybeSingle(),
  ]);
  const overdue = findOverdue({
    today: now.date,
    accounts: accounts ?? [],
    billing: billing ?? [],
    paidThisMonth: new Set((paid ?? []).map((p) => p.account_id)),
    remindedThisMonth: new Set((reminded ?? []).map((r) => r.account_id)),
    billable: BILLABLE_STATUSES,
    countingFrom: typeof start?.value === "string" ? start.value : undefined,
  });

  let sent = 0;
  for (const o of overdue) {
    // claim the reminder first: if two runs overlap, only one sends
    const { data: claimed } = await admin.from("payment_reminders").upsert({ account_id: o.id, cycle: o.cycle }, { onConflict: "account_id,cycle", ignoreDuplicates: true }).select("account_id");
    if (!claimed?.length) continue;
    const to = new Set([o.cs_id, ...(admins ?? []).map((a) => a.id)].filter(Boolean) as string[]);
    const rows: Notification[] = [...to].map((user_id) => ({ user_id, type: "payment", text: `Payment overdue for ${o.business} (was due ${fmtDate(o.due)})`, account_id: o.id }));
    await notify(rows, { wait: true });
    sent++;
  }
  return NextResponse.json({ date: now.date, overdue: overdue.length, reminded: sent });
}
