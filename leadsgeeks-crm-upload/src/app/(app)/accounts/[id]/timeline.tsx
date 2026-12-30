"use client";
import { useState, useTransition } from "react";
import { Person, Pill } from "@/components/ui";
import { Icon } from "@/components/icons";
import type { Role } from "@/lib/constants";
import { groupByDay, type Cursor, type TimelineItem } from "@/lib/timeline-core";
import { loadTimeline } from "./timeline-actions";
import { Tagged } from "@/components/tagged";
import type { TagPerson } from "@/lib/mentions-core";

import { COMPANY_TZ as TZ } from "@/lib/schedule";
const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const TONE: Record<string, string> = { Details: "info", Contacts: "info", Status: "accent", Access: "ok", Logins: "dark", Team: "warn", Approval: "bad", Reports: "muted", Account: "muted", Notes: "info" };

/** The client Timeline: newest first, grouped by day, with who and when; "Show older" loads the next page. */
export function Timeline({ accountId, filter, initial, people }: { accountId: string; filter: string; initial: { items: TimelineItem[]; next: Cursor }; people: TagPerson[] }) {
  const [items, setItems] = useState(initial.items);
  const [next, setNext] = useState(initial.next);
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  const more = () =>
    start(async () => {
      setErr("");
      const res = await loadTimeline(accountId, filter, next);
      if (!res.ok) return setErr(res.error);
      setItems((old) => {
        const have = new Set(old.map((i) => i.key));
        return [...old, ...res.items.filter((i) => !have.has(i.key))];
      });
      setNext(res.next);
    });
  const groups = groupByDay(items, (iso) => dayFmt.format(new Date(iso)));
  return (
    <>
      {groups.map((g) => (
        <section key={g.day} className="tl-day" aria-label={g.day}>
          <h4 className="tl-date">{g.day}</h4>
          <ol className="tl-list">
            {g.items.map((i) => (
              <li key={i.key} className="tl-item">
                <time className="mono tl-time" dateTime={i.at}>{timeFmt.format(new Date(i.at))}</time>
                <span className="tl-who"><Person name={i.by?.name ?? "CRM"} role={(i.by?.role ?? null) as Role | null} size="sm" /></span>
                <span className="tl-what">
                  <Pill tone={TONE[i.label] ?? "muted"} plain>{i.label}</Pill> <b>{i.text}</b>{" "}
                  {i.files ? <span className="tl-files" title={`${i.files} file${i.files === 1 ? "" : "s"} attached`}><Icon n="paperclip" size={13} /><span className="sr-only">with </span>{i.files}<span className="sr-only"> file{i.files === 1 ? "" : "s"}</span></span> : null}{" "}
                  {i.from || i.to ? (
                    <span className="sub">
                      {i.from ? <><s className="muted">{i.from}</s> → </> : null}
                      <span>{i.group === "notes" ? <Tagged text={i.to} people={people} /> : i.to}</span>
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {err ? <div className="card-b small vault-err" role="alert">{err}</div> : null}
      {next ? (
        <div className="card-b" style={{ textAlign: "center" }}>
          <button type="button" className="btn sm" onClick={more} disabled={busy}>{busy ? "Loading…" : "Show older"}</button>
        </div>
      ) : items.length ? (
        <div className="card-b faint small" style={{ textAlign: "center" }}>That&apos;s everything.</div>
      ) : null}
    </>
  );
}
