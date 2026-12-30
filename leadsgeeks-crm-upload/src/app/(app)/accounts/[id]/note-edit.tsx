"use client";
import { useActionState, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "@/components/icons";
import { Modal } from "@/components/modal";
import { fmtEastern } from "@/lib/format";
import { newlyTagged, toldBefore, type Tag, type TagPerson } from "@/lib/mentions-core";
import { editNote, noteVersions, type EditResult } from "./actions";
import { TagField, listNames } from "./tag-field";

// Which notes are open for editing. The Edit link (beside Pin, or on a request card) and the text it edits sit in
// different parts of the page, so they share this small store, keyed by note id.
const open = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version++;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const useOpen = (id: string) => {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return open.has(id);
};
const setOpen = (id: string, on: boolean) => {
  if (on) open.add(id);
  else {
    open.delete(id);
    drafts.delete(id);
  }
  emit();
};
// An open box's state, kept here and not in the component, so it survives the note moving on the page (an open
// request that someone finishes moves from "Open requests" to History, which mounts it afresh): the text they
// started from (exactly as stored), what they typed, and whether the request was already finished when they picked
// Edit.
type Draft = { from: string; text: string; openedDone: boolean };
const drafts = new Map<string, Draft>();
const draftFor = (id: string, body: string, done: boolean): Draft => {
  let d = drafts.get(id);
  if (!d) drafts.set(id, (d = { from: body, text: body.replace(/\r\n/g, "\n"), openedDone: done }));
  return d;
};
/** The request was finished when Edit was picked and has been reopened since: start the box from the current text. */
const restart = (id: string, body: string): Draft => {
  const d: Draft = { from: body, text: body.replace(/\r\n/g, "\n"), openedDone: false };
  drafts.set(id, d);
  return d;
};
const keepText = (id: string, text: string) => {
  const d = drafts.get(id);
  if (d) d.text = text;
};
// How many copies of each note's text are on the page. When the last goes (another tab, another client), the box
// is forgotten; checked a moment later, so a note that only moved (or a refresh of the same page) keeps its box.
const mounted = new Map<string, number>();
const mount = (id: string) => {
  mounted.set(id, (mounted.get(id) ?? 0) + 1);
  return () => {
    mounted.set(id, (mounted.get(id) ?? 1) - 1);
    setTimeout(() => {
      if ((mounted.get(id) ?? 0) > 0) return;
      mounted.delete(id);
      drafts.delete(id);
      if (open.delete(id)) emit();
    }, 0);
  };
};
const editId = (noteId: string) => `edit-${noteId}`;
const focusEdit = (noteId: string) => requestAnimationFrame(() => document.getElementById(editId(noteId))?.focus());
// The same store, Edit link and "Edited" mark serve the follow-ups tab (followups.tsx): one way of editing.
export { useOpen as useEditOpen, setOpen as setEditOpen, mount as mountEdit, focusEdit };

/** "Edit", a small quiet link shown only to the note's author. */
export function EditLink({ noteId, label = "Edit" }: { noteId: string; label?: string }) {
  const on = useOpen(noteId);
  return (
    <button type="button" id={editId(noteId)} className="link small pinlink editlink" aria-expanded={on} aria-controls={`${editId(noteId)}-box`} onClick={() => setOpen(noteId, !on)} disabled={on}>
      <Icon n="edit" /> {label}
    </button>
  );
}

/**
 * The note's text, which becomes an edit box when its author picks Edit. Only the text changes: kind, assignee, due
 * date, privacy, pin, files and the note's place in the list stay as they are. Escape cancels (asking first when
 * the text was changed); focus goes back to Edit after Save or Cancel.
 */
export function EditableText({ accountId, noteId, body, kind, isPrivate, done, people, meId, assignee, leadId, earlier, children }: {
  accountId: string;
  noteId: string;
  body: string;
  kind: "note" | "request";
  isPrivate: boolean;
  /** a finished request: it must be reopened before it can be edited */
  done: boolean;
  people: TagPerson[];
  meId: string;
  assignee: string | null;
  leadId: string | null;
  /** every earlier text of the note, oldest first (the author can read them): who was already told */
  earlier: string[];
  children: React.ReactNode;
}) {
  const editing = useOpen(noteId);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => mount(noteId), [noteId]);
  // one live region that stays on the page, so screen readers hear "Saved"
  const status = <span role="status" aria-live="polite" className={said ? "small tag-done edit-said" : "sr-only"}>{said ? <><Icon n="check" size={13} /> {said}</> : null}</span>;
  if (!editing) {
    return (
      <>
        {children}
        {status}
      </>
    );
  }
  // A request already finished when Edit was picked says so. If someone finishes it while the box is open, the box
  // and the typed text stay, with the server's message.
  // The message shows only while the request is finished now: once it is reopened (Reopen, without pressing OK), the
  // box opens from the current text, and finishing it again then keeps the box and the typed text.
  let draft = draftFor(noteId, body, done);
  if (draft.openedDone && !done) draft = restart(noteId, body);
  if (draft.openedDone) {
    return (
      <>
        {children}
        <div id={`${editId(noteId)}-box`} className="edit-blocked small" role="alert">
          This request is finished. Reopen it first, then you can edit it.
          <button type="button" className="link small" onClick={() => { setOpen(noteId, false); focusEdit(noteId); }}>OK</button>
        </div>
        {status}
      </>
    );
  }
  return (
    <Editor
      {...{ accountId, noteId, draft, done, kind, isPrivate, people, meId, assignee, leadId, earlier }}
      onDone={(msg) => {
        setSaid(msg);
        setOpen(noteId, false);
        focusEdit(noteId);
      }}
    />
  );
}

