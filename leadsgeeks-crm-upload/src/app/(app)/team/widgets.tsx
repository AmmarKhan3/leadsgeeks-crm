"use client";
import { useActionState, useState, useTransition } from "react";
import { ROLES, type Role } from "@/lib/constants";
import { DEPARTMENTS, isInternalEmail } from "@/lib/usernames";
import { Icon } from "@/components/icons";
import { Modal, ModalForm } from "@/components/modal";
import { addMember, newSignInLink, resendInvite, updateMember, findInSlack, setActive, resetMemberMfa, type InviteResult, type LinkResult } from "./actions";
import { fmtDate } from "@/lib/format";

const ROLE_HINT = "Customer Success sees billing; Backend uploads reports; Team Lead sees everything except billing; Sales is view-only.";

function RoleSelect({ id, value, disabled }: { id: string; value?: Role; disabled?: boolean }) {
  return (
    <select id={id} name="role" defaultValue={value ?? "cs"} disabled={disabled}>
      {(Object.keys(ROLES) as Role[]).map((r) => (
        <option key={r} value={r}>{ROLES[r].label}</option>
      ))}
    </select>
  );
}

function DeptSelect({ id, value, required }: { id: string; value?: string | null; required?: boolean }) {
  return (
    <select id={id} name="department" defaultValue={value ?? ""} required={required}>
      <option value="" disabled={required}>{required ? "Choose…" : "None"}</option>
      {DEPARTMENTS.map((d) => (
        <option key={d} value={d}>{d}</option>
      ))}
    </select>
  );
}

/** Shows a one-time sign-in link once, with Copy. It is not stored anywhere; closing the dialog drops it. */
function LinkDialog({ link, name, isNew, onClose }: { link: string; name: string; isNew: boolean; onClose: () => void }) {
  const [msg, setMsg] = useState("");
  const first = name.split(" ")[0];
  return (
    <Modal
      title={isNew ? `${name} is added` : `New sign-in link for ${first}`}
      onClose={onClose}
      footer={<button type="button" className="btn primary" onClick={onClose}>Done</button>}
    >
      <div className="stack" style={{ gap: 12 }}>
        <p className="small" style={{ margin: 0 }}>Send this link to {first} privately on Slack or WhatsApp (or they can use <b>Forgot password?</b> on the sign-in page). It lets them choose {isNew ? "a" : "a new"} password, then set up two-step verification with Google Authenticator.</p>
        <div className="row" style={{ gap: 8 }}>
          <input type="text" readOnly value={link} className="mono" style={{ flex: 1, minWidth: 0 }} onFocus={(e) => e.currentTarget.select()} aria-label="Sign-in link" />
          <button
            type="button"
            className="btn primary"
            onClick={() => navigator.clipboard?.writeText(link).then(() => setMsg("Link copied"), () => setMsg("Copy failed: select the link and copy it"))}
          >
            Copy
          </button>
        </div>
        {msg ? <span className="small muted">{msg}</span> : null}
        <div className="banner warn"><Icon n="lock" /><div className="small">The link works once and expires (after 1 hour by default). It is shown only now: if it is lost or too late, use <b>New sign-in link</b> on their row.</div></div>
      </div>
    </Modal>
  );
}

