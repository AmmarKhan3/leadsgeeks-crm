import { NextResponse, type NextRequest } from "next/server";
import { runReminders } from "@/lib/reminders-core";
import { loadReminderInput, reminderDeps, remindersOn } from "@/lib/reminders";

// Daily reminders (Vercel Cron, hourly, see vercel.json). Each run sends the day's one message to every person whose
// own time has come (Monday to Friday where they are) and who has not had it yet; reminder_log's unique key makes a
// retry or a second run send nothing twice. Off until an admin switches reminders on, and nothing runs without
// CRON_SECRET: Vercel sends "Authorization: Bearer <CRON_SECRET>".
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not set" }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await remindersOn())) return NextResponse.json({ off: "Reminders are switched off in Settings" });
  const res = await runReminders(new Date(), await loadReminderInput(), reminderDeps());
  return NextResponse.json(res);
}
