"use client";
import { useRef, useState, useTransition } from "react";
import { BACKEND_SPECIALTIES, BILLING_METHODS } from "@/lib/constants";
import { monthLabel, thisMonth, lastMonth, fmtDate } from "@/lib/format";
import { businessToday, monthsBack } from "@/lib/schedule";
import type { Profile } from "@/lib/supabase/server";
import { Icon } from "@/components/icons";
import { Modal, ModalForm } from "@/components/modal";
import { reportUrl, saveTeam, saveBilling, markPaid, addUpsell, startReportUpload, finishReportUpload, cancelReportUpload, deleteReport, setReportDates } from "./actions";
import { dayLabel, dueOfSlot, monthRange, pickSlot, prefillRange, rangeProblem, reportName, slotAllowed, type SlotPick } from "@/lib/report-range";
import { createClient } from "@/lib/supabase/client";

/** Reassign owners: the prototype's modal, saving through saveTeam. */
export function ReassignButton({ accountId, team, isAdmin, csId, leadId, salesId, backend, label, primary, autoOpen }: { accountId: string; team: Profile[]; isAdmin: boolean; csId: string | null; leadId: string | null; salesId: string | null; backend: { user_id: string; specialty: string }[]; label?: string; primary?: boolean; autoOpen?: boolean }) {
  const [open, setOpen] = useState(!!autoOpen);
  const [rows, setRows] = useState(backend.length ? backend : [{ user_id: "", specialty: "SEO" }]);
  const [busy, start] = useTransition();
  const by = (r: string) => team.filter((u) => u.active && u.role === r);
  // Only an admin may make a lead or an admin the CS owner or sales rep (the CS owner sees billing).
  // Everyone else picks from Customer Success / Sales; the current choice stays listed so saving keeps it.
  const withCurrent = (list: Profile[], id: string | null) => (id && !list.some((u) => u.id === id) ? [...team.filter((u) => u.id === id), ...list] : list);
  const csPeople = withCurrent(isAdmin ? [...by("cs"), ...by("lead"), ...by("admin")] : by("cs"), csId);
  const salesPeople = withCurrent(isAdmin ? [...by("sales"), ...by("lead"), ...by("admin")] : by("sales"), salesId);
  const nextSpec = () => BACKEND_SPECIALTIES.find((s) => !rows.some((r) => r.specialty === s)) ?? "Ads";
  return (
    <>
      <button type="button" className={`btn sm ${primary ? "primary" : ""}`} onClick={() => setOpen(true)}>
        <Icon n="users" /> {label ?? "Reassign"}
      </button>
      {open ? (
        <ModalForm title="Reassign owners" onClose={() => setOpen(false)} submitLabel="Save" busy={busy} action={(fd) => start(async () => { await saveTeam(accountId, fd); setOpen(false); })}>
          <div className="field">
            <label htmlFor="m-cs">Contact owner (Customer Success)</label>
            <select id="m-cs" name="cs_id" defaultValue={csId ?? ""}>
              <option value="">None</option>
              {csPeople.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
            {isAdmin ? null : <span className="hint">Customer Success people only. Ask an admin to make anyone else the CS owner.</span>}
          </div>
          <div className="field">
            <label htmlFor="m-lead">Team lead</label>
            <select id="m-lead" name="lead_id" defaultValue={leadId ?? ""}>
              <option value="">None</option>
              {withCurrent(by("lead"), leadId).map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Backend team</label>
            <BackendRows rows={rows} setRows={setRows} people={[...by("backend"), ...by("lead"), ...by("admin")]} />
            <span className="hint">One row per person. The SEO row is the primary owner.</span>
          </div>
          <div className="field">
            <label htmlFor="m-sales">Sales rep</label>
            <select id="m-sales" name="sales_id" defaultValue={salesId ?? ""}>
              <option value="">None</option>
              {salesPeople.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </div>
          <div className="banner info">
            <Icon n="info" />
            <div className="small">New team members get an in-app notification and a Slack post. Anyone removed loses access to this account unless they are a lead or admin.</div>
          </div>
          <button type="button" hidden onClick={() => setRows([...rows, { user_id: "", specialty: nextSpec() }])} />
        </ModalForm>
      ) : null}
    </>
  );
}

/** Rows of backend person + specialty, posting as backend_user[] / backend_specialty[]. */
export function BackendRows({ rows, setRows, people }: { rows: { user_id: string; specialty: string }[]; setRows: (r: { user_id: string; specialty: string }[]) => void; people: Profile[] }) {
  const nextSpec = () => BACKEND_SPECIALTIES.find((s) => !rows.some((r) => r.specialty === s)) ?? "Ads";
  return (
    <div>
      <div className="be-rows">
        {rows.length ? (
          rows.map((r, i) => (
            <div key={i} className="be-row">
              <select name="backend_user" value={r.user_id} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, user_id: e.target.value } : x)))} aria-label="Backend person">
                <option value="">Choose…</option>
                {people.map((u) => (
                  <option key={u.id} value={u.id}>{u.name}</option>
                ))}
              </select>
              <select name="backend_specialty" value={r.specialty} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, specialty: e.target.value } : x)))} aria-label="Specialty">
                {BACKEND_SPECIALTIES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              <button type="button" className="x" onClick={() => setRows(rows.filter((_, j) => j !== i))} title="Remove">
                <Icon n="x" />
              </button>
            </div>
          ))
        ) : (
          <span className="muted small">No backend person yet.</span>
        )}
      </div>
      <button type="button" className="btn sm" style={{ marginTop: 8 }} onClick={() => setRows([...rows, { user_id: "", specialty: nextSpec() }])}>
        <Icon n="plus" /> Add backend person
      </button>
    </div>
  );
}

