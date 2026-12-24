"use client";
import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { useEffect, useState, useTransition } from "react";
import { CHECKLIST_GROUPS, CHECK_ORDER, CHATBOT_ORDER, CHATBOT_STATES, accessRollup, chatbotState, checkLabel, checkHelp, countsAsAccess, needsLogin, waitingOnClient, SETUP_KEYS, type ChatbotState, type CheckStatus } from "@/lib/constants";
import { fmtDate } from "@/lib/format";
import { Icon } from "@/components/icons";
import { Modal } from "@/components/modal";
import { saveChecklistItem, setChatbotStatus, setChecklistStatus } from "./actions";
import type { ChecklistRow } from "@/lib/data";

// Logins live in the logins vault (the client's Logins tab). The key icon here opens that tab: on the saved login
// when an item has one, or the add window for it when someone may save logins.
type Props = { accountId: string; rows: ChecklistRow[]; linked: string[]; loginCount: number; canEdit: boolean; canLogins: boolean; canSave: boolean };

export function Checklist({ accountId, rows, linked, loginCount, canEdit, canLogins, canSave }: Props) {
  const byKey = new Map(rows.map((r) => [r.item_key, r]));
  const hasLogin = (k: string) => linked.includes(k);
  const [menu, setMenu] = useState<string | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const h = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest("[data-pop]")) {
        setMenu(null);
      }
    };
    document.addEventListener("click", h);
    return () => document.removeEventListener("click", h);
  }, []);

  // the AI chatbot switch shows a choice at once; it goes back if saving fails
  const [bot, setBot] = useState<{ state: ChatbotState; error: string } | null>(null);
  const [botBusy, startBot] = useTransition();
  const botSaved = chatbotState(byKey.get("chatbot")?.status);
  const botState = bot?.state ?? botSaved;
  const chooseBot = (choice: ChatbotState) => {
    if (choice === botState || botBusy) return;
    const back = botState;
    setBot({ state: choice, error: "" });
    startBot(async () => {
      const res = await setChatbotStatus(accountId, choice).catch(() => ({ ok: false as const, error: "The AI chatbot status wasn't saved. Check your connection and try again." }));
      setBot(res.ok ? null : { state: back, error: res.error });
    });
  };

  // setup items (the AI chatbot among them) count only once set up: accessRollup in constants
  const roll = accessRollup(rows);
  const have = roll.have;
  const pct = roll.total ? Math.round((have / roll.total) * 100) : 0;
  const notNeeded = rows.filter((r) => r.status === "none").length;

  return (
    <>
      <div className="card">
        <div className="card-b" style={{ display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
          <div className="ring" style={{ ["--p" as string]: pct }}>
            <i>{pct}%</i>
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <b>
              {have} of {roll.total} accesses in hand
            </b>
            {canLogins ? <Link prefetch={false} href={`/accounts/${accountId}?tab=logins`} className="link small" style={{ marginLeft: 8 }}>{loginCount} logins saved</Link> : null}
            <div className="muted small">
              {[
                roll.requested ? `${roll.requested} waiting on the client` : "",
                roll.pending ? `${roll.pending} pending` : "",
                roll.denied ? `${roll.denied} denied` : "",
                roll.removed ? `${roll.removed} removed` : "",
              ]
                .filter(Boolean)
                .join(" · ") || "Nothing outstanding"}
              {" · "}
              {notNeeded} not needed
            </div>
          </div>
          <div className="muted small" style={{ maxWidth: "38ch" }}>
            {canEdit ? (
              <>Click a status chip to change it. Click an item name to add a note. The <Icon n="key" size={13} style={{ display: "inline", verticalAlign: -2 }} /> key opens the item&apos;s login on the Logins tab ({canLogins ? "this client's team and admins only" : "you are not on this client's team"}).</>
            ) : (
              <><Icon n="eye" size={14} style={{ display: "inline", verticalAlign: -2 }} /> View only. Logins are stored encrypted and only the client&apos;s team can open them.</>
            )}
          </div>
        </div>
      </div>

      <div className="b-grid">
        {CHECKLIST_GROUPS.map((g) => {
          const items = g.items.map((it) => ({ ...it, row: byKey.get(it.key) ?? { item_key: it.key, status: "none" as CheckStatus, note: "", external_link: "", updated_at: "", updated_by: null, updater: null } }));
          const live = items.map((i) => (i.key === "chatbot" && bot ? { ...i, row: { ...i.row, status: (bot.state === "implemented" ? "have" : bot.state === "requested" ? "requested" : "pending") as CheckStatus } } : i));
          const rel = live.filter((i) => countsAsAccess(i.key, i.row.status));
          const shown = live.filter((i) => i.row.status !== "none");
          const gHave = rel.filter((i) => i.row.status === "have").length;
          const req = shown.filter((i) => waitingOnClient(i.key, i.row.status));
          const asked = shown.filter((i) => SETUP_KEYS.includes(i.key) && i.row.status === "requested");
          const pen = shown.filter((i) => i.row.status === "pending" && i.key !== "chatbot");
          const den = shown.filter((i) => ["denied", "removed"].includes(i.row.status) && i.key !== "chatbot");
          const short = (l: string) => l.split(" /")[0];
          const parts: string[] = [];
          if (req.length) parts.push(`Waiting on client for ${req.map((i) => short(i.label)).join(", ")}`);
          if (asked.length) parts.push(`Client asked for ${asked.map((i) => short(i.label)).join(", ")}`);
          if (pen.length) parts.push(`${pen.every((i) => SETUP_KEYS.includes(i.key)) ? "Not set up yet" : "Pending"}: ${pen.map((i) => short(i.label)).join(", ")}`);
          if (den.length) parts.push(den.map((i) => `${short(i.label)} ${i.row.status}`).join(", "));
          const updated = rel.map((i) => i.row.updated_at).filter(Boolean).sort().reverse()[0];
          const foot = parts.length ? parts.join(" · ") : rel.length ? `Nothing outstanding${updated ? ` · updated ${fmtDate(updated)}` : ""}` : shown.length ? "Nothing set up yet" : "Not needed for this client";
          return (
            <div key={g.key} className={`b-card ${req.length ? "has-req" : ""}`}>
              <h4>
                {g.label}
                <span className="mono">
                  {gHave}/{rel.length}
                </span>
              </h4>
              <div className="bar">
                <i style={{ width: `${rel.length ? (gHave / rel.length) * 100 : 0}%` }} />
              </div>
              {items.map(({ key, label, row }) => {
                const lg = hasLogin(key);
                const st = row.status;
                if (key === "chatbot")
                  return <ChatbotRow key={key} label={label} state={botState} saved={botSaved} busy={botBusy} error={bot?.error ?? ""} note={row.note} canEdit={canEdit} onChoose={chooseBot} onEdit={() => setEdit(key)} />;
                return (
                  <div key={key} className={`b-item ${st}`}>
                    {canEdit ? (
                      <button className="n" onClick={() => setEdit(key)} title={row.note || "Add a note"} type="button">
                        {label}
                        {row.note ? <span className="note-dot" aria-label="Has a note" /> : null}
                      </button>
                    ) : (
                      <span className="n" title={row.note}>
                        {label}
                        {row.note ? <span className="note-dot" /> : null}
                      </span>
                    )}
                    {!needsLogin(key) ? (
                      <span className="key off" aria-hidden="true">
                        <Icon n="key" />
                      </span>
                    ) : lg && canLogins ? (
                      <Link prefetch={false} className="key on" href={`/accounts/${accountId}?tab=logins`} title={`Open the ${label} login`} aria-label={`Open the ${label} login`}>
                        <Icon n="key" />
                      </Link>
                    ) : st === "have" && !canLogins ? (
                      <span className="key locked" title="Only this client's team and admins can open its logins">
                        <Icon n="lock" />
                      </span>
                    ) : st === "have" && canSave ? (
                      <Link prefetch={false} className="key faint" href={`/accounts/${accountId}?tab=logins&add=${encodeURIComponent(key)}`} title="No login saved yet. Click to add it." aria-label={`Add the ${label} login`}>
                        <Icon n="key" />
                      </Link>
                    ) : (
                      <span className="key off">
                        <Icon n="key" />
                      </span>
                    )}
                    {canEdit ? (
                      <span className="ckwrap" data-pop>
                        <button className={`chip-status ${st} ${menu === key ? "open" : ""} ${pending ? "opacity-60" : ""}`} onClick={() => setMenu(menu === key ? null : key)} title="Change status" type="button">
                          {checkLabel(key, st)} <Icon n="chevron" />
                        </button>
                        {menu === key ? (
                          <div className="ckmenu" role="menu">
                            {CHECK_ORDER.map((o) => (
                              <button key={o} type="button" className={`opt ${st === o ? "sel" : ""}`} onClick={() => { setMenu(null); start(() => setChecklistStatus(accountId, key, o)); }}>
                                <span className={`chip-status ${o} static`}>{checkLabel(key, o)}</span>
                                <span className="help">{checkHelp(key, o)}</span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </span>
                    ) : (
                      <span className={`chip-status ${st} static`}>{checkLabel(key, st)}</span>
                    )}
                  </div>
                );
              })}
              <div className="b-foot">{foot}</div>
            </div>
          );
        })}
      </div>

      {edit ? <EditModal accountId={accountId} itemKey={edit} row={byKey.get(edit)} hasLogin={hasLogin(edit)} canLogins={canLogins} onClose={() => setEdit(null)} /> : null}
    </>
  );
}

function EditModal({ accountId, itemKey, row, hasLogin, canLogins, onClose }: { accountId: string; itemKey: string; row?: ChecklistRow; hasLogin: boolean; canLogins: boolean; onClose: () => void }) {
  const [busy, start] = useTransition();
  const label = CHECKLIST_GROUPS.flatMap((g) => g.items).find((i) => i.key === itemKey)?.label ?? itemKey;
  return (
    <Modal title={label} onClose={onClose}>
      <form
        className="stack"
        style={{ gap: 14 }}
        action={(fd) => {
          start(async () => {
            await saveChecklistItem(accountId, itemKey, fd);
            onClose();
          });
        }}
      >
        <div className="field">
          <label htmlFor="m-status">Status</label>
          {itemKey === "chatbot" ? (
            <select id="m-status" name="status" defaultValue={chatbotState(row?.status)}>
              {CHATBOT_ORDER.map((o) => (
                <option key={o} value={o}>{CHATBOT_STATES[o].label}</option>
              ))}
            </select>
          ) : (
            <select id="m-status" name="status" defaultValue={row?.status ?? "none"}>
              {CHECK_ORDER.map((o) => (
                <option key={o} value={o}>{checkLabel(itemKey, o)}</option>
              ))}
            </select>
          )}
        </div>
        {needsLogin(itemKey) ? <div className="banner info">
          <Icon n={canLogins ? "key" : "lock"} />
          <div className="small">
            {canLogins ? (
              <>
                Logins are kept on the <Link prefetch={false} className="link" href={`/accounts/${accountId}?tab=logins${hasLogin ? "" : `&add=${encodeURIComponent(itemKey)}`}`}>Logins tab</Link>
                {hasLogin ? ", where this item's login is saved." : ". Add this item's login there; saving it marks the item “Have it”."}
              </>
            ) : (
              "Only this client's team and admins can see or edit its logins."
            )}
          </div>
        </div> : null}
        <div className="field">
          <label htmlFor="m-link">External vault link <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></label>
          <input id="m-link" name="external_link" type="url" defaultValue={row?.external_link ?? ""} placeholder="https://vault…" />
          <span className="hint">If this login also lives in a password manager, link the item here.</span>
        </div>
        <div className="field">
          <label htmlFor="m-note">Note</label>
          <textarea id="m-note" name="note" defaultValue={row?.note ?? ""} placeholder="Who we asked, when, anything odd about this login. Never a password." />
        </div>
        {row?.updated_at ? <div className="faint small">Last updated {fmtDate(row.updated_at)}{row.updater?.name ? ` by ${row.updater.name}` : ""}</div> : null}
        <div className="modal-f" style={{ margin: "6px -20px -20px" }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <SubmitButton className="btn primary" disabled={busy} pendingLabel="Saving…">{busy ? "Saving…" : "Save"}</SubmitButton>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The AI chatbot row: Implemented / Requested / Not yet, one click each, shown at once. A radio group: Tab reaches the
 * chosen option, arrow keys move between options. Read only for people who may not change the checklist.
 */
function ChatbotRow({ label, state, saved, busy, error, note, canEdit, onChoose, onEdit }: {
  label: string; state: ChatbotState; saved: ChatbotState; busy: boolean; error: string; note: string; canEdit: boolean;
  onChoose: (c: ChatbotState) => void; onEdit: () => void;
}) {
  const move = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = CHATBOT_ORDER[(i + d + CHATBOT_ORDER.length) % CHATBOT_ORDER.length];
    onChoose(next);
    const group = e.currentTarget.parentElement;
    requestAnimationFrame(() => group?.querySelector<HTMLButtonElement>(`[data-v="${next}"]`)?.focus());
  };
  return (
    <div className={`b-item cb-item cb-${state}`}>
      {canEdit ? (
        <button className="n" onClick={onEdit} title={note || "Add a note"} type="button" id="cb-label">
          {label}
          {note ? <span className="note-dot" aria-label="Has a note" /> : null}
        </button>
      ) : (
        <span className="n" title={note} id="cb-label">
          {label}
          {note ? <span className="note-dot" /> : null}
        </span>
      )}
      {canEdit ? (
        <div className="cb-switch" role="radiogroup" aria-labelledby="cb-label" aria-busy={busy}>
          {CHATBOT_ORDER.map((o, i) => (
            <button
              key={o}
              type="button"
              role="radio"
              data-v={o}
              aria-checked={state === o}
              tabIndex={state === o ? 0 : -1}
              className={state === o ? "on" : ""}
              title={CHATBOT_STATES[o].help}
              onClick={() => onChoose(o)}
              onKeyDown={(e) => move(e, i)}
            >
              {CHATBOT_STATES[o].label}
            </button>
          ))}
        </div>
      ) : (
        <span className={`chip-status static cb-chip ${saved}`}>{CHATBOT_STATES[saved].label}</span>
      )}
      {error ? <div className="cb-err" role="alert">{error}</div> : null}
    </div>
  );
}
