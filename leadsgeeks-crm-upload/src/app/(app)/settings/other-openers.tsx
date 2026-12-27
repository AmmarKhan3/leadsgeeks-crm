"use client";
import { useState, useTransition } from "react";
import { Icon } from "@/components/icons";
import { ROLES } from "@/lib/constants";
import { setOtherOpener } from "../logins/actions";

type Person = { id: string; name: string; role: string };

/**
 * Admins: "People who can open Other clients' logins". Only active team leads and backend people can be added (the
 * database refuses anyone else), and removing someone ends their access at once.
 */
export function OtherOpeners({ openers, candidates }: { openers: Person[]; candidates: Person[] }) {
  const [pick, setPick] = useState("");
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  const run = (id: string, allow: boolean) =>
    start(async () => {
      setErr("");
      const r = await setOtherOpener(id, allow);
      if (!r.ok) setErr(r.error);
      else setPick("");
    });
  const listed = new Set(openers.map((o) => o.id));
  const left = candidates.filter((c) => !listed.has(c.id));
  return (
    <div className="card">
      <div className="card-h"><Icon n="lock" size={18} /><h3>People who can open Other clients&apos; logins</h3></div>
      <div className="card-b stack" style={{ gap: 12 }}>
        <p className="small muted" style={{ margin: 0 }}>
          Other clients are people whose logins we keep but who are not client accounts in the CRM. Admins can always open them. Add a team lead or backend person here to let them see and open them too. Customer Success and Sales can&apos;t be added. Access ends at once when someone is removed here, deactivated or given another role.
        </p>
        {openers.length ? (
          <ul className="stack" style={{ gap: 6, listStyle: "none", margin: 0, padding: 0 }}>
            {openers.map((o) => (
              <li key={o.id} className="row" style={{ gap: 8 }}>
                <b>{o.name}</b>
                <span className="muted small">{ROLES[o.role as keyof typeof ROLES]?.label ?? o.role}</span>
                <span className="spacer" />
                <button type="button" className="btn sm" disabled={busy} onClick={() => run(o.id, false)} aria-label={`Remove ${o.name}`}>Remove</button>
              </li>
            ))}
          </ul>
        ) : (
          <span className="small muted">Nobody yet: only admins can open them.</span>
        )}
        <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
          <label className="sr-only" htmlFor="oo-pick">Person to add</label>
          <select id="oo-pick" value={pick} onChange={(e) => setPick(e.target.value)} style={{ flex: 1, minWidth: 0 }} disabled={!left.length}>
            <option value="">{left.length ? "Choose a team lead or backend person…" : "Everyone who can be added is listed"}</option>
            {left.map((c) => <option key={c.id} value={c.id}>{c.name} ({ROLES[c.role as keyof typeof ROLES]?.label ?? c.role})</option>)}
          </select>
          <button type="button" className="btn" disabled={!pick || busy} onClick={() => run(pick, true)}>Add</button>
        </div>
        {err ? <div className="small vault-err" role="alert">{err}</div> : null}
      </div>
    </div>
  );
}