function Editor({ accountId, noteId, draft, done, kind, isPrivate, people, meId, assignee, leadId, earlier, onDone }: {
  accountId: string;
  noteId: string;
  draft: Draft;
  /** the request is finished now (someone finished it while the box was open) */
  done: boolean;
  kind: "note" | "request";
  isPrivate: boolean;
  people: TagPerson[];
  meId: string;
  assignee: string | null;
  leadId: string | null;
  earlier: string[];
  onDone: (said: string | null) => void;
}) {
  // the text they started from, exactly as stored: the server refuses the save if the note changed since (another
  // tab). The box works on the LF form (a textarea's value and caret positions use LF; a posted note is stored with
  // CRLF), and spaces at the ends do not count, as when posting.
  const from = draft.from;
  const start = from.replace(/\r\n/g, "\n");
  const [text, setTextState] = useState(draft.text);
  const setText = (v: string) => {
    keepText(noteId, v);
    setTextState(v);
  };
  const [asking, setAsking] = useState(false);
  const [result, action, pending] = useActionState<EditResult | null, FormData>(editNote.bind(null, accountId, noteId), null);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const dirty = text.trim() !== start.trim();
  const empty = !text.trim();

  // focus the box with the caret at the end when it opens
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);

  // a saved edit closes the box and says so beside the note
  useEffect(() => {
    if (result?.ok) onDone(!result.changed ? null : result.notified.length ? `Saved. Notified ${listNames(result.notified)}.` : "Saved.");
    // onDone is a new function each render; the result is what matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  // who was told already (the same rule as the server): the assignee, the team lead for a backend request, and anyone
  // tagged in an earlier text; only people the edit newly tags will hear about it
  const told = useMemo(
    () => toldBefore({ authorId: meId, kind, assignee: assignee ? byId.get(assignee) : null, lead: leadId ? byId.get(leadId) : null, earlier, people }),
    [meId, kind, assignee, leadId, earlier, people, byId],
  );
  const notice = (tags: Tag[]) => {
    const names = newlyTagged(tags, told).map((id) => byId.get(id)?.name ?? "someone");
    return names.length ? <span className="tag-will"><Icon n="bell" size={13} /> Will notify {listNames(names)}</span> : <span className="faint">Only people you newly tag are told about an edit.</span>;
  };

  const cancel = () => {
    if (dirty && !asking) return setAsking(true);
    onDone(null);
  };
  // Escape cancels, asking first when the text was changed; Escape while asking means keep editing
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || pending) return;
    e.preventDefault();
    if (asking) {
      setAsking(false);
      box.current?.focus();
    } else cancel();
  };

  const textareaProps = {
    name: "body",
    required: true,
    "aria-label": isPrivate ? "Edit your private note" : kind === "request" ? "Edit your request" : "Edit your note",
    rows: Math.min(10, Math.max(3, text.split("\n").length + 1)),
  };
  return (
    <form id={`${editId(noteId)}-box`} action={action} className="note-edit" onKeyDown={onKey} aria-busy={pending}>
      <input type="hidden" name="from" value={from} />
      {isPrivate ? (
        <div className="textwrap">
          <textarea {...textareaProps} ref={box} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      ) : (
        <TagField value={text} setValue={setText} people={people} meId={meId} notice={notice} textarea={textareaProps} onInput={(el) => (box.current = el)} />
      )}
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
            {empty ? <span className="vault-err">The text can&apos;t be empty.</span> : result && !result.ok && !pending ? <span className="vault-err">{result.error}</span> : done && !pending ? <span className="vault-err">This request is finished. Reopen it first, then you can edit it.</span> : null}
          </span>
        </div>
      )}
    </form>
  );
}

