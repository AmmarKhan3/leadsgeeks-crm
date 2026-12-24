"use client";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { Icon } from "@/components/icons";
import { ordinal } from "@/lib/schedule";
import { setReportDays } from "./actions";

type Row = { id: string; business: string; status: string; city: string; day: number; cs: string; lead: string };
const DAYS = Array.from({ length: 28 }, (_, i) => i + 1);
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** All clients in one table: change one client's day in its row, or select several and set one day for all. */
export function ReportDays({ rows }: { rows: Row[] }) {
  const [q, setQ] = useState("");
  const [days, setDays] = useState<Record<string, number>>({});
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState(5);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, start] = useTransition();

  const dayOf = (r: Row) => days[r.id] ?? r.day;
  const shown = useMemo(() => {
    const t = norm(q);
    return t ? rows.filter((r) => norm(`${r.business} ${r.city} ${r.cs} ${r.lead} ${r.status}`).includes(t) || String(dayOf(r)) === t) : rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, rows, days]);
  const allShown = shown.length > 0 && shown.every((r) => sel.has(r.id));

  const save = (ids: string[], day: number) =>
    start(async () => {
      setMsg(null);
      const res = await setReportDays(ids, day);
      if (!res.ok) return setMsg({ tone: "bad", text: res.error });
      setDays((d) => ({ ...d, ...Object.fromEntries(ids.map((i) => [i, day])) }));
      const same = ids.length - res.changed;
      setMsg({ tone: "ok", text: `${res.changed} client${res.changed === 1 ? "" : "s"} now due on the ${ordinal(day)}.${same > 0 ? ` ${same} already had that day.` : ""}` });
      setSel(new Set());
    });

  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="card">
      <div className="card-h" style={{ flexWrap: "wrap", gap: 10 }}>
        <div className="search" style={{ maxWidth: 320, flex: "1 1 220px" }}>
          <Icon n="search" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clients, city, people or a day" aria-label="Search clients" />
        </div>
        <div className="spacer" />
        <span className="muted small" aria-live="polite">{sel.size ? `${sel.size} selected` : `${shown.length} client${shown.length === 1 ? "" : "s"}`}</span>
        <label className="sr-only" htmlFor="bulk-day">Day for the selected clients</label>
        <select id="bulk-day" value={bulk} onChange={(e) => setBulk(Number(e.target.value))} disabled={!sel.size}>
          {DAYS.map((d) => <option key={d} value={d}>{ordinal(d)}</option>)}
        </select>
        <button type="button" className="btn primary sm" disabled={!sel.size || busy} onClick={() => save([...sel], bulk)}>
          {busy ? "Saving…" : `Set day for ${sel.size || "selected"}`}
        </button>
      </div>
      {msg ? <div className={`banner ${msg.tone === "ok" ? "ok" : "bad"} vault-banner`} role="status" style={{ margin: "0 16px 12px" }}><div className="small">{msg.text}</div></div> : null}
      <div className="tablewrap">
        <table className="tbl compact vault-tbl">
          <thead>
            <tr>
              <th scope="col" style={{ width: 36 }}>
                <input type="checkbox" aria-label="Select every client shown" checked={allShown} onChange={() => setSel((s) => { const n = new Set(s); shown.forEach((r) => (allShown ? n.delete(r.id) : n.add(r.id))); return n; })} />
              </th>
              <th scope="col">Client</th>
              <th scope="col">Status</th>
              <th scope="col">CS owner</th>
              <th scope="col">Team lead</th>
              <th scope="col">Report due</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td><input type="checkbox" aria-label={`Select ${r.business}`} checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>
                <td>
                  <Link prefetch={false} className="link" href={`/accounts/${r.id}?tab=reports`}>{r.business}</Link>
                  {r.city ? <span className="sub">{r.city}</span> : null}
                </td>
                <td data-label="Status">{r.status}</td>
                <td data-label="CS owner">{r.cs || <span className="faint">—</span>}</td>
                <td data-label="Team lead">{r.lead || <span className="faint">—</span>}</td>
                <td data-label="Report due">
                  <label className="sr-only" htmlFor={`day-${r.id}`}>Report day for {r.business}</label>
                  <select id={`day-${r.id}`} value={dayOf(r)} disabled={busy} onChange={(e) => save([r.id], Number(e.target.value))} style={{ padding: "3px 6px" }}>
                    {DAYS.map((d) => <option key={d} value={d}>{ordinal(d)}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length ? <div className="card-b muted small">No client matches.</div> : null}
      </div>
    </div>
  );
}