export function ReportLink({ path, name }: { path: string; name: string }) {
  const [busy, start] = useTransition();
  return (
    <button className="btn sm ghost" disabled={busy} onClick={() => start(async () => { const url = await reportUrl(path); window.open(url, "_blank", "noopener"); })} title={name} type="button">
      <Icon n="eye" /> {busy ? "Opening…" : "View"}
    </button>
  );
}

export type ReportOnFile = { month: string; path: string; name: string; from: string | null; to: string | null };

/** The client's report settings the report windows need. */
export type ReportRules = { reportDay: number; countingFrom: string };

const reportTitle = (r: ReportOnFile) => reportName({ month: r.month, period_start: r.from, period_end: r.to });

/**
 * "Report covers": From and To, then the due date they count for, which the person may move to the one before or
 * after. `own` is the slot of the report being replaced or corrected (it counts as free).
 */
function RangeFields({ from, to, setFrom, setTo, today, pick, slot, setSlot, onFile, busy, own, fixedSlot }: {
  from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void; today: string;
  pick: SlotPick | null; slot: string | null; setSlot: (v: string | null) => void; onFile: ReportOnFile[]; busy: boolean; own: string | null;
  /** replacing: the due date stays the report's own */
  fixedSlot?: boolean;
}) {
  const [changing, setChanging] = useState(false);
  const has = (s: string) => s !== own && onFile.some((r) => r.month === s);
  const due = slot && pick ? pick.options.find((o) => o.slot === slot)?.due ?? null : null;
  return (
    <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend style={{ padding: 0, marginBottom: 6, fontWeight: 600 }}>Report covers</legend>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="m-from">From</label>
          {/* the window opens with the first field focused, so it works from the keyboard */}
          <input type="date" id="m-from" name="from" value={from} max={to || today} required disabled={busy} onChange={(e) => setFrom(e.target.value)} autoFocus />
        </div>
        <div className="field">
          <label htmlFor="m-to">To</label>
          <input type="date" id="m-to" name="to" value={to} min={from || undefined} max={today} required disabled={busy} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>
      {pick && due ? (
        <div className="row small" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }} id="m-counts">
          <span>Counts as the report due <b>{dayLabel(due)}</b></span>
          {fixedSlot ? null : changing ? (
            <select aria-label="The due date this report counts for" value={slot ?? ""} disabled={busy} onChange={(e) => setSlot(e.target.value)} autoFocus>
              {pick.options.map((o) => (
                <option key={o.slot} value={o.slot}>Due {dayLabel(o.due)}{o.slot === pick.slot ? " (from the dates)" : ""}{has(o.slot) ? " (has a report)" : ""}</option>
              ))}
            </select>
          ) : (
            <button type="button" className="btn sm ghost" onClick={() => setChanging(true)} disabled={busy} aria-label={`Change the due date (now ${dayLabel(due)})`}>Change</button>
          )}
        </div>
      ) : null}
    </fieldset>
  );
}

