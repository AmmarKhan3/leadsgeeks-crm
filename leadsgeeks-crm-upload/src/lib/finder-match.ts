// Ranking for the top-bar quick finder (components/finder.tsx). Pure, so tests can load it.
import type { FinderItem } from "@/app/(app)/finder-actions";

const digits = (s: string) => s.replace(/\D/g, "");

/** Best matches first: name starts with the text, then a word in the name does, then anything else that matches. */
export function findItems(items: FinderItem[], text: string, max = 8): FinderItem[] {
  const q = text.trim().toLowerCase();
  if (!q) return items.filter((it) => it.kind === "account").slice(0, max);
  const qd = digits(q);
  const scored: [number, FinderItem][] = [];
  for (const it of items) {
    const t = it.title.toLowerCase();
    let s = -1;
    if (t.startsWith(q)) s = 0;
    else if (t.split(/[\s&\-/]+/).some((w) => w.startsWith(q))) s = 1;
    else if (t.includes(q)) s = 2;
    else if (it.city.toLowerCase().includes(q)) s = 3;
    else if ((it.extra ?? "").toLowerCase().includes(q)) s = 3;
    else if (it.email.toLowerCase().includes(q)) s = 4;
    else if (qd.length >= 3 && digits(it.phone).includes(qd)) s = 4;
    if (s >= 0) scored.push([s, it]);
  }
  return scored.sort((a, b) => a[0] - b[0] || Number(a[1].kind === "login") - Number(b[1].kind === "login") || a[1].title.localeCompare(b[1].title)).map(([, it]) => it);
}

