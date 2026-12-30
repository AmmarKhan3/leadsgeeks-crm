"use client";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { Icon } from "@/components/icons";
import { CHANNELS, SUMMARY_MAX, channelLabel, type Channel } from "@/lib/followups-core";
import { editFollowUp, followUpVersions, logFollowUp, removeFollowUp, type FuResult } from "./followup-actions";
import { EditLink, EditedMark, focusEdit, mountEdit, setEditOpen, useEditOpen } from "./note-edit";
import "./followups.css";

const ICON: Record<Channel, string> = { call: "phone", sms: "message", email: "mail" };

/** Call / SMS / Email, as radios (arrow keys move between them). */
function ChannelSwitch({ value, onChange, label }: { value: Channel; onChange: (c: Channel) => void; label: string }) {
  return (
    <div className="modeseg fu-switch" role="radiogroup" aria-label={label}>
      {CHANNELS.map(([k, l]) => (
        <label key={k}>
          <input type="radio" name="channel" value={k} checked={value === k} onChange={() => onChange(k)} className="sr-only" />
          <Icon n={ICON[k]} /> {l}
        </label>
      ))}
    </div>
  );
}

/** A fresh key for a form (a UUID). */
function newKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * The form: how, the day (today by default, up to 7 days back), and what was talked about. Each form has its own
 * key, so a double click or a retry saves once; after a save the form clears and gets a new key.
 */
export function FollowUpForm({ accountId, today, min }: { accountId: string; today: string; min: string }) {
  const [channel, setChannel] = useState<Channel>("call");
  const [day, setDay] = useState(today);
  const [summary, setSummary] = useState("");
  // made at the first press and kept until a save succeeds: a double click or a retry sends the same key
  const key = useRef<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // a fresh form after each save (the page itself is refreshed by the server)
  const [result, action, pending] = useActionState<FuResult | null, FormData>(async (prev, fd) => {
    const r = await logFollowUp(accountId, prev, fd);
    if (r.ok) {
      key.current = null;
      setChannel("call");
      setSummary("");
      setDay(today);
      setSaid("Contact logged.");
    }
    return r;
  }, null);
  const outOfRange = day < min || day > today;
  // marks the form as ready once its code has loaded (before that, typing would not reach it)
  const formEl = useRef<HTMLFormElement>(null);
  useEffect(() => formEl.current?.setAttribute("data-ready", ""), []);
  return (
    <form
      action={(fd: FormData) => {
        fd.set("key", (key.current ??= newKey()));
        action(fd);
      }}
      ref={formEl}
      className="fu-form"
      aria-busy={pending}
      onChange={() => setSaid(null)}
    >
      <div className="fu-row">
        <ChannelSwitch value={channel} onChange={setChannel} label="How you reached out" />
        <div className="field fu-day">
          <label htmlFor="fu-day">Date</label>
          <input type="date" id="fu-day" name="on" value={day} min={min} max={today} required onChange={(e) => setDay(e.target.value)} aria-describedby="fu-day-hint" />
          <span id="fu-day-hint" className="faint small">Up to 7 days back</span>
        </div>
      </div>
      <div className="field">
        <label htmlFor="fu-summary">Summary</label>
        <textarea id="fu-summary" name="summary" required maxLength={SUMMARY_MAX} rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="What did you talk about? A sentence or two is enough." />
      </div>
      <div className="row">
        <button type="submit" className="btn primary" disabled={pending || !summary.trim() || outOfRange}>{pending ? "Saving…" : "Log contact"}</button>
        <span role="status" aria-live="polite" className="small">
          {outOfRange ? <span className="vault-err">Pick a day from the last 7 days. It can&apos;t be in the future.</span> : result && !result.ok && !pending ? <span className="vault-err">{result.error}</span> : said ? <span className="tag-done"><Icon n="check" size={13} /> {said}</span> : null}
        </span>
      </div>
    </form>
  );
}

export type FuEntry = {
  id: string;
  channel: Channel;
  summary: string;
  edited_at: string | null;
  removed: boolean;
};

/**
 * One contact's text. For its author it becomes an edit box (how and summary; the day never changes), with the same
 * Edit link, store and "Edited" mark as notes. Admins can remove a contact logged by mistake, after confirming.
 */
export function FollowUpText({ accountId, entry, canEdit, canOpenVersions }: { accountId: string; entry: FuEntry; canEdit: boolean; canOpenVersions: boolean }) {
  const editing = useEditOpen(entry.id);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => mountEdit(entry.id), [entry.id]);
  const status = <span role="status" aria-live="polite" className={said ? "small tag-done edit-said" : "sr-only"}>{said ? <><Icon n="check" size={13} /> {said}</> : null}</span>;
  const mark = entry.edited_at ? <EditedMark noteId={entry.id} editedAt={entry.edited_at} isPrivate={false} canOpen={canOpenVersions} load={() => followUpVersions(entry.id)} /> : null;
  if (!editing || !canEdit) {
    return (
      <>
        <p className="fu-text">{entry.summary}</p>
        {mark}
        {status}
      </>
    );
  }
  return (
    <Editor
      accountId={accountId}
      entry={entry}
      onDone={(msg) => {
        setSaid(msg);
        setEditOpen(entry.id, false);
        focusEdit(entry.id);
      }}
    />
  );
}

