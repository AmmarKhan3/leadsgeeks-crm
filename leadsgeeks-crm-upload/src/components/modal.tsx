"use client";
import { SubmitButton } from "@/components/submit-button";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";

/** `locked`: the window can't be closed for now (something is being saved and its answer is awaited). */
export function Modal({ title, onClose, children, footer, wide, locked }: { title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean; locked?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && !locked && onClose();
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [onClose, locked]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="modal-root">
      <div className="modal-backdrop" onClick={locked ? undefined : onClose} />
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true">
        <div className="modal-h">
          <h3>{title}</h3>
          <button type="button" className="iconbtn" onClick={onClose} aria-label="Close" disabled={locked}>
            <Icon n="x" />
          </button>
        </div>
        <div className="modal-b">{children}</div>
        {footer ? <div className="modal-f">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

/** A form inside a modal: children are the fields, the footer has Cancel + submit. */
export function ModalForm({ title, onClose, action, submitLabel, busy, children, wide }: { title: string; onClose: () => void; action: (fd: FormData) => void; submitLabel: React.ReactNode; busy?: boolean; children: React.ReactNode; wide?: boolean }) {
  return (
    <Modal title={title} onClose={onClose} wide={wide}>
      <form action={action} className="stack" style={{ gap: 14 }} id="modal-form">
        {children}
        <div className="modal-f" style={{ margin: "6px -20px -20px", borderTop: "1px solid var(--line)" }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <SubmitButton className="btn primary" disabled={busy} pendingLabel="Saving…">
            {busy ? "Saving…" : submitLabel}
          </SubmitButton>
        </div>
      </form>
    </Modal>
  );
}
