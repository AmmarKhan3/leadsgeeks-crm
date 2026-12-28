"use client";
import { useActionState, useId, useMemo, useRef, useState } from "react";
import { Avatar } from "@/components/ui";
import { Icon } from "@/components/icons";
import type { Role } from "@/lib/constants";
import { leadToTell, readTags, suggest, tagAtCaret, tagProblem, tagRecipients, type Tag, type TagPerson } from "@/lib/mentions-core";
import { postNote, type NoteResult } from "./actions";
import { AttachTray, useAttachments, useDropAndPaste } from "./attachments";

const listNames = (names: string[]) => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/**
 * The team note and request box. Typing "@" opens a list of the people who can open this client; under the box it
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
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const uid = useId();
  const listId = `${uid}-tags`;

  // after a successful post: empty the box (the server's answer stays on screen; React resets the date field)
  const [seen, setSeen] = useState<number | null>(null);
  if (result && result.at !== seen) {
    setSeen(result.at);
    if (result.ok) {
      setBody("");
      setAssignee("");
      setCaret(0);
      box.clear();
    }
  }

  const typing = tagAtCaret(body, caret);
  const open = !!typing && closedAt !== typing.start;
  const options = useMemo(() => (open && typing ? suggest(people, typing.query) : []), [open, typing, people]);
  const showList = open && options.length > 0;
  const active = Math.min(sel, Math.max(options.length - 1, 0));

  const tags = useMemo(() => readTags(body, people, me.id), [body, people, me.id]);
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  // the same rules as the server: the assignee, the client's team lead for a request to a backend person, the tagged
  const willNotify = useMemo(() => {
    const tagged = tagRecipients(tags);
    const picked = kind === "request" && assignee ? byId.get(assignee) : undefined;
    const a = picked && picked.id !== me.id && picked.active && picked.canSee ? picked : undefined;
    const lead = leadToTell({ kind, isPrivate: false, meId: me.id, assignee: picked, lead: leadId ? byId.get(leadId) : null, tagged });
    const order = [...(a ? [a.id] : []), ...(lead ? [lead] : []), ...tagged.filter((x) => x !== a?.id && x !== lead)];
    return order.map((id) => (id === lead ? `${byId.get(id)?.name ?? "the team lead"} (team lead)` : byId.get(id)?.name ?? "someone"));
  }, [tags, kind, assignee, me.id, byId, leadId]);
  // one line per problem; a tag still being typed is left alone until the list closes
  const problems = useMemo(() => {
    const seenKeys = new Set<string>();
    return tags.filter((t) => {
      if (showList && typing && t.start === typing.start) return false;
      const key = `${t.status}|${t.text.toLowerCase()}`;
      if (!tagProblem(t) || seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });
  }, [tags, showList, typing]);

  // put the caret just after an inserted name (the textarea has the new text by the next frame)
  const place = (at: number) =>
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(at, at);
      setCaret(at);
    });
  const pick = (p: TagPerson) => {
    if (!typing) return;
    const insert = `@${p.name} `;
    const next = body.slice(0, typing.start) + insert + body.slice(caret).replace(/^\s/, "");
    setBody(next);
    setSel(0);
    place(typing.start + insert.length);
  };
  const replaceTag = (t: Tag, p: TagPerson) => {
    const insert = `@${p.name}`;
    const next = body.slice(0, t.start) + insert + body.slice(t.end);
    setBody(next);
    place(t.start + insert.length);
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!showList) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((active + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((active - 1 + options.length) % options.length);
    } else if (e.key === "Enter" || e.key === "Tab") {
      // picks a name; never posts the note
      e.preventDefault();
      pick(options[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setClosedAt(typing!.start);
    }
  };
  const track = (e: React.SyntheticEvent<HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart ?? 0);

  return (
    <form ref={form} action={action} className="composer2">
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
        <div className={`textwrap ${dnd.over ? "drop-on" : ""}`} {...dnd.zone}>
          <textarea
            ref={ta}
            id="c-text"
            name="body"
            required
            value={body}
            placeholder="Add a note for the team (type @ to tag someone), or describe what you need and pick who should do it."
            aria-label="Note or request"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showList}
            aria-controls={listId}
            aria-activedescendant={showList ? `${listId}-${active}` : undefined}
            aria-describedby={`${uid}-who`}
            onChange={(e) => {
              setBody(e.target.value);
              setCaret(e.target.selectionStart ?? 0);
              setSel(0);
              setClosedAt(null);
            }}
            onKeyDown={onKey}
            onKeyUp={track}
            onClick={track}
            onSelect={track}
            onBlur={() => typing && setClosedAt(typing.start)}
            onPaste={dnd.onPaste}
          />
          {dnd.over ? <div className="drop-hint" aria-hidden="true"><Icon n="paperclip" /> Drop to attach</div> : null}
          <ul id={listId} role="listbox" aria-label="People who can open this client" className="suggest tag-list" hidden={!showList}>
            {showList
              ? options.map((p, i) => (
                  <li
                    key={p.id}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className={i === active ? "on" : ""}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setSel(i)}
                    onClick={() => pick(p)}
                  >
                    <Avatar name={p.name} role={p.role as Role} size="sm" />
                    <span className="tl-name">{p.name}</span>
                    <span className="role">{p.role ? ROLE_LABEL[p.role] ?? p.role : ""}</span>
                  </li>
                ))
              : null}
          </ul>
        </div>
        <AttachTray box={box} inputId={`${uid}-files`} disabled={pending} />
        {box.ready.map((id) => <input key={id} type="hidden" name="file_id" value={id} />)}
        <div id={`${uid}-who`} className="tag-notes small">
          {willNotify.length ? <span className="tag-will"><Icon n="bell" size={13} /> Will notify {listNames(willNotify)}</span> : <span className="faint">Visible to everyone on this account. Type @ to tag a teammate; they get a notification.</span>}
          {problems.map((t) => (
            <div key={`${t.start}-${t.status}`} className="tag-problem" role="note">
              <span>{tagProblem(t)}</span>
              {t.options.map((p) => (
                <button key={p.id} type="button" className="chip tag-pick" onClick={() => replaceTag(t, p)}>@{p.name}</button>
              ))}
            </div>
          ))}
        </div>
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

const ROLE_LABEL: Record<string, string> = { admin: "Admin", lead: "Team Lead", cs: "Customer Success", backend: "Backend", sales: "Sales" };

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
