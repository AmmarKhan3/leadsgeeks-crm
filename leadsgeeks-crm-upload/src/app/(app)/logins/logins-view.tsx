"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icons";
import { Modal } from "@/components/modal";
import { CHECKLIST_ITEMS, LOGIN_URLS } from "@/lib/constants";
import { LOGIN_TYPES, isWebAddress, timeOfDay, typeForItem, type LoginType, type VaultAccess } from "@/lib/vault-core";
import type { AskState, VaultLogin } from "@/lib/vault";
import { askForPasswords, deleteLogin, endRequest, moveLogin, revealLogin, saveLogin, type RevealAction } from "./actions";

export type ClientGroup = {
  /** "other": a client who is not an account in the CRM (Other clients) */
  kind: "account" | "other";
  id: string;
  business: string;
  website: string | null;
  access: Exclude<VaultAccess, null>;
  ask: AskState;
  logins: VaultLogin[];
};

type Props = {
  groups: ClientGroup[];
  /** false until VAULT_ENCRYPTION_KEY is set: every way of saving is off */
  canSave: boolean;
  /** the Logins page shows search, type buttons and one heading per client; the client tab shows one client */
  layout: "page" | "client";
  /** open the add window for this checklist item at once (from the checklist's key icon) */
  addItem?: string | null;
  /** search text to start with (from the quick finder) */
  initialQ?: string;
  /** admins: where a login can be moved (CRM clients and other clients) */
  moveTargets?: MoveTargets;
};

export type MoveTargets = { accounts: { id: string; business: string }[]; others: { id: string; name: string }[] };
type Show = "all" | "account" | "other";

const OFF = "Saving logins is not switched on yet.";

