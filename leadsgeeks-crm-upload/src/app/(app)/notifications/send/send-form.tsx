"use client";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BROADCAST_MAX } from "@/lib/broadcast-core";
import { previewRecipients, retryFailed, sendBroadcast } from "./actions";

type P = { id: string; name: string; role: string };
type Kind = "people" | "group" | "team" | "everyone";
const GROUPS = [
  { key: "admin", label: "Admins" },
  { key: "lead", label: "Team leads" },
  { key: "cs", label: "Customer Success" },
  { key: "backend", label: "Backend" },
  { key: "sales", label: "Sales" },
];
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`);

/** Write, review the exact list of people, then send. One send key per message: a double click sends once. */
export function SendForm({ people, clients, bot }: { people: P[]; clients: { id: string; business: string }[]; bot: boolean }) {
  const router = useRouter();
  const [key, setKey] = useState(newKey);
  const [message, setMessage] = useState("");
  const [kind, setKind] = useState<Kind>("people");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [group, setGroup] = useState("cs");
  const [team, setTeam] = useState("");
  const [link, setLink] = useState("");
  const [q, setQ] = useState("");
  const [review, setReview] = useState<{ people: P[]; label: string } | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, start] = useTransition();

  const value = kind === "people" ? [...chosen].join(",") : kind === "group" ? group : kind === "team" ? team : "";
  const shown = useMemo(() => people.filter((p) => `${p.name} ${p.role}`.toLowerCase().includes(q.toLowerCase().trim())), [people, q]);
  const left = BROADCAST_MAX - message.length;
  const changed = () => { setReview(null); setMsg(null); };

  const doReview = () =>
    start(async () => {
      setMsg(null);
      if (!message.trim()) return setMsg({ tone: "bad", text: "Write a message" });
      const r = await previewRecipients(kind, value);
      if (!r.ok) return setMsg({ tone: "bad", text: r.error });
      setReview({ people: r.people.map((p) => ({ ...p, role: people.find((x) => x.id === p.id)?.role ?? p.role })), label: r.label });
    });

  const doSend = () =>
    start(async () => {
      const r = await sendBroadcast(key, message, kind, value, kind === "team" ? team : link);
      if (!r.ok) return setMsg({ tone: "bad", text: r.error });
      setMsg({ tone: "ok", text: r.existed ? "That message was already sent. It was not sent again." : `Sent to ${r.count} ${r.count === 1 ? "person" : "people"}.` });
      setReview(null);
      setMessage("");
      setChosen(new Set());
      setKey(newKey());
      router.refresh();
    });

  return (
    <div className="card">
      <div className="card-h"><h3>New message</h3></div>
      <div className="card-b stack" style={{ gap: 14 }}>
        {!bot ? <div className="banner warn small" role="status">The Slack bot is not connected, so people get the bell only.</div> : null}
        <div className="field">
          <label htmlFor="bc-msg">Message</label>
          <textarea id="bc-msg" rows={4} maxLength={BROADCAST_MAX} value={message} onChange={(e) => { setMessage(e.target.value); changed(); }} disabled={busy} />
          <span className="hint" aria-live="polite">{left} characters left</span>
        </div>
        <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="small" style={{ marginBottom: 6 }}>Who it goes to</legend>
          <div className="seg bc-seg">
            {(["people", "group", "team", "everyone"] as Kind[]).map((k) => (
              <button key={k} type="button" className={kind === k ? "on" : ""} aria-pressed={kind === k} onClick={() => { setKind(k); changed(); }}>
                {k === "people" ? "People" : k === "group" ? "A group" : k === "team" ? "A client's team" : "Everyone active"}
              </button>
            ))}
          </div>
        </fieldset>
        {kind === "people" ? (
          <div className="field">
            <label htmlFor="bc-q">Pick people</label>
            <input id="bc-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or role" />
            <div className="bc-pick" role="group" aria-label="People">
              {shown.map((p) => (
                <label key={p.id} className="check">
                  <input type="checkbox" checked={chosen.has(p.id)} onChange={() => { setChosen((s) => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; }); changed(); }} />
                  <span>{p.name} <span className="muted small">· {p.role}</span></span>
                </label>
              ))}
            </div>
            <span className="hint">{chosen.size} chosen</span>
          </div>
        ) : kind === "group" ? (
          <div className="field">
            <label htmlFor="bc-group">Group</label>
            <select id="bc-group" value={group} onChange={(e) => { setGroup(e.target.value); changed(); }}>
              {GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
            </select>
          </div>
        ) : kind === "team" ? (
          <div className="field">
            <label htmlFor="bc-team">Client</label>
            <select id="bc-team" value={team} onChange={(e) => { setTeam(e.target.value); changed(); }}>
              <option value="">Pick a client</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.business}</option>)}
            </select>
            <span className="hint">Its CS owner, team lead, sales rep and backend team. The button opens this client.</span>
          </div>
        ) : null}
        {kind !== "team" ? (
          <div className="field">
            <label htmlFor="bc-link">Client for the “Open in CRM” button (optional)</label>
            <select id="bc-link" value={link} onChange={(e) => { setLink(e.target.value); changed(); }}>
              <option value="">None: opens the inbox</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.business}</option>)}
            </select>
          </div>
        ) : null}
        {msg ? <div className={`banner ${msg.tone === "ok" ? "ok" : "bad"} small`} role="status">{msg.text}</div> : null}
        {review ? (
          <div className="bc-review" aria-live="polite">
            <div className="eyebrow">Check before sending</div>
            <p className="bc-msg">{message.trim()}</p>
            <div className="small muted" style={{ marginBottom: 6 }}>{review.label}:</div>
            <ul className="bc-people">
              {review.people.map((p) => <li key={p.id}><span>{p.name}</span><span className="muted small">{p.role}</span></li>)}
            </ul>
            <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
              <button type="button" className="btn sm" onClick={() => setReview(null)} disabled={busy}>Change</button>
              <button type="button" className="btn primary sm" onClick={doSend} disabled={busy}>{busy ? "Sending…" : `Send to ${review.people.length} ${review.people.length === 1 ? "person" : "people"}`}</button>
            </div>
          </div>
        ) : (
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn primary sm" onClick={doReview} disabled={busy || !message.trim() || left < 0}>{busy ? "Checking…" : "Review"}</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Sends Slack again to the people whose message failed. */
export function RetryButton({ id, count }: { id: string; count: number }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [note, setNote] = useState("");
  return (
    <div className="row" style={{ gap: 8 }}>
      <button
        type="button"
        className="btn sm"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const r = await retryFailed(id);
            setNote(r.ok ? (r.count ? `Trying ${r.count} again…` : "Nothing left to try.") : r.error);
            router.refresh();
          })
        }
      >
        {busy ? "Trying…" : `Try again (${count})`}
      </button>
      {note ? <span className="small muted" role="status">{note}</span> : null}
    </div>
  );
}
