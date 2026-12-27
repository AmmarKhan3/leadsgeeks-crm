"use client";
import { useState, useTransition } from "react";
import { Icon } from "@/components/icons";
import { Modal } from "@/components/modal";
import { addOtherClient } from "./actions";

/** Admins: add a client who is not an account in the CRM, to keep their logins under "Other clients". */
export function AddOtherClient() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [site, setSite] = useState("");
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        <Icon n="plus" /> Add other client
      </button>
      {open ? (
        <Modal title="Add an other client" onClose={() => setOpen(false)}>
          <form
            className="stack"
            style={{ gap: 14 }}
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await addOtherClient(name, site);
                if (!r.ok) return setErr(r.error);
                setOpen(false);
                setName("");
                setSite("");
                setErr("");
              });
            }}
          >
            <p className="muted small" style={{ margin: 0 }}>
              For someone whose logins we keep but who is not a client account in the CRM, like a website or hosting client. They never appear in the client list, the dashboard or reports. Only admins and the people listed in Settings can see them.
            </p>
            <div className="field">
              <label htmlFor="oc-name">Name</label>
              <input type="text" id="oc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={160} required autoFocus />
            </div>
            <div className="field">
              <label htmlFor="oc-site">Website <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></label>
              <input type="text" id="oc-site" inputMode="url" value={site} onChange={(e) => setSite(e.target.value)} placeholder="example.com" />
            </div>
            {err ? <div className="small vault-err" role="alert">{err}</div> : null}
            <div className="modal-f" style={{ margin: "6px -20px -20px", borderTop: "1px solid var(--line)" }}>
              <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>{busy ? "Adding…" : "Add"}</button>
            </div>
          </form>
        </Modal>
      ) : null}
    </>
  );
}