/**
 * "Edited" with the date and time, for everyone who can read the note. For the note's author (and admins, for a
 * team note) it opens the earlier versions; the database decides who may read them.
 */
export type VersionsResult = { ok: true; versions: { body: string; written_at: string; replaced_at: string; by: string | null; label?: string }[] } | { ok: false; error: string };

export function EditedMark({ noteId, editedAt, canOpen, isPrivate, load }: {
  noteId: string;
  editedAt: string;
  canOpen: boolean;
  isPrivate: boolean;
  /** where the earlier versions come from (a note's, by default) */
  load?: () => Promise<VersionsResult>;
}) {
  const [show, setShow] = useState(false);
  const when = fmtEastern(editedAt);
  if (!canOpen) return <span className="edited faint small">· Edited <time dateTime={editedAt}>{when}</time></span>;
  return (
    <>
      <button type="button" className="link small edited" aria-haspopup="dialog" onClick={() => setShow(true)}>· Edited <time dateTime={editedAt}>{when}</time><span className="sr-only">. Show earlier versions</span></button>
      {show ? <Versions load={load ?? (() => noteVersions(noteId))} editedAt={editedAt} isPrivate={isPrivate} onClose={() => setShow(false)} /> : null}
    </>
  );
}

function Versions({ load, editedAt, isPrivate, onClose }: { load: () => Promise<VersionsResult>; editedAt: string; isPrivate: boolean; onClose: () => void }) {
  const [state, setState] = useState<VersionsResult | null>(null);
  useEffect(() => {
    let live = true;
    load().then(
      (r) => live && setState(r),
      () => live && setState({ ok: false, error: "The earlier versions couldn't be loaded. Try again." }),
    );
    return () => {
      live = false;
    };
    // loaded once, when the window opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Modal title="Earlier versions" onClose={onClose}>
      <p className="small muted" style={{ marginTop: 0 }}>Last edited {fmtEastern(editedAt)}. Newest first. {isPrivate ? "Only you can see these" : "Only the author and admins can see these"}, and nobody can change or remove them.</p>
      {!state ? (
        <p className="small muted" role="status">Loading…</p>
      ) : !state.ok ? (
        <p className="small vault-err" role="alert">{state.error}</p>
      ) : !state.versions.length ? (
        <p className="small muted">No earlier versions.</p>
      ) : (
        <ol className="versions">
          {state.versions.map((v, i) => (
            <li key={i}>
              <div className="small faint">{v.label ? <b>{v.label} · </b> : null}Written {fmtEastern(v.written_at)} · replaced {fmtEastern(v.replaced_at)}{v.by ? ` by ${v.by}` : ""}</div>
              <p style={{ whiteSpace: "pre-wrap", margin: "4px 0 0" }}>{v.body}</p>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}
