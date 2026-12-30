"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireMember } from "@/lib/session";
import { editError, sameText } from "@/lib/edit-core";
import { channelLabel } from "@/lib/followups-core";
import type { VersionsResult } from "./note-edit";

// Follow-ups (0025). Every write goes through a database function that checks who may (admins and the client's CS
// owner), the live session and two-step. Nothing here writes to the Timeline, notifications or the shared channel.

export type FuResult = { ok: true; changed: boolean; at: number } | { ok: false; error: string; at: number };

const ERRORS: [string, string][] = [
  ["bad_date", "Pick a day from the last 7 days. It can't be in the future."],
  ["bad_channel", "Choose Call, SMS or Email."],
  ["empty", "Write a sentence or two about what you talked about."],
  ["too_long", "That's too long. Keep it under 2,000 characters."],
];
const NOT_ALLOWED = "Only admins and this client's customer success person can do this.";
const ended = (at: number): FuResult => ({ ok: false, error: "Your session has ended. Sign in again.", at });

/** Logs one contact. `key` is the form's own id: a double click or a retry saves once. */
export async function logFollowUp(accountId: string, _prev: FuResult | null, fd: FormData): Promise<FuResult> {
  const at = Date.now();
  try {
    await requireMember();
  } catch {
    return ended(at);
  }
  const key = String(fd.get("key") ?? "");
  const summary = String(fd.get("summary") ?? "").trim();
  if (!summary) return { ok: false, error: ERRORS[2][1], at };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("follow_up_log", { p_account: accountId, p_channel: String(fd.get("channel") ?? ""), p_on: String(fd.get("on") ?? ""), p_summary: summary, p_key: key });
  if (error) {
    const known = ERRORS.find(([k]) => error.message.includes(k));
    if (known) return { ok: false, error: known[1], at };
    if (error.code === "42501") return { ok: false, error: NOT_ALLOWED, at };
    // the database may have saved it and only its reply was lost: look before saying it failed
    const { data: now } = await supabase.from("follow_ups").select("id").eq("request_key", key).maybeSingle();
    if (!now) return { ok: false, error: "It wasn't saved. Try again.", at };
  }
  revalidatePath(`/accounts/${accountId}`);
  return { ok: true, changed: !error && (data as { status?: string } | null)?.status === "saved", at };
}

/** Corrects the summary and channel of your own contact, as editing a note does. */
export async function editFollowUp(accountId: string, id: string, _prev: FuResult | null, fd: FormData): Promise<FuResult> {
  const at = Date.now();
  try {
    await requireMember();
  } catch {
    return ended(at);
  }
  const summary = String(fd.get("summary") ?? "").trim();
  const channel = String(fd.get("channel") ?? "");
  if (!summary) return { ok: false, error: ERRORS[2][1], at };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("follow_up_edit", { p_id: id, p_from: String(fd.get("from") ?? ""), p_from_channel: String(fd.get("from_channel") ?? ""), p_channel: channel, p_summary: summary });
  if (error) {
    const known = editError(error.message);
    if (known?.refresh) revalidatePath(`/accounts/${accountId}`);
    if (known) return { ok: false, error: known.text, at };
    const own = ERRORS.find(([k]) => error.message.includes(k));
    if (own) return { ok: false, error: own[1], at };
    if (error.code === "42501") return { ok: false, error: "Only the person who logged this can edit it, while they can still see this client's follow-ups.", at };
    const { data: now } = await supabase.from("follow_ups").select("summary, channel").eq("id", id).maybeSingle();
    if (!now || now.channel !== channel || !sameText(now.summary as string, summary)) return { ok: false, error: "It wasn't saved. Try again.", at };
  }
  revalidatePath(`/accounts/${accountId}`);
  return { ok: true, changed: !error ? (data as { status?: string } | null)?.status === "saved" : true, at };
}

/** Admins only: marks a contact logged by mistake as removed. It is kept, and only admins still see it. */
// Returns its result rather than throwing: in production Next.js replaces a thrown error's text with a generic one.
export async function removeFollowUp(accountId: string, id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await requireMember();
  } catch {
    return { ok: false, error: "Your session has ended. Sign in again." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("follow_up_remove", { p_id: id });
  if (error) return { ok: false, error: error.code === "42501" ? "Only admins can remove a contact." : "It wasn't removed. Try again." };
  revalidatePath(`/accounts/${accountId}`);
  return { ok: true };
}

/** Earlier versions of a contact: the database shows them to its author and admins only. */
export async function followUpVersions(id: string): Promise<VersionsResult> {
  try {
    await requireMember();
  } catch {
    return { ok: false, error: "Your session has ended. Sign in again." };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.from("follow_up_versions").select("summary, channel, written_at, replaced_at, by:profiles!follow_up_versions_replaced_by_fkey(name)").eq("follow_up_id", id).order("replaced_at", { ascending: false }).order("id", { ascending: false });
  if (error) return { ok: false, error: "The earlier versions couldn't be loaded. Try again." };
  return {
    ok: true,
    versions: (data ?? []).map((v) => ({ body: v.summary as string, label: channelLabel(v.channel as string), written_at: v.written_at as string, replaced_at: v.replaced_at as string, by: (v.by as unknown as { name: string } | null)?.name ?? null })),
  };
}