export function FollowUpEditLink({ id }: { id: string }) {
  return <EditLink noteId={id} />;
}

function Editor({ accountId, entry, onDone }: { accountId: string; entry: FuEntry; onDone: (said: string | null) => void }) {
  // what they started from, exactly as stored: the server refuses the save if it changed since (another tab)
  const from = entry.summary;
  const start = from.replace(/\r\n/g, "\n");
  const [text, setText] = useState(start);
  const [channel, setChannel] = useState<Channel>(entry.channel);
  const [asking, setAsking] = useState(false);
  const [result, action, pending] = useActionState<FuResult | null, FormData>(editFollowUp.bind(null, accountId, entry.id), null);
  const box = useRef<HTMLTextAreaElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const dirty = text.trim() !== start.trim() || channel !== entry.channel;
  const empty = !text.trim();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);
  useEffect(() => {
    if (result?.ok) onDone(result.changed ? "Saved." : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
  const cancel = () => {
    if (dirty && !asking) return setAsking(true);
    onDone(null);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || pending) return;
    e.preventDefault();
    if (asking) {
      setAsking(false);
      box.current?.focus();
    } else cancel();
  };
  return (
    <form id={`edit-${entry.id}-box`} action={action} className="note-edit fu-edit" onKeyDown={onKey} aria-busy={pending}>
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="from_channel" value={entry.channel} />
      <ChannelSwitch value={channel} onChange={setChannel} label="How you reached out" />
      <div className="textwrap">
        <textarea ref={box} name="summary" required maxLength={SUMMARY_MAX} aria-label="Edit the summary" rows={Math.min(8, Math.max(3, text.split("\n").length + 1))} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {asking ? (
        <div className="edit-ask small" role="alertdialog" aria-label="Discard your changes?">
          <span>Discard your changes?</span>
          <button type="button" className="btn sm primary danger-fill" onClick={() => onDone(null)}>Discard</button>
          <button type="button" ref={keep} className="btn sm" onClick={() => { setAsking(false); box.current?.focus(); }}>Keep editing</button>
        </div>
      ) : (
        <div className="row">
          {dirty ? (
            <button type="submit" className="btn primary sm" disabled={pending || empty}>{pending ? "Saving…" : "Save"}</button>
          ) : (
            <button type="button" className="btn primary sm" onClick={() => onDone(null)}>Save</button>
          )}
          <button type="button" className="btn sm ghost" onClick={cancel} disabled={pending}>Cancel</button>
          <span role="status" aria-live="polite" className="small">
            {empty ? <span className="vault-err">The summary can&apos;t be empty.</span> : result && !result.ok && !pending ? <span className="vault-err">{result.error}</span> : null}
          </span>
        </div>
      )}
    </form>
  );
}

/** Admins: remove a contact logged by mistake, after confirming. It is kept, marked removed, and stops counting. */
export function RemoveFollowUp({ accountId, id, label }: { accountId: string; id: string; label: string }) {
  const [asking, setAsking] = useState(false);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // the safe choice has the focus, as in "Discard your changes?": Enter twice never removes anything
  const keep = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);
  if (!asking)
    return (
      <>
        <button type="button" ref={opener} className="link small pinlink" onClick={() => setAsking(true)} aria-label={`Remove ${label}`}><Icon n="trash" /> Remove</button>
        {error ? <span className="small vault-err" role="alert">{error}</span> : null}
      </>
    );
  return (
    <span className="edit-ask small fu-ask" role="alertdialog" aria-label="Remove this contact?" onKeyDown={(e) => { if (e.key === "Escape") { setAsking(false); requestAnimationFrame(() => opener.current?.focus()); } }}>
      <span>Remove this contact? It stops counting, and only admins will still see it.</span>
      <button type="button" className="btn sm primary danger-fill" disabled={busy} onClick={() => start(async () => {
        let r: Awaited<ReturnType<typeof removeFollowUp>>;
        try {
          r = await removeFollowUp(accountId, id);
        } catch {
          r = { ok: false, error: "It wasn't removed. Try again." };
        }
        setError(r.ok ? null : r.error);
        setAsking(false);
        if (!r.ok) requestAnimationFrame(() => opener.current?.focus());
      })}>{busy ? "Removing…" : "Remove"}</button>
      <button type="button" ref={keep} className="btn sm" disabled={busy} onClick={() => { setAsking(false); requestAnimationFrame(() => opener.current?.focus()); }}>Keep</button>
    </span>
  );
}

export { channelLabel };
