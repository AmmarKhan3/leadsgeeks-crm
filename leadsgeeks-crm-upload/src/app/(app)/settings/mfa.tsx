"use client";
import { useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { Icon } from "@/components/icons";
import { BackupCodes } from "@/app/mfa/forms";
import { regenerateBackupCodes, resetMyAuthenticator } from "./mfa-actions";

export function MfaButtons() {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button className="btn sm" type="button" disabled={busy} onClick={() => start(async () => { try { setCodes(await regenerateBackupCodes()); } catch (e) { setErr((e as Error).message); } })}>New backup codes</button>
        <button
          className="btn sm"
          type="button"
          disabled={busy}
          onClick={() => {
            if (!confirm("Remove your authenticator? You'll set it up again with a new QR code right away.")) return;
            start(async () => { try { await resetMyAuthenticator(); } catch (e) { setErr((e as Error).message); } });
          }}
        >
          Reset authenticator
        </button>
      </div>
      {err ? <div className="banner bad"><Icon n="alert" /><div className="small">{err}</div></div> : null}
      {codes ? (
        <Modal title="New backup codes" onClose={() => setCodes(null)}>
          <div className="stack" style={{ gap: 12 }}>
            <div className="banner info"><Icon n="info" /><div className="small">Your old backup codes no longer work. Save these in your password manager.</div></div>
            <BackupCodes codes={codes} />
            <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn primary" type="button" onClick={() => setCodes(null)}>Done</button></div>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
