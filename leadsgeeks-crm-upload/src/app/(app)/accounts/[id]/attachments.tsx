"use client";
// Files on notes and requests, in the browser: adding them to the box (Attach, drag and drop, paste a screenshot),
// uploading with progress, and showing them on posted notes (previews for images, a chip for the rest).
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Icon } from "@/components/icons";
import { Modal } from "@/components/modal";
import { ACCEPT, MAX_FILES, isPreviewable, opensInTab, precheckFile, sizeLabel } from "@/lib/file-check";
import { attachmentLink, checkAttachment, discardAttachment, removeNoteFile, startAttachment } from "./attachment-actions";

export type Pending = {
  key: string;
  name: string;
  size: number;
  state: "uploading" | "checking" | "ready" | "error";
  progress: number;
  id?: string;
  error?: string;
};

let seq = 0;

/** Sends one file to its one-time upload ticket, reporting progress (0-100). */
function put(path: string, token: string, file: File, mime: string, onProgress: (p: number) => void, abort: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${base}/storage/v1/object/upload/sign/note-files/${path.split("/").map(encodeURIComponent).join("/")}?token=${encodeURIComponent(token)}`);
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
    xhr.setRequestHeader("apikey", key);
    xhr.setRequestHeader("authorization", `Bearer ${key}`);
    xhr.setRequestHeader("content-type", mime);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
    xhr.onerror = () => resolve(false);
    xhr.onabort = () => resolve(false);
    abort.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
}

/** The files in one message box. */
export function useAttachments(accountId: string) {
  const [items, setItems] = useState<Pending[]>([]);
  const [notice, setNotice] = useState("");
  const live = useRef(new Map<string, AbortController>());
  const count = useRef(0);
  const patch = (key: string, p: Partial<Pending>) => setItems((old) => old.map((i) => (i.key === key ? { ...i, ...p } : i)));

  const add = useCallback(
    (files: File[]) => {
      setNotice("");
      for (const original of files) {
        if (count.current >= MAX_FILES) {
          setNotice(`Up to ${MAX_FILES} files per message. ${original.name ? `“${original.name}” wasn't added.` : ""}`);
          break;
        }
        // a pasted screenshot arrives as "image.png": give it a clearer name
        const file = /^image\.(png|jpe?g|gif|webp)$/i.test(original.name)
          ? new File([original], `Screenshot ${new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }).replace(/[/:]/g, "-")}.${original.name.split(".").pop()}`, { type: original.type })
          : original;
        const pre = precheckFile(file.name, file.size);
        const key = `f${++seq}`;
        if (!pre.ok) {
          setItems((old) => [...old, { key, name: file.name || "file", size: file.size, state: "error", progress: 0, error: pre.error }]);
          continue;
        }
        count.current++;
        const ctl = new AbortController();
        live.current.set(key, ctl);
        setItems((old) => [...old, { key, name: file.name, size: file.size, state: "uploading", progress: 0 }]);
        void (async () => {
          const fail = (error: string) => {
            count.current = Math.max(0, count.current - 1);
            patch(key, { state: "error", error });
          };
          const t = await startAttachment(accountId, file.name, file.size).catch(() => ({ ok: false as const, error: "The upload couldn't start. Try again." }));
          if (ctl.signal.aborted) {
            if (t.ok) void discardAttachment(accountId, t.id);
            return;
          }
          if (!t.ok) return fail(t.error);
          patch(key, { id: t.id, name: t.name });
          const sent = await put(t.path, t.token, file, t.mime, (p) => patch(key, { progress: p }), ctl.signal);
          if (ctl.signal.aborted) return void discardAttachment(accountId, t.id);
          if (!sent) {
            void discardAttachment(accountId, t.id);
            return fail(`“${file.name}” didn't upload. Check your connection and add it again.`);
          }
          patch(key, { state: "checking", progress: 100 });
          const c = await checkAttachment(accountId, t.id).catch(() => ({ ok: false as const, error: "The file couldn't be checked. Try again." }));
          if (ctl.signal.aborted) return void discardAttachment(accountId, t.id);
          if (!c.ok) return fail(c.error);
          live.current.delete(key);
          patch(key, { state: "ready", size: c.size });
        })();
      }
    },
    [accountId],
  );

  const remove = (key: string) => {
    const it = items.find((i) => i.key === key);
    if (!it) return;
    if (it.state !== "error") count.current = Math.max(0, count.current - 1);
    const ctl = live.current.get(key);
    if (ctl) ctl.abort();
    else if (it.id && it.state === "ready") void discardAttachment(accountId, it.id);
    live.current.delete(key);
    setItems((old) => old.filter((i) => i.key !== key));
  };

  /** after posting: the files now belong to the note, so they are only taken out of the box */
  const clear = useCallback(() => {
    live.current.clear();
    count.current = 0;
    setItems([]);
    setNotice("");
  }, []);

  const busy = items.some((i) => i.state === "uploading" || i.state === "checking");
  const ready = items.filter((i) => i.state === "ready" && i.id).map((i) => i.id!);
  return { items, add, remove, clear, busy, ready, notice };
}

