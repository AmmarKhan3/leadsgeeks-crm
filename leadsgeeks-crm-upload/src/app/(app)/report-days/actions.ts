"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireMember } from "@/lib/session";

export type DayResult = { ok: true; changed: number } | { ok: false; error: string };

/**
 * Set one report day (1 to 28) on one or more clients. Admins and team leads only. The database function runs
 * as the caller, so it changes only the clients this person may edit today, and writes one change-log row each.
 */
export async function setReportDays(ids: string[], day: number): Promise<DayResult> {
  const me = await requireMember();
  if (me.role !== "admin" && me.role !== "lead") return { ok: false, error: "Only admins and team leads change report days." };
  if (!Number.isInteger(day) || day < 1 || day > 28) return { ok: false, error: "Pick a day from 1 to 28." };
  const clean = [...new Set(ids.filter((i) => /^[0-9a-f-]{36}$/i.test(i)))];
  if (!clean.length) return { ok: false, error: "Select at least one client." };
  if (clean.length > 500) return { ok: false, error: "Change at most 500 clients at a time." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_report_due_day", { p_accounts: clean, p_day: day });
  if (error) return { ok: false, error: error.code === "42501" ? "You can't change report days." : "The report day could not be saved. Try again." };
  revalidatePath("/report-days");
  revalidatePath("/dashboard");
  for (const id of clean.slice(0, 20)) revalidatePath(`/accounts/${id}`);
  return { ok: true, changed: Number(data ?? 0) };
}
