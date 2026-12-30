import "server-only";
import { createClient, type Profile } from "@/lib/supabase/server";
import { CHECKLIST_ITEMS } from "@/lib/constants";
import { vaultAccess } from "@/lib/vault-core";
import { areasFor, buildTimeline, pageOf, type ChangeRow, type Cursor, type NoteRow, type ReportRow, type RequestRow, type RevealRow, type TimelineFilter } from "@/lib/timeline-core";

export const TIMELINE_PAGE = 50;

type AccountLike = { id: string; cs_id: string | null; lead_id: string | null; backend: { user_id: string }[]; approval: string; approval_decided_at: string | null; decider: { name: string } | null };

/**
 * One page of a client's Timeline, read with the viewer's own row-level security, so it holds only what they
 * could already see. Private notes are excluded in the query and again in buildTimeline; billing is not a source.
 * Logins opened are shown to the same people as before (anyone with vault access to the client); password
 * requests only to the person who asked and to admins (the database rule).
 */
export async function timelinePage(me: Pick<Profile, "id" | "role" | "active">, a: AccountLike, filter: TimelineFilter, cursor: Cursor) {
  const supabase = await createClient();
  const want = (f: TimelineFilter) => filter === "all" || filter === f;
  const limit = TIMELINE_PAGE + (cursor?.keys.length ?? 0) + 1;
  const canLogins = vaultAccess(me, a) !== null;
  const none = Promise.resolve({ data: [] as never[] });

  const areas = areasFor(filter);
  let changesQ = supabase.from("change_log").select("id, at, area, text, from_value, to_value, by_p:profiles(name, role)").eq("account_id", a.id);
  if (areas) changesQ = changesQ.in("area", areas);
  if (cursor) changesQ = changesQ.lte("at", cursor.at);
  let revealsQ = supabase.from("login_reveals").select("id, at, action, item_key, login_id, user_p:profiles(name, role)").eq("account_id", a.id);
  if (cursor) revealsQ = revealsQ.lte("at", cursor.at);

  const [changes, logged, approvalLogged, reports, notes, reveals, requests, logins] = await Promise.all([
    changesQ.order("at", { ascending: false }).order("id", { ascending: false }).limit(limit),
    want("reports") ? supabase.from("change_log").select("to_value").eq("account_id", a.id).eq("area", "Reports").in("text", ["Report uploaded", "Report replaced"]) : none,
    want("account") ? supabase.from("change_log").select("id", { count: "exact", head: true }).eq("account_id", a.id).eq("area", "Approval") : Promise.resolve({ count: 0 }),
    want("reports") ? supabase.from("reports").select("id, month, period_start, file_name, uploaded_at, uploader:profiles(name, role)").eq("account_id", a.id).order("uploaded_at", { ascending: false }).limit(500) : none,
    want("notes")
      ? supabase
          .from("notes")
          .select("id, kind, body, status, is_private, created_at, done_at, author_p:profiles!notes_author_fkey(name, role), assignee_p:profiles!notes_assignee_fkey(name, role), files:note_files(count)")
          .eq("account_id", a.id)
          .eq("is_private", false)
          .order("created_at", { ascending: false })
          .limit(1000)
      : none,
    canLogins && want("access") ? revealsQ.order("at", { ascending: false }).order("id", { ascending: false }).limit(limit) : none,
    want("access")
      ? supabase
          .from("login_requests")
          .select("id, status, requested_at, decided_at, ended_at, ended_reason, requester:profiles!login_requests_requested_by_fkey(name, role), decider:profiles!login_requests_decided_by_fkey(name, role)")
          .eq("account_id", a.id)
          .order("requested_at", { ascending: false })
          .limit(500)
      : none,
    canLogins && want("access") ? supabase.from("vault_logins").select("id, name").eq("account_id", a.id) : none,
  ]);

  const names = new Map(((logins.data ?? []) as { id: string; name: string }[]).map((l) => [l.id, l.name]));
  const items = buildTimeline({
    changes: (changes.data ?? []) as unknown as ChangeRow[],
    reports: (reports.data ?? []) as unknown as ReportRow[],
    loggedReportMonths: new Set(((logged.data ?? []) as { to_value: string }[]).map((r) => r.to_value.slice(0, 7))),
    notes: (notes.data ?? []) as unknown as NoteRow[],
    reveals: (reveals.data ?? []) as unknown as RevealRow[],
    requests: (requests.data ?? []) as unknown as RequestRow[],
    approval: want("account") ? { approval: a.approval, approval_decided_at: a.approval_decided_at, decider: a.decider ? { name: a.decider.name, role: "admin" } : null } : null,
    approvalLogged: (approvalLogged.count ?? 0) > 0,
    loginName: (r) => (r.login_id ? names.get(r.login_id) ?? "A removed login" : r.item_key ? CHECKLIST_ITEMS.find((i) => i.key === r.item_key)?.label ?? r.item_key : "Login"),
  });
  return pageOf(items, filter, cursor, TIMELINE_PAGE);
}
