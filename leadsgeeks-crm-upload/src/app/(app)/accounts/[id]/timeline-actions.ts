"use server";
import { getAccount } from "@/lib/data";
import { requireMember } from "@/lib/session";
import { timelinePage } from "@/lib/timeline";
import { isTimelineFilter, type Cursor, type TimelineItem } from "@/lib/timeline-core";

export type TimelineResult = { ok: true; items: TimelineItem[]; next: Cursor } | { ok: false; error: string };

/** The next page of a client's Timeline ("Show older"). Read-only; the viewer's own row-level security applies. */
export async function loadTimeline(accountId: string, filter: string, cursor: Cursor): Promise<TimelineResult> {
  const me = await requireMember();
  if (!isTimelineFilter(filter)) return { ok: false, error: "Unknown filter." };
  if (cursor && (typeof cursor.at !== "string" || !Array.isArray(cursor.keys) || cursor.keys.length > 500 || Number.isNaN(Date.parse(cursor.at)))) return { ok: false, error: "Could not load more." };
  const a = await getAccount(accountId);
  if (!a) return { ok: false, error: "This client is not available." };
  try {
    const page = await timelinePage(me, a, filter, cursor ? { at: cursor.at, keys: cursor.keys.map(String) } : null);
    return { ok: true, ...page };
  } catch {
    return { ok: false, error: "Could not load more. Try again." };
  }
}
