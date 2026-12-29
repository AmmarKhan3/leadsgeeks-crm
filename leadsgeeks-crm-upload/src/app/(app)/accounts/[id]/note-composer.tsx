"use client";
import { useActionState, useId, useMemo, useState } from "react";
import { Avatar } from "@/components/ui";
import { Icon } from "@/components/icons";
import type { Role } from "@/lib/constants";
import { leadToTell, tagRecipients, type Tag, type TagPerson } from "@/lib/mentions-core";
import { postNote, type NoteResult } from "./actions";
import { AttachTray, useAttachments, useDropAndPaste } from "./attachments";
import { TagField, listNames } from "./tag-field";

/**
 * The team note and request box (the @tagging box itself is TagField, shared with Edit). Typing "@" opens a list of the people who can open this client; under the box it
 * says who will be told, and warns about tags that will reach nobody. The server decides who is notified (same
 * matching, mentions-core) and its answer is shown after posting.
 */
export function NoteComposer({ accountId, me, people, assignable, leadId }: {
  accountId: string;
  me: { id: string; name: string; role: Role };
  people: TagPerson[];
  assignable: { id: string; label: string }[];
  /** the client's team lead (accounts.lead_id): told about requests to backend people (leadToTell) */
  leadId: string | null;
}) {
  const box = useAttachments(accountId);
  const dnd = useDropAndPaste(box);
  const [result, action, pending] = useActionState<NoteResult | null, FormData>(postNote.bind(null, accountId), null);
  const [kind, setKind] = useState<"note" | "request">("note");
  const [body, setBody] = useState("");
  const [assignee, setAssignee] = useState("");
  const uid = useId();

  // after a successful post: empty the box (the server's answer stays on screen; React resets the date field)
  const [seen, setSeen] = useState<number | null>(null);
  if (result && result.at !== seen) {
    setSeen(result.at);
    if (result.ok) {
      setBody("");
      setAssignee("");
      box.clear();
    }
  }

  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  // the same rules as the server: the assignee, the client's team lead for a request to a backend person, the tagged
  const willNotify = (tags: Tag[]) => {
    const tagged = tagRecipients(tags);
    const picked = kind === "request" && assignee ? byId.get(assignee) : undefined;
    const a = picked && picked.id !== me.id && picked.active && picked.canSee ? picked : undefined;
    const lead = leadToTell({ kind, isPrivate: false, meId: me.id, assignee: picked, lead: leadId ? byId.get(leadId) : null, tagged });
    const order = [...(a ? [a.id] : []), ...(lead ? [lead] : []), ...tagged.filter((x) => x !== a?.id && x !== lead)];
    const names = order.map((id) => (id === lead ? `${byId.get(id)?.name ?? "the team lead"} (team lead)` : byId.get(id)?.name ?? "someone"));
    return names.length ? <span className="tag-will"><Icon n="bell" size={13} /> Will notify {listNames(names)}</span> : <span className="faint">Visible to everyone on this account. Type @ to tag a teammate; they get a notification.</span>;
  };

  return (
    <form action={action} className="composer2">
      <Avatar name={me.name} role={me.role} />
      <div className="body">
        <div className="modeseg" role="radiogroup" aria-label="Note or request">
          <label style={{ cursor: "pointer" }}><input type="radio" name="kind" value="note" checked={kind === "note"} onChange={() => setKind("note")} className="sr-only" /><Icon n="message" /> Note</label>
          <label style={{ cursor: "pointer" }}><input type="radio" name="kind" value="request" checked={kind === "request"} onChange={() => setKind("request")} className="sr-only" /><Icon n="check" /> Request</label>
        </div>
        <div className="reqfields">
          <div className="field">
            <label htmlFor={`${uid}-to`}>Assign to (for requests)</label>
            <select id={`${uid}-to`} name="assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">—</option>
              {assignable.map((u) => (
                <option key={u.id} value={u.id}>{u.label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${uid}-due`}>Due (optional)</label>
            <input type="date" id={`${uid}-due`} name="due_on" />
          </div>
        </div>
        <TagField
          value={body}
          setValue={setBody}
          people={people}
          meId={me.id}
          notice={willNotify}
          zone={dnd.zone}
          over={dnd.over}
          textarea={{
            id: "c-text",
            name: "body",
            required: true,
            placeholder: "Add a note for the team (type @ to tag someone), or describe what you need and pick who should do it.",
            "aria-label": "Note or request",
            onPaste: dnd.onPaste,
          }}
          between={
            <>
              <AttachTray box={box} inputId={`${uid}-files`} disabled={pending} />
              {box.ready.map((id) => <input key={id} type="hidden" name="file_id" value={id} />)}
            </>
          }
        />
        <div className="row">
          <button type="submit" className="btn primary sm" disabled={pending || box.busy}>{pending ? "Posting…" : box.busy ? "Waiting for files…" : "Post"}</button>
          <span role="status" aria-live="polite" className="small">
            {result && !pending ? (result.ok ? <span className="tag-done"><Icon n="check" size={13} /> Posted. {result.notified.length ? `Notified ${listNames(result.notified)}.` : "Nobody was notified."}</span> : <span className="vault-err">{result.error}</span>) : null}
          </span>
        </div>
      </div>
    </form>
  );
}

/** Private notes: only the author ever sees them (and their files). No tagging: nobody else could read the note. */
export function PrivateComposer({ accountId, me }: { accountId: string; me: { id: string; name: string; role: Role } }) {
  const [result, action, pending] = useActionState<NoteResult | null, FormData>(postNote.bind(null, accountId), null);
  const [body, setBody] = useState("");
  const box = useAttachments(accountId);
  const dnd = useDropAndPaste(box);
  const uid = useId();
  const [seen, setSeen] = useState<number | null>(null);
  if (result && result.at !== seen) {
    setSeen(result.at);
    if (result.ok) {
      setBody("");
      box.clear();
    }
  }
  return (
    <form action={action} className="composer2">
      <Avatar name={me.name} role={me.role} />
      <div className="body">
        <input type="hidden" name="kind" value="note" />
        <input type="hidden" name="is_private" value="1" />
        <div className={`textwrap ${dnd.over ? "drop-on" : ""}`} {...dnd.zone}>
          <textarea name="body" required value={body} onChange={(e) => setBody(e.target.value)} onPaste={dnd.onPaste} aria-label="Private note" placeholder="A note just for you: reminders, impressions, things to bring up next call…" />
          {dnd.over ? <div className="drop-hint" aria-hidden="true"><Icon n="paperclip" /> Drop to attach</div> : null}
        </div>
        <AttachTray box={box} inputId={`${uid}-files`} disabled={pending} />
        {box.ready.map((id) => <input key={id} type="hidden" name="file_id" value={id} />)}
        <div className="row">
          <button type="submit" className="btn primary sm" disabled={pending || box.busy}><Icon n="lock" /> {pending ? "Saving…" : box.busy ? "Waiting for files…" : "Save private note"}</button>
          <span role="status" aria-live="polite" className="small">
            {result && !pending ? (result.ok ? <span className="tag-done"><Icon n="check" size={13} /> Saved. Only you can see it.</span> : <span className="vault-err">{result.error}</span>) : <span className="faint">Only you can see this, and its files.</span>}
          </span>
        </div>
      </div>
    </form>
  );
}
