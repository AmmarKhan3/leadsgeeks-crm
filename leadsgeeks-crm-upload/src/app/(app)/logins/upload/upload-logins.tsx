"use client";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { Icon } from "@/components/icons";
import { LOGIN_TYPES, UPLOAD_FIELDS, checkUploadRows, defaultLoginName, guessColumns, nameKey, readUploadRows, type LoginType, type UploadField } from "@/lib/vault-core";
import { importLogins } from "../actions";

type Account = { id: string; business: string };
type Saved = { account_id: string; type: string; username: string };

/** Reads the first sheet of an .xlsx or a .csv into rows of text, in the browser. */
async function readFile(file: File): Promise<string[][]> {
  const XLSX = await import("xlsx");
  const buf = await file.arrayBuffer();
  const wb = /\.csv$/i.test(file.name) ? XLSX.read(new TextDecoder().decode(buf), { type: "string", raw: true }) : XLSX.read(buf, { type: "array" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return [];
  return (XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "", blankrows: false }) as unknown[][]).map((r) => r.map((c) => String(c ?? "")));
}

export function UploadLogins({ accounts, saved }: { accounts: Account[]; saved: Saved[] }) {
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [data, setData] = useState<string[][]>([]);
  const [keys, setKeys] = useState<string[]>([]);
  const [cols, setCols] = useState<Partial<Record<UploadField, number>>>({});
  const [fixes, setFixes] = useState<Record<string, string>>({});
  const [types, setTypes] = useState<Record<number, LoginType>>({});
  const [keepDupes, setKeepDupes] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState<{ saved: number; failed: { line: number; error: string }[] } | null>(null);
  const [busy, start] = useTransition();

  const rows = useMemo(() => readUploadRows(data, cols).map((r) => (types[r.line] ? { ...r, type: types[r.line] } : r)), [data, cols, types]);
  const checks = useMemo(() => checkUploadRows(rows, accounts, fixes, saved), [rows, accounts, fixes, saved]);
  const unmatched = useMemo(() => [...new Set(rows.filter((r, i) => r.client && !checks[i].accountId).map((r) => r.client))], [rows, checks]);
  const toSave = rows.map((r, i) => ({ r, c: checks[i] })).filter(({ c }) => !c.problems.length && c.accountId && (keepDupes || !c.duplicate));
  const dupes = checks.filter((c) => c.duplicate && !c.problems.length).length;
  const bad = checks.filter((c) => c.problems.length).length;

  const onFile = async (file: File | undefined) => {
    setErr("");
    setResult(null);
    if (!file) return;
    if (!/\.(xlsx|csv)$/i.test(file.name)) return setErr("Choose an .xlsx or .csv file.");
    if (file.size > 10 * 1024 * 1024) return setErr("That file is over 10 MB. Split it into smaller files.");
    try {
      const all = await readFile(file);
      if (all.length < 2) return setErr("The file needs a header row and at least one login.");
      const [head, ...body] = all;
      if (body.length > 2000) return setErr("Upload at most 2,000 logins at a time.");
      setFileName(file.name);
      setHeaders(head.map((h) => h.trim()));
      setData(body);
      setCols(guessColumns(head));
      setFixes({});
      setTypes({});
      // one key per row of this upload: sending the same rows again (a retry) never saves them twice
      setKeys(body.map(() => crypto.randomUUID()));
    } catch {
      setErr("That file could not be read. Save it again as .xlsx or .csv and retry.");
    }
  };

  const save = () =>
    start(async () => {
      setErr("");
      const payload = toSave.map(({ r, c }) => ({
        importKey: keys[r.line - 1],
        accountId: c.accountId!,
        name: defaultLoginName(r),
        type: r.type,
        url: r.url,
        username: r.username,
        password: r.password,
        note: r.note,
      }));
      const res = await importLogins(payload);
      if (!res.ok) return setErr(res.error);
      const lineOf = new Map(toSave.map(({ r }) => [keys[r.line - 1], r.line]));
      setResult({ saved: res.saved, failed: res.failed.map((f) => ({ line: lineOf.get(f.importKey) ?? 0, error: f.error })) });
    });

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="card">
        <div className="card-h"><h3>1. Choose the file</h3></div>
        <div className="card-b stack" style={{ gap: 8 }}>
          <label className="btn" style={{ alignSelf: "flex-start" }}>
            <Icon n="upload" /> {fileName ? "Choose another file" : "Choose .xlsx or .csv"}
            <input type="file" accept=".xlsx,.csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          {fileName ? <span className="small muted">{fileName} · {rows.length} rows with data</span> : <span className="small muted">First row: column names. One login per row. Columns can be in any order.</span>}
          {err ? <div className="small vault-err" role="alert">{err}</div> : null}
        </div>
      </div>

      {headers.length ? (
        <>
          <div className="card">
            <div className="card-h"><h3>2. Match the columns</h3></div>
            <div className="card-b">
              <div className="grid c4" style={{ gap: 12 }}>
                {UPLOAD_FIELDS.map((f) => (
                  <div className="field" key={f.key}>
                    <label htmlFor={`col-${f.key}`}>{f.label}{f.required ? " (needed)" : ""}</label>
                    <select id={`col-${f.key}`} value={cols[f.key] ?? ""} onChange={(e) => setCols({ ...cols, [f.key]: e.target.value === "" ? undefined : Number(e.target.value) })}>
                      <option value="">Not in the file</option>
                      {headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {unmatched.length ? (
            <div className="card">
              <div className="card-h"><h3>3. Fix client names</h3><span className="muted small">{unmatched.length} name{unmatched.length === 1 ? "" : "s"} did not match exactly</span></div>
              <div className="card-b stack" style={{ gap: 10 }}>
                {unmatched.map((n) => (
                  <div className="row" key={n} style={{ gap: 10 }}>
                    <span style={{ minWidth: "24ch" }}><b>{n}</b></span>
                    <label className="sr-only" htmlFor={`fix-${nameKey(n)}`}>Client for {n}</label>
                    <select id={`fix-${nameKey(n)}`} value={fixes[nameKey(n)] ?? ""} onChange={(e) => setFixes({ ...fixes, [nameKey(n)]: e.target.value })} style={{ maxWidth: 360 }}>
                      <option value="">Choose the client…</option>
                      {accounts.map((a) => <option key={a.id} value={a.id}>{a.business}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="card">
            <div className="card-h">
              <h3>{unmatched.length ? "4" : "3"}. Check and save</h3>
              <span className="muted small">{toSave.length} to save · {dupes} duplicate{dupes === 1 ? "" : "s"} · {bad} with problems</span>
              <span className="spacer" />
              {dupes ? (
                <label className="row small" style={{ gap: 6 }}>
                  <input type="checkbox" checked={keepDupes} onChange={(e) => setKeepDupes(e.target.checked)} /> Save duplicates too
                </label>
              ) : null}
              <button type="button" className="btn primary" disabled={busy || !toSave.length || cols.client == null} onClick={save}>
                {busy ? "Saving…" : result ? `Save again (${toSave.length})` : `Save ${toSave.length} login${toSave.length === 1 ? "" : "s"}`}
              </button>
            </div>
            {result ? (
              <div className={`banner ${result.failed.length ? "warn" : "ok"} vault-banner`} role="status" style={{ marginBottom: 12 }}>
                <div className="small">
                  <b>{result.saved} saved.</b>{" "}
                  {result.failed.length ? <>{result.failed.length} could not be saved: {result.failed.slice(0, 8).map((f) => `row ${f.line} (${f.error})`).join("; ")}. Saving again is safe: rows already saved are not added twice.</> : <>Done. <Link prefetch={false} className="link" href="/logins">Open Logins</Link></>}
                </div>
              </div>
            ) : null}
            <div className="tablewrap">
              <table className="tbl compact vault-tbl">
                <thead>
                  <tr>
                    <th scope="col">Row</th>
                    <th scope="col">Client</th>
                    <th scope="col">Login</th>
                    <th scope="col">Type</th>
                    <th scope="col">Username</th>
                    <th scope="col">Password</th>
                    <th scope="col">Check</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const c = checks[i];
                    const acc = accounts.find((a) => a.id === c.accountId);
                    return (
                      <tr key={r.line}>
                        <td data-label="Row" className="mono">{r.line}</td>
                        <td data-label="Client">{acc ? acc.business : <span className="vault-err">{r.client || "—"}</span>}</td>
                        <td data-label="Login">{defaultLoginName(r)}</td>
                        <td data-label="Type">
                          <label className="sr-only" htmlFor={`type-${r.line}`}>Type for row {r.line}</label>
                          <select id={`type-${r.line}`} value={r.type} onChange={(e) => setTypes({ ...types, [r.line]: e.target.value as LoginType })} style={{ padding: "3px 6px" }}>
                            {LOGIN_TYPES.map((t) => <option key={t}>{t}</option>)}
                          </select>
                        </td>
                        <td data-label="Username" className="mono">{r.username || <span className="vault-sub">blank</span>}</td>
                        <td data-label="Password" className="mono">{r.password ? "••••••••" : <span className="vault-sub">blank</span>}</td>
                        <td data-label="Check">
                          {c.problems.length ? (
                            <span className="pill bad">{c.problems.join(" · ")}</span>
                          ) : c.duplicate ? (
                            <span className="pill warn">{c.duplicate === "saved" ? "Already saved" : "Repeats an earlier row"}{keepDupes ? " · will save" : " · skipped"}</span>
                          ) : (
                            <span className="pill ok">Ready</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