/** From, To and the slot they count for, with the checks the server makes again. */
function useRange(initial: { from: string; to: string }, rules: ReportRules, onFile: ReportOnFile[], own: string | null) {
  const today = businessToday();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [chosen, setChosen] = useState<string | null>(null);
  const problem = rangeProblem(from, to, today);
  const pick = problem ? null : pickSlot(to, rules.reportDay, rules.countingFrom, (s) => s !== own && onFile.some((r) => r.month === s));
  // a due date picked by hand stays only while it is still one of the choices
  const slot = pick ? (chosen && slotAllowed(chosen, pick) ? chosen : pick.slot) : null;
  return { today, from, to, setFrom, setTo, problem, pick, slot, setSlot: setChosen };
}

/**
 * Upload a report for a range of days, or replace one. The file goes to a new place first; the slot switches to it
 * only after the server has checked it is a PDF, so cancelling, a failed upload or a wrong file leaves the old report
 * as it was. A due date that already has a report says so, by file name and dates, and asks to confirm replacing it.
 */
function ReportUploadModal({ accountId, csName, rules, onFile, fixed, onClose }: {
  accountId: string;
  csName?: string | null;
  rules: ReportRules;
  onFile: ReportOnFile[];
  /** replacing this report: its due date stays; its dates are filled in and can be changed */
  fixed?: ReportOnFile;
  onClose: () => void;
}) {
  const latest = [...onFile].sort((a, b) => b.month.localeCompare(a.month))[0] ?? null;
  const r = useRange(
    fixed ? (fixed.from && fixed.to ? { from: fixed.from, to: fixed.to } : monthRange(fixed.month)) : prefillRange(latest ? { month: latest.month, start: latest.from, end: latest.to } : null, businessToday()),
    rules, onFile, fixed?.month ?? null,
  );
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sure, setSure] = useState(false);
  const [err, setErr] = useState("");
  const cancelled = useRef(false);
  // once the server is checking and saving the file, the answer is awaited: cancelling then could not undo it
  const [committing, setCommitting] = useState(false);
  const slot = fixed ? fixed.month : r.slot;
  // replacing: the dates must still count for this report's own due date (or the one before or after)
  const wrongSlot = fixed && r.pick && !slotAllowed(fixed.month, r.pick) ? r.pick : null;
  const current = slot ? onFile.find((x) => x.month === slot) ?? null : null;
  const [sureFor, setSureFor] = useState<string | null>(null);
  const confirmed = sure && sureFor === current?.path;
  const close = () => {
    if (committing) return;
    cancelled.current = true;
    onClose();
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErr("");
    if (r.problem) return setErr(r.problem);
    if (wrongSlot) return setErr(`These dates count for the report due ${dayLabel(wrongSlot.due)}. Use Edit dates to move a report to another due date.`);
    if (!slot) return setErr("Enter both dates the report covers.");
    if (!file) return setErr("Choose a PDF.");
    if (file.type && file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) return setErr("Upload a PDF.");
    if (file.size > 25 * 1024 * 1024) return setErr("PDFs can be up to 25 MB.");
    if (current && !confirmed) return setErr(`Tick the box to confirm you want to replace ${current.name}.`);
    const still = current ? ` ${current.name} is still the report for ${reportTitle(current)}.` : "";
    cancelled.current = false;
    setBusy(true);
    try {
      setStep("Starting…");
      const t = await startReportUpload(accountId, slot);
      if (!t.ok) return setErr(t.error);
      setStep("Uploading…");
      const { error } = await createClient().storage.from("reports").uploadToSignedUrl(t.path, t.token, file, { contentType: "application/pdf" });
      if (error || cancelled.current) {
        await cancelReportUpload(accountId, slot, t.path);
        if (!cancelled.current) setErr(`The upload didn't finish.${still} Check your connection and try again.`);
        return;
      }
      setStep("Checking and saving the file…");
      setCommitting(true);
      let res;
      try {
        res = await finishReportUpload(accountId, slot, t.path, file.name, current?.path ?? null, r.from, r.to);
      } catch {
        // the server may have saved it: don't claim either way
        return setErr("The answer didn't come back, so it isn't clear whether the new file was saved. Close this window and check the list before trying again.");
      }
      if (!res.ok) return setErr(res.error);
      onClose();
    } catch {
      setErr(`Something went wrong.${still} Try again.`);
    } finally {
      setBusy(false);
      setStep("");
      setCommitting(false);
    }
  };
  const replacing = !!current;
  const due = slot && r.pick ? dueOfSlot(slot, rules.reportDay) : null;
  return (
    <Modal title={fixed ? `Replace the ${reportTitle(fixed)} report` : "Upload monthly report"} onClose={close} locked={committing}>
      <form onSubmit={submit} className="stack" style={{ gap: 14 }} aria-busy={busy} noValidate>
        {err ? <div className="banner bad" role="alert"><Icon n="alert" /><div className="small">{err}</div></div> : null}
        <RangeFields from={r.from} to={r.to} setFrom={r.setFrom} setTo={r.setTo} today={r.today} pick={wrongSlot ? null : r.pick} slot={slot} setSlot={r.setSlot} onFile={onFile} busy={busy} own={fixed?.month ?? null} fixedSlot={!!fixed} />
        {r.problem && (r.from || r.to) ? <div className="small" style={{ color: "var(--bad)" }} id="m-range-problem">{r.problem}</div> : null}
        {wrongSlot ? <div className="small" style={{ color: "var(--bad)" }} id="m-range-problem">These dates count for the report due {dayLabel(wrongSlot.due)}, not this one. Pick dates for this report, or use Edit dates to move it.</div> : null}
        {current && due ? (
          <div className="banner warn" id="m-replace-note">
            <Icon n="alert" />
            <div className="small">
              <b>The report due {dayLabel(due)} already has a file: <span className="mono">{current.name}</span> ({reportTitle(current)}).</b> Uploading replaces it. The old file is removed once the new one is checked; if anything goes wrong, the old one stays.
              <label className="check-line">
                <input type="checkbox" checked={confirmed} onChange={(e) => { setSure(e.target.checked); setSureFor(current.path); }} disabled={busy} /> Replace <span className="mono">{current.name}</span>
              </label>
            </div>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="m-file">{replacing ? "New file" : "File"}</label>
          <label className="dropzone" htmlFor="m-file">
            <Icon n="file" />
            <div>{file ? <b>{file.name}</b> : <><b>Choose a PDF</b> or drop it here</>}</div>
            <input type="file" id="m-file" name="file" accept="application/pdf,.pdf" required disabled={busy} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        </div>
        <div className="banner info">
          <Icon n="info" />
          <div className="small">{csName ? `${csName} (CS owner) will be notified in-app and on Slack.` : "The CS owner will be notified in-app and on Slack."}</div>
        </div>
        <div className="modal-f" style={{ margin: "6px -20px -20px", borderTop: "1px solid var(--line)" }}>
          <span role="status" aria-live="polite" className="small muted" style={{ marginRight: "auto" }}>{step}</span>
          <button type="button" className="btn" onClick={close} disabled={committing} title={committing ? "Saving: wait for the answer" : undefined}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !!r.problem || !!wrongSlot || (replacing && !confirmed)}>
            <Icon n={replacing ? "refresh" : "upload"} /> {busy ? "Working…" : replacing ? "Replace report" : "Upload"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Correct a report's dates without uploading it again. It never moves onto a due date that has a report. */
function ReportDatesModal({ accountId, rules, onFile, report, onClose }: { accountId: string; rules: ReportRules; onFile: ReportOnFile[]; report: ReportOnFile; onClose: () => void }) {
  const r = useRange(report.from && report.to ? { from: report.from, to: report.to } : monthRange(report.month), rules, onFile, report.month);
  const [busy, start] = useTransition();
  const [err, setErr] = useState("");
  const other = r.slot && r.slot !== report.month ? onFile.find((x) => x.month === r.slot) ?? null : null;
  const unchanged = r.from === report.from && r.to === report.to && r.slot === report.month;
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErr("");
    if (r.problem) return setErr(r.problem);
    if (!r.slot) return;
    if (other) return setErr(`The report due ${dayLabel(dueOfSlot(r.slot, rules.reportDay))} already has a file (${other.name}). Pick another due date, or replace or delete that report first.`);
    const slot = r.slot;
    start(async () => {
      let res;
      try {
        res = await setReportDates(accountId, report.month, report.path, report.from, report.to, r.from, r.to, slot);
      } catch {
        return setErr("The answer didn't come back, so it isn't clear whether the dates were saved. Close this window and check the list.");
      }
      if (!res.ok) return setErr(res.error);
      onClose();
    });
  };
  return (
    <Modal title={`Edit the dates of the ${reportTitle(report)} report`} onClose={() => !busy && onClose()} locked={busy}>
      <form onSubmit={save} className="stack" style={{ gap: 14 }} aria-busy={busy} noValidate>
        {err ? <div className="banner bad" role="alert"><Icon n="alert" /><div className="small">{err}</div></div> : null}
        <p className="small muted" style={{ margin: 0 }}>For <span className="mono">{report.name}</span>. The file stays as it is.</p>
        <RangeFields from={r.from} to={r.to} setFrom={r.setFrom} setTo={r.setTo} today={r.today} pick={r.pick} slot={r.slot} setSlot={r.setSlot} onFile={onFile} busy={busy} own={report.month} />
        {r.problem && (r.from || r.to) ? <div className="small" style={{ color: "var(--bad)" }} id="m-range-problem">{r.problem}</div> : null}
        {other ? <div className="banner warn" id="m-slot-taken"><Icon n="alert" /><div className="small">That due date already has a report: <span className="mono">{other.name}</span> ({reportTitle(other)}). Pick another due date, or replace or delete that report first.</div></div> : null}
        <div className="modal-f" style={{ margin: "6px -20px -20px", borderTop: "1px solid var(--line)" }}>
          <span role="status" aria-live="polite" className="small muted" style={{ marginRight: "auto" }}>{busy ? "Saving…" : ""}</span>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !!r.problem || !!other || unchanged}>{busy ? "Saving…" : "Save dates"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function UploadReportButton({ accountId, csName, rules, onFile }: { accountId: string; csName?: string | null; rules: ReportRules; onFile: ReportOnFile[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn primary sm" onClick={() => setOpen(true)}>
        <Icon n="upload" /> Upload report
      </button>
      {open ? <ReportUploadModal accountId={accountId} csName={csName} rules={rules} onFile={onFile} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Edit dates, Replace and Delete on one report row (for the people who may upload for this client). */
export function ReportRowActions({ accountId, csName, rules, onFile, report }: { accountId: string; csName?: string | null; rules: ReportRules; onFile: ReportOnFile[]; report: ReportOnFile }) {
  const [mode, setMode] = useState<"" | "dates" | "replace" | "delete">("");
  const [busy, start] = useTransition();
  const [err, setErr] = useState("");
  const label = reportTitle(report);
  return (
    <>
      <button type="button" className="btn sm ghost" onClick={() => setMode("dates")} aria-label={`Edit the dates of the ${label} report`}><Icon n="edit" /> Edit dates</button>
      <button type="button" className="btn sm ghost" onClick={() => setMode("replace")} aria-label={`Replace the ${label} report`}><Icon n="refresh" /> Replace</button>
      <button type="button" className="btn sm ghost danger" onClick={() => { setErr(""); setMode("delete"); }} aria-label={`Delete the ${label} report`}><Icon n="trash" /> Delete</button>
      {mode === "dates" ? <ReportDatesModal accountId={accountId} rules={rules} onFile={onFile} report={report} onClose={() => setMode("")} /> : null}
      {mode === "replace" ? <ReportUploadModal accountId={accountId} csName={csName} rules={rules} onFile={onFile} fixed={report} onClose={() => setMode("")} /> : null}
      {mode === "delete" ? (
        <Modal
          title={`Delete the ${label} report?`}
          onClose={() => !busy && setMode("")}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setMode("")} disabled={busy} autoFocus>Cancel</button>
              <button type="button" className="btn primary danger-fill" disabled={busy} onClick={() => start(async () => {
                setErr("");
                const r = await deleteReport(accountId, report.month, report.path);
                if (!r.ok) return setErr(r.error);
                setMode("");
              })}><Icon n="trash" /> {busy ? "Deleting…" : "Delete report"}</button>
            </>
          }
        >
          <div className="stack" style={{ gap: 12 }}>
            {err ? <div className="banner bad" role="alert"><Icon n="alert" /><div className="small">{err}</div></div> : null}
            <p style={{ margin: 0 }}>This deletes <b className="mono">{report.name}</b>, the report for <b>{label}</b> (due {dayLabel(dueOfSlot(report.month, rules.reportDay))}). It can&apos;t be undone.</p>
            <p className="small muted" style={{ margin: 0 }}>That due date will count as not uploaded again on this client, the dashboard and reminders. {csName ? `${csName} (CS owner)` : "The CS owner"} will be told.</p>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

type BillingRow = { mrr: number; billing_day: number; method: string; started_on: string | null } | null;

export function EditBillingButton({ accountId, billing, clientSince }: { accountId: string; billing: BillingRow; clientSince: string }) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  return (
    <>
      <button type="button" className={`btn sm ${billing ? "" : "primary"}`} onClick={() => setOpen(true)}>
        <Icon n="edit" /> {billing ? "Edit" : "Set up billing"}
      </button>
      {open ? (
        <ModalForm title="Edit billing" onClose={() => setOpen(false)} submitLabel="Save" busy={busy} action={(fd) => start(async () => { await saveBilling(accountId, fd); setOpen(false); })}>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="m-mrr">Monthly recurring charge ($)</label>
              <input type="number" id="m-mrr" name="mrr" defaultValue={billing?.mrr ?? ""} min={0} step={1} required />
            </div>
            <div className="field">
              <label htmlFor="m-day">Billing day of month</label>
              <input type="number" id="m-day" name="billing_day" defaultValue={billing?.billing_day ?? 1} min={1} max={28} required />
            </div>
            <div className="field">
              <label htmlFor="m-method">Billing method</label>
              <select id="m-method" name="method" defaultValue={billing?.method ?? "Card"}>
                {BILLING_METHODS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="m-start">Client since</label>
              <input type="date" id="m-start" name="started_on" defaultValue={billing?.started_on ?? clientSince} />
            </div>
            <div className="field span2 hint">Billing is month to month: the charge is due on the billing day every month. There is no contract term or renewal date.</div>
          </div>
        </ModalForm>
      ) : null}
    </>
  );
}

export function LogPaymentButton({ accountId, amount, method, paidMonths, primary, meName }: { accountId: string; amount: number; method: string; paidMonths: string[]; primary?: boolean; meName: string }) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const months = monthsBack(6);
  const firstOpen = [...months].reverse().find((m) => !paidMonths.includes(m)) ?? thisMonth();
  return (
    <>
      <button type="button" className={`btn sm ${primary ? "primary" : ""}`} onClick={() => setOpen(true)}>
        <Icon n="plus" /> Log payment
      </button>
      {open ? (
        <ModalForm title="Log payment" onClose={() => setOpen(false)} submitLabel={<><Icon n="check" /> Mark collected</>} busy={busy} action={(fd) => start(async () => { await markPaid(accountId, fd); setOpen(false); })}>
          <div className="form-grid">
            <div className="field span2">
              <label htmlFor="m-pmonth">Month covered</label>
              <select id="m-pmonth" name="month" defaultValue={firstOpen}>
                {months.map((m) => (
                  <option key={m} value={m}>{monthLabel(m)}{paidMonths.includes(m) ? " · already logged" : ""}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="m-pamount">Amount received ($)</label>
              <input type="number" id="m-pamount" name="amount" defaultValue={amount} min={0} step={1} required />
            </div>
            <div className="field">
              <label htmlFor="m-pdate">Date received</label>
              <input type="date" id="m-pdate" name="collected_on" defaultValue={businessToday()} />
            </div>
            <div className="field">
              <label htmlFor="m-pmethod">Method</label>
              <select id="m-pmethod" name="method" defaultValue={method}>
                {BILLING_METHODS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="m-pnote">Note</label>
              <input type="text" id="m-pnote" name="note" placeholder="Partial payment, late fee waived, check #…" />
            </div>
            <div className="banner info span2">
              <Icon n="info" />
              <div className="small">Logged as collected by {meName}. If a payment for that month already exists it will be replaced.</div>
            </div>
          </div>
        </ModalForm>
      ) : null}
    </>
  );
}

export function AddUpsellButton({ accountId }: { accountId: string }) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  return (
    <>
      <button type="button" className="btn primary sm" onClick={() => setOpen(true)}>
        <Icon n="plus" /> Add upsell
      </button>
      {open ? (
        <ModalForm title="Add upsell" onClose={() => setOpen(false)} submitLabel="Add upsell" busy={busy} action={(fd) => start(async () => { await addUpsell(accountId, fd); setOpen(false); })}>
          <div className="form-grid">
            <div className="field span2">
              <label htmlFor="m-uname">What was sold</label>
              <input type="text" id="m-uname" name="name" placeholder="e.g. Google Ads management, Website redesign" required />
            </div>
            <div className="field">
              <label htmlFor="m-uamount">Amount ($)</label>
              <input type="number" id="m-uamount" name="amount" min={0} step={1} placeholder="0" required />
            </div>
            <div className="field">
              <label htmlFor="m-ukind">Type</label>
              <select id="m-ukind" name="recurring" defaultValue="1">
                <option value="1">Recurring (adds to MRR)</option>
                <option value="0">One-time</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="m-udate">Date sold</label>
              <input type="date" id="m-udate" name="sold_on" defaultValue={businessToday()} />
            </div>
          </div>
        </ModalForm>
      ) : null}
    </>
  );
}

export function Confirm({ label, prompt, action, className, icon }: { label: string; prompt: string; action: (reason: string) => Promise<void>; className?: string; icon?: string }) {
  const [busy, start] = useTransition();
  return (
    <button
      className={className ?? "btn sm"}
      disabled={busy}
      type="button"
      onClick={() => {
        const r = window.prompt(prompt);
        if (r === null) return;
        start(() => action(r));
      }}
    >
      {icon ? <Icon n={icon} /> : null}
      {label}
    </button>
  );
}

/** Small client wrapper so a server page can show a modal with arbitrary content behind a button. */
export function ModalButton({ label, title, className, children, icon }: { label: React.ReactNode; title: string; className?: string; children: React.ReactNode; icon?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className ?? "btn sm"} onClick={() => setOpen(true)}>
        {icon ? <Icon n={icon} /> : null}
        {label}
      </button>
      {open ? (
        <Modal title={title} onClose={() => setOpen(false)}>
          {children}
        </Modal>
      ) : null}
    </>
  );
}

export { fmtDate, lastMonth };