export function AddMemberButton() {
  const [open, setOpen] = useState(false);
  const [state, action, busy] = useActionState<InviteResult, FormData>(addMember, null);
  const [shown, setShown] = useState<InviteResult>(null);
  const done = state?.ok && state !== shown ? state : null;
  return (
    <>
      <button type="button" className="btn primary" onClick={() => setOpen(true)}>
        <Icon n="plus" /> Add member
      </button>
      {open && !done ? (
        <ModalForm title="Add team member" onClose={() => setOpen(false)} submitLabel={busy ? "Sending…" : "Send invitation"} busy={busy} action={action}>
          {state && !state.ok ? <div className="banner bad"><Icon n="alert" /><div className="small">{state.error}</div></div> : null}
          <div className="form-grid">
            <div className="field">
              <label htmlFor="m-un">Full name</label>
              <input type="text" id="m-un" name="name" required autoFocus maxLength={80} placeholder="Sara Ali" />
            </div>
            <div className="field">
              <label htmlFor="m-email">Email</label>
              <input type="email" id="m-email" name="email" required maxLength={200} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="sara@leadsgeeks.ai" />
              <span className="hint">Their work email. They sign in with it and reset their own password.</span>
            </div>
            <div className="field">
              <label htmlFor="m-user">Username <span className="faint">(optional)</span></label>
              <input type="text" id="m-user" name="username" pattern="[a-z0-9]+(\.[a-z0-9]+)*" minLength={2} maxLength={40} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="sara.ali" />
              <span className="hint">A shorter name they can also sign in with.</span>
            </div>
            <div className="field">
              <label htmlFor="m-dept">Department</label>
              <DeptSelect id="m-dept" required />
            </div>
            <div className="field">
              <label htmlFor="m-ur">Role</label>
              <RoleSelect id="m-ur" />
            </div>
            <span className="hint span2">{ROLE_HINT}</span>
          </div>
          <div className="banner info">
            <Icon n="info" />
            <div className="small">They get an email to set their password, then set up two-step verification with Google Authenticator. If it doesn&apos;t arrive, use <b>Resend invitation</b> or <b>New sign-in link</b> on their row.</div>
          </div>
        </ModalForm>
      ) : null}
      {done ? (
        <Modal
          title={`${done.name} is added`}
          onClose={() => { setShown(done); setOpen(false); }}
          footer={<button type="button" className="btn primary" onClick={() => { setShown(done); setOpen(false); }}>Done</button>}
        >
          <div className="stack" style={{ gap: 12 }}>
            <div className="banner info"><Icon n="check" /><div className="small">Invitation sent to <b>{done.email}</b>. The link in it works once and expires after a day; it may land in spam.</div></div>
            {done.warning ? <div className="banner warn"><Icon n="alert" /><div className="small">{done.warning}</div></div> : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}

export function ResendInviteButton({ userId }: { userId: string }) {
  const [busy, start] = useTransition();
  const [res, setRes] = useState<InviteResult>(null);
  return (
    <>
      <button type="button" className="btn sm ghost" disabled={busy} title="They haven't signed in yet: email the invitation again" onClick={() => start(async () => setRes(await resendInvite(userId)))}>
        <Icon n="inbox" /> {busy ? "Sending…" : "Resend invitation"}
      </button>
      {res ? (
        <Modal title={res.ok ? "Invitation sent" : "Not sent"} onClose={() => setRes(null)}>
          {res.ok ? (
            <div className="banner info"><Icon n="check" /><div className="small">Invitation sent to <b>{res.email}</b>. Only the newest email&apos;s link works.</div></div>
          ) : (
            <div className="banner bad"><Icon n="alert" /><div className="small">{res.error}</div></div>
          )}
        </Modal>
      ) : null}
    </>
  );
}

export function SignInLinkButton({ userId }: { userId: string }) {
  const [busy, start] = useTransition();
  const [res, setRes] = useState<LinkResult>(null);
  return (
    <>
      <button
        type="button"
        className="btn sm ghost"
        disabled={busy}
        title="Make a one-time sign-in link (for a new password)"
        onClick={() => start(async () => setRes(await newSignInLink(userId)))}
      >
        <Icon n="lock" /> {busy ? "Making…" : "New sign-in link"}
      </button>
      {res?.ok ? <LinkDialog link={res.link} name={res.name} isNew={false} onClose={() => setRes(null)} /> : null}
      {res && !res.ok ? (
        <Modal title="No link made" onClose={() => setRes(null)}>
          <div className="banner bad"><Icon n="alert" /><div className="small">{res.error}</div></div>
        </Modal>
      ) : null}
    </>
  );
}

type SlackState = { id: string | null; checked: string | null };

export function EditMemberButton({ user, isMe, mfaSince, slack, slackOn }: { user: { id: string; name: string; email: string; username: string | null; department: string | null; role: Role }; isMe: boolean; mfaSince: string | null; slack: SlackState; slackOn: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const [err, setErr] = useState("");
  const [finding, startFind] = useTransition();
  const [slackMsg, setSlackMsg] = useState("");
  const internal = isInternalEmail(user.email);
  const slackStatus = slack.id ? `Slack: matched (${slack.id})` : slack.checked ? "Slack: not found by email" : "Slack: not checked yet (looked up at their first notification)";
  const [resetting, startReset] = useTransition();
  const [mfaMsg, setMfaMsg] = useState("");
  return (
    <>
      <button type="button" className="btn sm ghost" onClick={() => setOpen(true)} title="Edit member">
        <Icon n="edit" />
      </button>
      {open ? (
        <ModalForm title="Edit member" onClose={() => setOpen(false)} submitLabel="Save" busy={busy} action={(fd) => start(async () => { try { setErr(""); await updateMember(user.id, fd); setOpen(false); } catch (e) { setErr((e as Error).message); } })}>
          {err ? <div className="banner bad"><Icon n="alert" /><div className="small">{err}</div></div> : null}
          <div className="form-grid">
            <div className="field">
              <label>Name</label>
              <input type="text" value={user.name} disabled />
              <span className="hint">People change their own name under Settings.</span>
            </div>
            <div className="field">
              <label htmlFor="m-email-e">Email</label>
              <input type="email" id="m-email-e" name="email" defaultValue={internal ? "" : user.email} placeholder={internal ? "add their real email" : undefined} required={!internal} maxLength={200} autoCapitalize="none" spellCheck={false} />
              <span className="hint">{internal ? "Old username login: add their real email so they can reset their own password." : "Changing it takes effect at once; no confirmation email is sent."}</span>
            </div>
            <div className="field">
              <label>Username</label>
              <input type="text" value={user.username ?? "—"} disabled />
            </div>
            <div className="field">
              <label htmlFor="m-dept-e">Department</label>
              <DeptSelect id="m-dept-e" value={user.department} />
            </div>
            <div className="field">
              <label htmlFor="m-role">Role</label>
              <RoleSelect id="m-role" value={user.role} disabled={isMe} />
              <span className="hint">{isMe ? "You can't change your own role." : ROLE_HINT}</span>
            </div>
          </div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="m-slack">Slack member ID</label>
            <div className="row" style={{ gap: 8 }}>
              <input type="text" id="m-slack" name="slack_user_id" defaultValue={slack.id ?? ""} placeholder="U012AB3CD" maxLength={22} autoCapitalize="characters" spellCheck={false} style={{ flex: 1 }} />
              <button type="button" className="btn sm" disabled={finding || !slackOn || internal} onClick={() => startFind(async () => setSlackMsg((await findInSlack(user.id)).text))}>{finding ? "Looking…" : "Find by email"}</button>
            </div>
            <span className="hint">{slackMsg || (slackOn ? slackStatus : "The Slack bot is not connected yet.")} Leave empty to look them up by email; clear it to look again.</span>
          </div>
          <div className={`banner ${mfaSince ? "info" : "warn"}`} style={{ marginTop: 12 }}>
            <Icon n="lock" />
            <div className="small">
              <b>Two-step verification:</b>{" "}
              {mfaMsg || (mfaSince ? `on since ${fmtDate(mfaSince)}. Lost phone? Reset it and they set it up again at next sign-in.` : "not set up yet; they will be asked at next sign-in.")}
            </div>
            {mfaSince && !mfaMsg ? (
              <button
                className="btn sm"
                type="button"
                disabled={resetting}
                style={{ marginLeft: "auto" }}
                onClick={() =>
                  startReset(async () => {
                    try {
                      await resetMemberMfa(user.id);
                      setMfaMsg(`reset. ${user.name.split(" ")[0]} will set up two-step verification at next sign-in.`);
                    } catch (e) {
                      setMfaMsg((e as Error).message);
                    }
                  })
                }
              >
                {resetting ? "Resetting…" : "Reset"}
              </button>
            ) : null}
          </div>
        </ModalForm>
      ) : null}
    </>
  );
}

export function ActiveSwitch({ userId, active, isMe }: { userId: string; active: boolean; isMe: boolean }) {
  const [busy, start] = useTransition();
  return (
    <label className="switch" style={{ opacity: busy ? 0.6 : 1 }}>
      <input type="checkbox" checked={active} disabled={isMe || busy} onChange={(e) => start(() => setActive(userId, e.target.checked))} />
      <i />
      <span className="small">{active ? "Active" : "Deactivated"}</span>
    </label>
  );
}