export function LoginsView({ groups, canSave, layout, addItem, initialQ, moveTargets }: Props) {
  const [q, setQ] = useState(initialQ ?? "");
  const [type, setType] = useState<LoginType | "all">("all");
  const [show, setShow] = useState<Show>("all");
  const hasOther = groups.some((g) => g.kind === "other");
  const [edit, setEdit] = useState<{ group: ClientGroup; login?: VaultLogin; itemKey?: string | null } | null>(
    addItem && groups[0] && canSave ? { group: groups[0], itemKey: addItem } : null,
  );
  const [ask, setAsk] = useState<ClientGroup | null>(null);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return groups
      .filter((g) => show === "all" || g.kind === show)
      .map((g) => {
        const clientHit = !!t && (g.business.toLowerCase().includes(t) || (g.website ?? "").toLowerCase().includes(t));
        const logins = g.logins.filter(
          (l) => (type === "all" || l.type === type) && (!t || clientHit || l.username.toLowerCase().includes(t) || l.name.toLowerCase().includes(t) || l.type.toLowerCase().includes(t)),
        );
        return { ...g, logins, hit: clientHit };
      })
      .filter((g) => g.logins.length || (layout === "client") || (!t && type === "all") || g.hit);
  }, [groups, q, type, layout, show]);

  const total = groups.reduce((n, g) => n + g.logins.length, 0);

  return (
    <div className="stack" style={{ gap: 14 }}>
      {layout === "page" ? (
        <div className="card">
          <div className="card-b stack" style={{ gap: 10 }}>
            <div className="filters">
              <label className="sr-only" htmlFor="vault-q">Search logins</label>
              <input id="vault-q" className="search" type="search" placeholder={hasOther ? "Search by client, website, type or username" : "Search by client, type or username"} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
              <span className="muted small" aria-live="polite">{shown.reduce((n, g) => n + g.logins.length, 0)} of {total} logins</span>
            </div>
            {hasOther ? (
              <div className="chips" role="group" aria-label="Which clients">
                {([["all", "All clients"], ["account", "CRM clients"], ["other", "Other clients"]] as const).map(([k, label]) => (
                  <button key={k} type="button" className={`chip ${show === k ? "on" : ""}`} aria-pressed={show === k} onClick={() => setShow(k)}>
                    {label}
                    {k !== "all" ? <span className="muted"> {groups.filter((g) => g.kind === k).length}</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="chips" role="group" aria-label="Login type">
              {(["all", ...LOGIN_TYPES] as const).map((t) => (
                <button key={t} type="button" className={`chip ${type === t ? "on" : ""}`} aria-pressed={type === t} onClick={() => setType(t)}>
                  {t === "all" ? "All types" : t}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {!canSave ? (
        <div className="banner info" role="status">
          <Icon n="info" />
          <div className="small">{OFF} An admin needs to finish the setup first. Opening logins that are already saved still works.</div>
        </div>
      ) : null}

      {shown.length === 0 ? (
        <div className="card">
          <div className="empty">
            <Icon n="key" />
            <h4>{groups.length ? "No logins match" : "No clients with logins for you"}</h4>
            <p>{groups.length ? "Try another search or type." : "Logins show here for clients you lead, work on, or own as Customer Success."}</p>
          </div>
        </div>
      ) : (
        shown.map((g) => <ClientLogins key={`${g.kind}-${g.id}`} g={g} layout={layout} canSave={canSave} onAdd={(itemKey) => setEdit({ group: g, itemKey })} onEdit={(login) => setEdit({ group: g, login })} onAsk={() => setAsk(g)} />)
      )}

      {edit ? <EditLogin group={edit.group} login={edit.login} itemKey={edit.itemKey} moveTargets={moveTargets} onClose={() => setEdit(null)} /> : null}
      {ask ? <AskWindow g={ask} onClose={() => setAsk(null)} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- one client

function ClientLogins({ g, layout, canSave, onAdd, onEdit, onAsk }: { g: ClientGroup & { hit?: boolean }; layout: Props["layout"]; canSave: boolean; onAdd: (itemKey?: string | null) => void; onEdit: (l: VaultLogin) => void; onAsk: () => void }) {
  const locked = g.access === "ask" && g.ask.kind !== "open";
  const router = useRouter();
  // when an approval runs out, show the locked state again without a reload
  useEffect(() => {
    if (g.ask.kind !== "open") return;
    const ms = Date.parse(g.ask.until) - Date.now();
    const t = setTimeout(() => router.refresh(), Math.max(0, ms) + 500);
    return () => clearTimeout(t);
  }, [g.ask, router]);

  return (
    <section className="card vault-group" aria-labelledby={`vg-${g.id}`}>
      <div className="card-h">
        <div className="stack" style={{ gap: 2, minWidth: 0 }}>
          <h3 id={`vg-${g.id}`}>
            {layout !== "page" ? "Logins" : g.kind === "other" ? <span className="vault-client">{g.business}</span> : <Link prefetch={false} href={`/accounts/${g.id}?tab=logins`} className="vault-client">{g.business}</Link>}
            {g.kind === "other" ? <span className="pill muted vault-other">Other client</span> : null}
          </h3>
          {layout === "page" && isWebAddress(g.website) ? <span className="muted small vault-sub">{g.website!.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</span> : null}
        </div>
        <span className="spacer" />
        {g.access === "ask" ? <AskControl g={g} onAsk={onAsk} /> : null}
        {canSave ? (
          <button type="button" className="btn sm" onClick={() => onAdd(null)}>
            <Icon n="plus" /> Add login
          </button>
        ) : null}
      </div>
      {layout === "client" && g.access === "ask" ? <CsBanner g={g} onAsk={onAsk} /> : null}
      {g.logins.length ? (
        <div className="tablewrap">
          <table className="tbl vault-tbl">
            <thead>
              <tr>
                <th scope="col">Login</th>
                <th scope="col">Username</th>
                <th scope="col">Password</th>
                <th scope="col" className="r"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {g.logins.map((l) => (
                <LoginRow key={l.id} l={l} locked={locked} canSave={canSave} canDelete={g.access === "open"} onEdit={() => onEdit(l)} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="card-b muted small">No logins saved for this client yet.{canSave ? " Use Add login to save one." : ""}</div>
      )}
    </section>
  );
}

function AskControl({ g, onAsk }: { g: ClientGroup; onAsk: () => void }) {
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState("");
  if (g.ask.kind === "open") {
    const id = g.ask.id;
    return (
      <span className="row" style={{ gap: 8 }}>
        <span className="pill ok"><Icon n="check" size={13} /> Open until {timeOfDay(g.ask.until)}</span>
        <button type="button" className="btn sm" disabled={busy} onClick={() => start(async () => { const r = await endRequest(id, g.id); if (!r.ok) setMsg(r.error); })}>I&apos;m done</button>
        {msg ? <span className="small vault-err" role="alert">{msg}</span> : null}
      </span>
    );
  }
  if (g.ask.kind === "pending") {
    const id = g.ask.id;
    return (
      <span className="row" style={{ gap: 8 }}>
        <span className="pill warn"><Icon n="calendar" size={13} /> Waiting for an admin</span>
        <button type="button" className="btn sm ghost" disabled={busy} onClick={() => start(async () => { const r = await endRequest(id, g.id); if (!r.ok) setMsg(r.error); })}>Cancel request</button>
        {msg ? <span className="small vault-err" role="alert">{msg}</span> : null}
      </span>
    );
  }
  return (
    <button type="button" className="btn sm primary" onClick={onAsk}>
      <Icon n="lock" /> Ask for passwords
    </button>
  );
}

function CsBanner({ g, onAsk }: { g: ClientGroup; onAsk: () => void }) {
  const text =
    g.ask.kind === "open"
      ? `An admin approved your request. Passwords and notes for ${g.business} are open to you until ${timeOfDay(g.ask.until)}. Press "I'm done" when you have finished.`
      : g.ask.kind === "pending"
        ? "Your request is waiting for an admin. You'll get a message when they decide."
        : "You can see these logins and add or replace passwords. To see a password or note, ask an admin first. An approval lasts one hour.";
  return (
    <div className={`banner ${g.ask.kind === "open" ? "ok" : g.ask.kind === "pending" ? "warn" : "info"} vault-banner`} role="status">
      <Icon n={g.ask.kind === "open" ? "key" : "lock"} />
      <div className="small">{text}</div>
      {g.ask.kind === "none" ? <button type="button" className="link small" onClick={onAsk}>Ask for passwords</button> : null}
    </div>
  );
}

// ---------------------------------------------------------------- one login

function LoginRow({ l, locked, canSave, canDelete, onEdit }: { l: VaultLogin; locked: boolean; canSave: boolean; canDelete: boolean; onEdit: () => void }) {
  const [pw, setPw] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, start] = useTransition();
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const later = (fn: () => void, ms: number) => timers.current.push(setTimeout(fn, ms));
  const say = (m: string) => {
    setMsg(m);
    later(() => setMsg(""), 4000);
  };

  const act = (action: RevealAction) =>
    start(async () => {
      // open the tab first (inside the click), so browsers don't block it; it gets the address once it is allowed
      const win = action === "opened the login page" ? window.open("about:blank", "_blank") : null;
      if (win) win.opener = null;
      const r = await revealLogin(l.id, action);
      if (!r.ok) {
        win?.close();
        say(r.error);
        return;
      }
      if (action === "opened the login page") {
        if (!isWebAddress(r.url)) {
          win?.close();
          say("That login page is not a web address (https://…). Edit it first.");
          return;
        }
        if (win) win.location.href = r.url;
        else window.open(r.url, "_blank", "noopener,noreferrer");
      } else if (action === "revealed the password") {
        setPw(r.secret);
        later(() => setPw(null), 20000);
      } else if (action === "revealed the note") {
        setNote(r.secret);
        later(() => setNote(null), 20000);
      } else {
        const v = action === "copied the password" ? r.secret : r.username;
        try {
          await navigator.clipboard.writeText(v);
          say(action === "copied the password" ? "Password copied. It is cleared from the clipboard in 30 seconds." : "Username copied");
          if (action === "copied the password") later(() => navigator.clipboard.writeText("").catch(() => {}), 30000);
        } catch {
          say("Your browser did not allow copying.");
        }
      }
    });

  return (
    <>
      <tr>
        <td>
          <span className="biz">{l.name}</span>
          <span className="sub">
            <span className="vault-type">{l.type}</span>
            {l.login_url ? <> · <span title={l.login_url}>{l.login_url.replace(/^https?:\/\//, "").slice(0, 60)}</span></> : null}
          </span>
        </td>
        <td data-label="Username">
          {l.username ? (
            <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
              <span className="mono vault-user">{l.username}</span>
              <button type="button" className="iconbtn sm" disabled={busy} onClick={() => act("copied the username")} aria-label={`Copy username for ${l.name}`} title="Copy username">
                <Icon n="file" />
              </button>
            </span>
          ) : (
            <span className="muted">—</span>
          )}
        </td>
        <td data-label="Password">
          {!l.has_password ? (
            <span className="muted">None saved</span>
          ) : locked ? (
            <span className="vault-locked"><Icon n="lock" size={13} /> Needs approval</span>
          ) : (
            <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
              <span className="mono vault-pw" aria-live="polite">{pw ?? "••••••••••"}</span>
              <button type="button" className="iconbtn sm" disabled={busy} onClick={() => (pw ? setPw(null) : act("revealed the password"))} aria-label={pw ? `Hide password for ${l.name}` : `Show password for ${l.name}`} title={pw ? "Hide" : "Show"}>
                <Icon n={pw ? "eyeOff" : "eye"} />
              </button>
              <button type="button" className="btn sm" disabled={busy} onClick={() => act("copied the password")}>Copy</button>
            </span>
          )}
        </td>
        <td className="r">
          <span className="row" style={{ gap: 6, justifyContent: "flex-end", flexWrap: "nowrap" }}>
            {l.has_note && !locked ? (
              <button type="button" className="btn sm ghost" disabled={busy} onClick={() => (note ? setNote(null) : act("revealed the note"))}>{note ? "Hide note" : "Note"}</button>
            ) : null}
            {isWebAddress(l.login_url) ? (
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => act("opened the login page")} aria-label={`Open the login page for ${l.name} in a new tab`}>
                <Icon n="external" /> Open
              </button>
            ) : null}
            {canSave ? (
              <button type="button" className="iconbtn sm" onClick={onEdit} aria-label={`Edit ${l.name}`} title="Edit">
                <Icon n="edit" />
              </button>
            ) : null}
            {canDelete ? <DeleteLogin l={l} onMsg={say} /> : null}
          </span>
        </td>
      </tr>
      {msg || note ? (
        <tr className="vault-extra">
          <td colSpan={4}>
            {note ? <div className="vault-note">{note}</div> : null}
            {msg ? <div className="small muted" role="status">{msg}</div> : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

function DeleteLogin({ l, onMsg }: { l: VaultLogin; onMsg: (m: string) => void }) {
  const [sure, setSure] = useState(false);
  const [busy, start] = useTransition();
  if (!sure)
    return (
      <button type="button" className="iconbtn sm" onClick={() => setSure(true)} aria-label={`Remove ${l.name}`} title="Remove">
        <Icon n="x" />
      </button>
    );
  return (
    <span className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
      <button type="button" className="btn sm danger" disabled={busy} onClick={() => start(async () => { const r = await deleteLogin(l.id, l.account_id); if (!r.ok) onMsg(r.error); setSure(false); })}>Remove</button>
      <button type="button" className="btn sm ghost" onClick={() => setSure(false)}>Keep</button>
    </span>
  );
}

// ---------------------------------------------------------------- windows

function AskWindow({ g, onClose }: { g: ClientGroup; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  return (
    <Modal title="Ask for passwords" onClose={onClose}>
      <form
        className="stack"
        style={{ gap: 14 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason.trim()) return setErr("Say what you need them for.");
          start(async () => {
            const r = await askForPasswords(g.id, reason);
            if (r.ok) onClose();
            else setErr(r.error);
          });
        }}
      >
        <div>
          <div className="eyebrow">Client</div>
          <b>{g.business}</b>
        </div>
        <div className="field">
          <label htmlFor="ask-reason">What do you need them for?</label>
          <textarea id="ask-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} required aria-describedby="ask-hint" autoFocus />
          <span className="hint vault-hint" id="ask-hint">Admins see this. Do not write a password here. ({200 - reason.length} characters left)</span>
        </div>
        <div className="muted small">An admin approves or declines. An approval opens this client&apos;s passwords and notes to you for one hour.</div>
        {err ? <div className="small vault-err" role="alert">{err}</div> : null}
        <div className="modal-f" style={{ margin: "6px -20px -20px", borderTop: "1px solid var(--line)" }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? "Sending…" : "Send request"}</button>
        </div>
      </form>
    </Modal>
  );
}

function EditLogin({ group, login, itemKey, moveTargets, onClose }: { group: ClientGroup; login?: VaultLogin; itemKey?: string | null; moveTargets?: MoveTargets; onClose: () => void }) {
  const other = group.kind === "other";
  const accountId = other ? null : group.id;
  const { website, access } = group;
  const startItem = login?.item_key ?? itemKey ?? "";
  const [item, setItem] = useState(startItem);
  const site = (website ?? "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, "") || "client-site.com";
  const [type, setType] = useState<LoginType>(login?.type ?? typeForItem(startItem));
  const [name, setName] = useState(login?.name ?? (startItem ? CHECKLIST_ITEMS.find((i) => i.key === startItem)?.label ?? "" : ""));
  const [url, setUrl] = useState(login?.login_url ?? (startItem && LOGIN_URLS[startItem] ? LOGIN_URLS[startItem].replace("{site}", site) : ""));
  const [username, setUsername] = useState(login?.username ?? "");
  const [password, setPassword] = useState("");
  const [removePw, setRemovePw] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [removeNote, setRemoveNote] = useState(false);
  const [show, setShow] = useState(false);
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  const editing = !!login;
  const gen = () => {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!#%&*";
    const arr = new Uint32Array(18);
    crypto.getRandomValues(arr);
    setPassword(Array.from(arr, (v) => chars[v % chars.length]).join(""));
    setShow(true);
  };
  return (
    <Modal title={editing ? `Edit ${login.name}` : "Add a login"} onClose={onClose} wide>
      <form
        className="stack"
        style={{ gap: 14 }}
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await saveLogin({
              id: login?.id ?? null,
              accountId,
              otherId: other ? group.id : null,
              name,
              type,
              url,
              username,
              itemKey: other ? null : item || null,
              // editing: an empty box keeps what is saved (nobody has to see the old one to replace it)
              password: removePw ? "" : password ? password : editing ? null : "",
              note: removeNote ? "" : noteText ? noteText : editing ? null : "",
            });
            if (r.ok) onClose();
            else setErr(r.error);
          });
        }}
      >
        <div className="form-grid" style={{ gap: 12 }}>
          <div className="field">
            <label htmlFor="vl-name">Name</label>
            <input type="text" id="vl-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required placeholder="WordPress admin" />
          </div>
          <div className="field">
            <label htmlFor="vl-type">Type</label>
            <select id="vl-type" value={type} onChange={(e) => setType(e.target.value as LoginType)}>
              {LOGIN_TYPES.map((t) => <option key={t}>{t}</option>)}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="vl-url">Login page</label>
          <input id="vl-url" type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" />
        </div>
        <div className="form-grid" style={{ gap: 12 }}>
          <div className="field">
            <label htmlFor="vl-user">Username or email</label>
            <input type="text" id="vl-user" value={username} onChange={(e) => setUsername(e.target.value)} maxLength={320} autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="vl-pw">{editing ? "New password" : "Password"}</label>
            <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
              <input id="vl-pw" type={show ? "text" : "password"} value={password} onChange={(e) => { setPassword(e.target.value); setRemovePw(false); }} maxLength={1000} autoComplete="new-password" disabled={removePw} placeholder={editing && login.has_password ? "Leave empty to keep the saved one" : ""} style={{ flex: 1, minWidth: 0 }} aria-describedby="vl-pw-hint" />
              <button type="button" className="btn sm" onClick={() => setShow(!show)} aria-pressed={show}>{show ? "Hide" : "Show"}</button>
              <button type="button" className="btn sm" onClick={gen}>Generate</button>
            </div>
            <span className="hint vault-hint" id="vl-pw-hint">Stored encrypted. {access === "ask" ? "You can replace it without seeing the old one." : ""}</span>
            {editing && login.has_password ? (
              <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={removePw} onChange={(e) => { setRemovePw(e.target.checked); if (e.target.checked) setPassword(""); }} /> Remove the saved password</label>
            ) : null}
          </div>
        </div>
        <div className="field">
          <label htmlFor="vl-note">{editing && login.has_note ? "New note" : "Note"} <span className="muted" style={{ fontWeight: 400 }}>(optional, stored encrypted like the password)</span></label>
          <textarea id="vl-note" value={noteText} onChange={(e) => { setNoteText(e.target.value); setRemoveNote(false); }} maxLength={4000} disabled={removeNote} placeholder={editing && login.has_note ? "Leave empty to keep the saved note" : "Recovery codes, security questions, who owns the account"} />
          {editing && login.has_note ? (
            <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={removeNote} onChange={(e) => { setRemoveNote(e.target.checked); if (e.target.checked) setNoteText(""); }} /> Remove the saved note</label>
          ) : null}
        </div>
        {other ? null : <div className="field">
          <label htmlFor="vl-item">Checklist item <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></label>
          <select id="vl-item" value={item} onChange={(e) => { setItem(e.target.value); if (!editing && e.target.value) setType(typeForItem(e.target.value)); }}>
            <option value="">None</option>
            {CHECKLIST_ITEMS.map((i) => <option key={i.key} value={i.key}>{i.label}</option>)}
          </select>
          <span className="hint vault-hint">Saving a login linked to an item marks that item &quot;Have it&quot;.</span>
        </div>}
        {editing && moveTargets ? <MoveLogin login={login} group={group} targets={moveTargets} onMoved={onClose} /> : null}
        {err ? <div className="small vault-err" role="alert">{err}</div> : null}
        <div className="modal-f" style={{ margin: "6px -20px -20px", borderTop: "1px solid var(--line)" }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save login"}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Admins: move a login to another place (a CRM client or an other client), for rows sorted wrongly. The login keeps
 * its history; a CRM client's Timeline says only that a login moved in or out.
 */
function MoveLogin({ login, group, targets, onMoved }: { login: VaultLogin; group: ClientGroup; targets: MoveTargets; onMoved: () => void }) {
  const [to, setTo] = useState("");
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  const here = `${group.kind === "other" ? "o" : "a"}:${group.id}`;
  return (
    <div className="field vault-move">
      <label htmlFor="vl-move">Move to another client <span className="muted" style={{ fontWeight: 400 }}>(admins)</span></label>
      <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
        <select id="vl-move" value={to} onChange={(e) => setTo(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
          <option value="">Keep it with {group.business}</option>
          <optgroup label="CRM clients">
            {targets.accounts.filter((a) => `a:${a.id}` !== here).map((a) => <option key={a.id} value={`a:${a.id}`}>{a.business}</option>)}
          </optgroup>
          <optgroup label="Other clients">
            {targets.others.filter((o) => `o:${o.id}` !== here).map((o) => <option key={o.id} value={`o:${o.id}`}>{o.name}</option>)}
          </optgroup>
        </select>
        <button
          type="button"
          className="btn sm"
          disabled={!to || busy}
          onClick={() =>
            start(async () => {
              setErr("");
              const id = to.slice(2);
              const r = await moveLogin(login.id, to.startsWith("a:") ? { accountId: id } : { otherId: id }, login.account_id);
              if (r.ok) onMoved();
              else setErr(r.error);
            })
          }
        >
          {busy ? "Moving…" : "Move"}
        </button>
      </div>
      <span className="hint vault-hint">Moves this login only, with its history. Unsaved changes above are not kept.</span>
      {err ? <span className="small vault-err" role="alert">{err}</span> : null}
    </div>
  );
}
