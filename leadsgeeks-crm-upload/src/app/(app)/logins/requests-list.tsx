"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { Icon } from "@/components/icons";
import { fmtDateTime } from "@/lib/format";
import { timeOfDay } from "@/lib/vault-core";
import type { LoginRequest } from "@/lib/vault";
import { decideRequest, endRequest } from "./actions";

/** What happened to a request, in words. `now` is passed in so the server and the browser agree. */
export function outcome(r: LoginRequest, now: number): { text: string; tone: "ok" | "warn" | "bad" | "muted" } {
  const by = r.decider?.name ?? "an admin";
  if (r.status === "pending") return { text: "Waiting for an admin", tone: "warn" };
  if (r.status === "declined") return { text: `Declined by ${by}`, tone: "bad" };
  if (r.status === "approved") {
    if (r.expires_at && Date.parse(r.expires_at) > now) return { text: `Approved by ${by} · open until ${timeOfDay(r.expires_at)}`, tone: "ok" };
    return { text: `Approved by ${by} · ran out ${r.expires_at ? timeOfDay(r.expires_at) : ""}`, tone: "muted" };
  }
  const why: Record<string, string> = {
    done: "Ended early (I'm done)",
    expired: "Ran out after 1 hour",
    cancelled: "Cancelled",
    reassigned: "Closed: no longer the CS owner",
    "role changed": "Closed: role changed",
    deactivated: "Closed: person deactivated",
  };
  const base = why[r.ended_reason ?? ""] ?? (r.status === "cancelled" ? "Cancelled" : "Ended");
  return { text: r.decided_at && r.status === "ended" ? `${base} · approved by ${by}` : base, tone: "muted" };
}

export function RequestsList({ requests, admin, meId, now }: { requests: LoginRequest[]; admin: boolean; meId: string; now: number }) {
  if (!requests.length)
    return (
      <div className="card">
        <div className="empty">
          <Icon n="lock" />
          <h4>No password requests</h4>
          <p>{admin ? "When Customer Success asks for a client's passwords, the request shows here for you to approve or decline." : "When you ask for a client's passwords, the request and the admin's answer show here."}</p>
        </div>
      </div>
    );
  return (
    <div className="card">
      <div className="tablewrap">
        <table className="tbl vault-tbl">
          <thead>
            <tr>
              {admin ? <th scope="col">Who</th> : null}
              <th scope="col">Client</th>
              <th scope="col">Reason</th>
              <th scope="col">Asked at</th>
              <th scope="col">Outcome</th>
            </tr>
          </thead>
          <tbody>
            {requests.map((r) => <RequestRow key={r.id} r={r} admin={admin} mine={r.requested_by === meId} now={now} />)}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RequestRow({ r, admin, mine, now }: { r: LoginRequest; admin: boolean; mine: boolean; now: number }) {
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState("");
  const o = outcome(r, now);
  const open = r.status === "approved" && r.expires_at && Date.parse(r.expires_at) > now;
  const decide = (approve: boolean) =>
    start(async () => {
      const res = await decideRequest(r.id, approve);
      if (!res.ok) setMsg(res.error);
      else if (res.already) setMsg(`Already decided${res.by ? ` by ${res.by}` : ""}: ${res.status}.`);
    });
  const end = () =>
    start(async () => {
      const res = await endRequest(r.id, r.account_id);
      if (!res.ok) setMsg(res.error);
    });
  return (
    <tr>
      {admin ? <td data-label="Who"><b>{r.requester?.name ?? "Someone"}</b></td> : null}
      <td data-label="Client">
        <Link prefetch={false} href={`/accounts/${r.account_id}?tab=logins`} className="link">{r.account?.business ?? "Client"}</Link>
      </td>
      <td data-label="Reason" style={{ maxWidth: "38ch", wordBreak: "break-word" }}>{r.reason}</td>
      <td data-label="Asked at" className="mono" style={{ whiteSpace: "nowrap" }}>{fmtDateTime(r.requested_at)}</td>
      <td data-label="Outcome">
        <div className="stack" style={{ gap: 6 }}>
          <span className={`pill ${o.tone}`}>{o.text}</span>
          {r.status === "pending" && admin ? (
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => decide(true)} aria-label={`Approve ${r.requester?.name ?? ""}'s request for ${r.account?.business ?? "this client"}`}>
                <Icon n="check" /> Approve
              </button>
              <button type="button" className="btn sm danger" disabled={busy} onClick={() => decide(false)} aria-label={`Decline ${r.requester?.name ?? ""}'s request for ${r.account?.business ?? "this client"}`}>
                Decline
              </button>
            </span>
          ) : null}
          {mine && r.status === "pending" ? <button type="button" className="btn sm ghost" disabled={busy} onClick={end} style={{ alignSelf: "flex-start" }}>Cancel request</button> : null}
          {mine && open ? <button type="button" className="btn sm" disabled={busy} onClick={end} style={{ alignSelf: "flex-start" }}>I&apos;m done</button> : null}
          {r.decided_at && r.status !== "pending" ? <span className="small vault-sub">Decided {fmtDateTime(r.decided_at)}</span> : null}
          {msg ? <span className="small vault-err" role="alert">{msg}</span> : null}
        </div>
      </td>
    </tr>
  );
}