/** Files dragged over an element, or pasted into it: what to hand to add(). */
export function filesFrom(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  return Array.from(dt.files ?? []);
}

/** The Attach button and the list of files in the box (name, size, progress, remove). */
export function AttachTray({ box, inputId, disabled }: { box: ReturnType<typeof useAttachments>; inputId: string; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="att-tray">
      <div className="att-row">
        <button type="button" className="btn sm ghost" onClick={() => input.current?.click()} disabled={disabled} aria-describedby={`${inputId}-help`}>
          <Icon n="paperclip" /> Attach
        </button>
        <input
          ref={input}
          id={inputId}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            box.add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <span id={`${inputId}-help`} className="faint small">Up to {MAX_FILES} files, 10 MB each. You can also drop files here or paste a screenshot.</span>
      </div>
      {box.notice ? <div className="small vault-err" role="alert">{box.notice}</div> : null}
      {box.items.length ? (
        <ul className="att-list" aria-label="Files to post">
          {box.items.map((i) => (
            <li key={i.key} className={`att-item ${i.state}`}>
              <Icon n={i.state === "error" ? "alert" : "file"} size={15} />
              <span className="att-name" title={i.name}>{i.name}</span>
              <span className="faint small nowrap">{sizeLabel(i.size)}</span>
              {i.state === "uploading" ? (
                <span className="att-progress" role="progressbar" aria-label={`Uploading ${i.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={i.progress}>
                  <span style={{ width: `${i.progress}%` }} />
                </span>
              ) : i.state === "checking" ? (
                <span className="faint small">Checking…</span>
              ) : i.state === "ready" ? (
                <span className="small att-ok"><Icon n="check" size={13} /> Ready</span>
              ) : null}
              <button type="button" className="iconbtn sm" onClick={() => box.remove(i.key)} aria-label={`Remove ${i.name}`} title="Remove">
                <Icon n="x" size={14} />
              </button>
              {i.state === "error" ? <span className="att-err small" role="alert">{i.error}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Drag-and-drop and paste for a message box (the textarea's wrapper and the textarea). */
export function useDropAndPaste(box: ReturnType<typeof useAttachments>) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  return {
    over,
    zone: {
      onDragEnter: (e: React.DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current++;
        setOver(true);
      },
      onDragOver: (e: React.DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!hasFiles(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(false);
      },
      onDrop: (e: React.DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        box.add(filesFrom(e.dataTransfer));
      },
    },
    onPaste: (e: React.ClipboardEvent) => {
      const files = filesFrom(e.clipboardData);
      if (!files.length) return; // ordinary text pastes as usual
      e.preventDefault();
      box.add(files);
    },
  };
}

// ---------------------------------------------------------------- posted files

export type NoteFile = { id: string; name: string; size: number; mime: string; preview?: string | null };

/**
 * Opens a PDF in a new tab or downloads another file. The tab is opened during the click itself (browsers block a
 * tab opened later, after the link arrives), then pointed at the file.
 */
async function openFile(f: NoteFile): Promise<string | null> {
  const tab = opensInTab(f.mime) ? window.open("about:blank", "_blank") : null;
  if (tab) tab.opener = null;
  const r = await attachmentLink(f.id);
  if (!r.ok) {
    tab?.close();
    return r.error;
  }
  if (tab) tab.location.href = r.url;
  else if (opensInTab(f.mime)) window.location.assign(r.url); // pop-ups blocked: open it here instead
  else {
    const a = document.createElement("a");
    a.href = r.url;
    a.rel = "noopener";
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  return null;
}

/** The files on a posted note or request. Images show a small preview that opens larger; the rest are chips. */
export function NoteFiles({ accountId, files, canRemove, adminRemove }: { accountId: string; files: NoteFile[]; canRemove: boolean; adminRemove?: boolean }) {
  const [view, setView] = useState<{ f: NoteFile; url: string } | null>(null);
  const [gone, setGone] = useState<NoteFile | null>(null);
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  if (!files.length) return null;
  const show = (f: NoteFile) => {
    setErr("");
    if (!isPreviewable(f.mime)) {
      const pending = openFile(f); // starts inside the click, so a new tab is allowed
      return start(async () => {
        const e = await pending;
        if (e) setErr(e);
      });
    }
    start(async () => {
      const r = await attachmentLink(f.id);
      if (!r.ok) return setErr(r.error);
      setView({ f, url: r.url });
    });
  };
  const pics = files.filter((f) => isPreviewable(f.mime) && f.preview);
  const docs = files.filter((f) => !(isPreviewable(f.mime) && f.preview));
  return (
    <div className="note-files">
      {pics.length ? (
        <ul className="nf-thumbs" aria-label="Images">
          {pics.map((f) => (
            <li key={f.id} className="nf-thumb">
              <button type="button" onClick={() => show(f)} aria-label={`Open ${f.name} larger`} title={f.name}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived private link, not an optimisable asset */}
                <img src={f.preview!} alt={f.name} loading="lazy" />
              </button>
              {canRemove ? <button type="button" className="nf-x" onClick={() => setGone(f)} aria-label={`Remove ${f.name}`} title="Remove"><Icon n="x" size={12} /></button> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {docs.length ? (
        <ul className="nf-chips" aria-label="Files">
          {docs.map((f) => (
            <li key={f.id} className="nf-chip">
              <button type="button" className="nf-open" onClick={() => show(f)} disabled={busy} title={opensInTab(f.mime) ? "Opens in a new tab" : isPreviewable(f.mime) ? "Open" : "Downloads"}>
                <Icon n={opensInTab(f.mime) || isPreviewable(f.mime) ? "file" : "download"} size={14} />
                <span className="att-name">{f.name}</span>
                <span className="faint small nowrap">{sizeLabel(f.size)}</span>
              </button>
              {canRemove ? <button type="button" className="nf-x" onClick={() => setGone(f)} aria-label={`Remove ${f.name}`} title="Remove"><Icon n="x" size={12} /></button> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {err ? <div className="small vault-err" role="alert">{err}</div> : null}
      {view ? (
        <Modal title={view.f.name} onClose={() => setView(null)} wide>
          <div className="nf-big">
            {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived private link */}
            <img src={view.url} alt={view.f.name} />
          </div>
        </Modal>
      ) : null}
      {gone ? <RemoveFile accountId={accountId} f={gone} adminRemove={adminRemove} onClose={() => setGone(null)} /> : null}
    </div>
  );
}

function RemoveFile({ accountId, f, adminRemove, onClose }: { accountId: string; f: NoteFile; adminRemove?: boolean; onClose: () => void }) {
  const [busy, start] = useTransition();
  const [err, setErr] = useState("");
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <Modal
      title="Remove this file?"
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button ref={first} type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn primary danger-fill" disabled={busy} onClick={() => start(async () => {
            setErr("");
            const r = await removeNoteFile(accountId, f.id);
            if (!r.ok) return setErr(r.error);
            onClose();
          })}><Icon n="trash" /> {busy ? "Removing…" : "Remove file"}</button>
        </>
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        {err ? <div className="banner bad" role="alert"><Icon n="alert" /><div className="small">{err}</div></div> : null}
        <p style={{ margin: 0 }}>This removes <b className="mono">{f.name}</b> from the note. It can&apos;t be undone.</p>
        <p className="small muted" style={{ margin: 0 }}>{adminRemove ? "You're removing it as an admin. " : ""}The note stays, and its history says a file was removed (without its name).</p>
      </div>
    </Modal>
  );
}

