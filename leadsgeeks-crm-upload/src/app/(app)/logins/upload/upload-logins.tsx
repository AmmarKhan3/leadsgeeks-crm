"use client";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { Icon } from "@/components/icons";
import {
  LOGIN_TYPES, UPLOAD_FIELDS, defaultLoginName, defaultTarget, guessColumns, matchClientNames, nameKey, noteWithPage, planUpload, readUploadRows,
  type ClashPick, type LoginType, type MatchAccount, type NameMatch, type SkipReason, type UploadField, type UploadTarget,
} from "@/lib/vault-core";
import { readSheets, type SheetRows } from "@/lib/upload-file";
import { importLogins } from "../actions";

type Saved = { place: string; type: string; username: string; url: string };

/** Reads every tab with data of an .xlsx (a .csv is one tab) into rows of text, in the browser. */
async function readFile(file: File): Promise<SheetRows[]> {
  const XLSX = await import("xlsx");
  return readSheets(XLSX as unknown as Parameters<typeof readSheets>[0], await file.arrayBuffer(), /\.csv$/i.test(file.name));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The spreadsheet upload (admins). Exact client names go to that CRM client; names close to a CRM client wait under
 * "Check these names" for the admin to decide; everything else is preset to Other clients, one entry per name.
 * Passwords stay hidden on screen and are encrypted on the server as they are saved.
 */
export function UploadLogins({ accounts, others, saved }: { accounts: MatchAccount[]; others: { id: string; name: string }[]; saved: Saved[] }) {
  const [fileName, setFileName] = useState("");
  const [sheets, setSheets] = useState<SheetRows[]>([]);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [picks, setPicks] = useState<Record<string, ClashPick>>({});
  const [headers, setHeaders] = useState<string[]>([]);
  const [data, setData] = useState<string[][]>([]);
  // one key per spreadsheet row of this upload, by row number: sending the same rows again never saves them twice
  const [keys, setKeys] = useState<Record<number, string>>({});
  const [rowNumbers, setRowNumbers] = useState<number[]>([]);
  const [cols, setCols] = useState<Partial<Record<UploadField, number>>>({});
  const [choices, setChoices] = useState<Record<string, UploadTarget | null>>({});
  const [types, setTypes] = useState<Record<number, LoginType>>({});
  const [keepDupes, setKeepDupes] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState<{ toClients: number; toOthers: number; failed: { line: number; error: string }[] } | null>(null);
  const [busy, start] = useTransition();

  const rows = useMemo(() => readUploadRows(data, cols, rowNumbers).map((r) => (types[r.line] ? { ...r, type: types[r.line] } : r)), [data, cols, rowNumbers, types]);
  const matches = useMemo(() => matchClientNames(rows, accounts, others), [rows, accounts, others]);
  const plan = useMemo(() => planUpload(rows, matches, choices, saved, others, keepDupes, picks), [rows, matches, choices, saved, others, keepDupes, picks]);
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a.business])), [accounts]);
  const toCheck = matches.filter((m) => m.kind === "check");
  const toOther = matches.filter((m) => m.kind === "other");
  const exact = matches.filter((m) => m.kind === "exact");
  const go = plan.planned.filter((p) => !p.skip);
  const t = plan.totals;
  const choiceOf = (m: NameMatch) => (choices[m.key] !== undefined ? choices[m.key] : defaultTarget(m));
  const choose = (m: NameMatch, v: UploadTarget | null) => setChoices((c) => ({ ...c, [m.key]: v }));

  const onFile = async (file: File | undefined) => {
    setErr("");
    setResult(null);
    if (!file) return;
    if (!/\.(xlsx|csv)$/i.test(file.name)) return setErr("Choose an .xlsx or .csv file.");
    if (file.size > 10 * 1024 * 1024) return setErr("That file is over 10 MB. Split it into smaller files.");
    try {
      const book = await readFile(file);
      if (!book.length) return setErr("The file has no data.");
      setFileName(file.name);
      setSheets(book);
      loadSheet(book, 0);
    } catch {
      setErr("That file could not be read. Save it again as .xlsx or .csv and retry.");
    }
  };

  // reads one tab of the file; the other tabs are not included
  const loadSheet = (book: SheetRows[], i: number) => {
    setErr("");
    setResult(null);
    setSheetIdx(i);
    const all = book[i]?.rows ?? [];
    const nums = book[i]?.rowNumbers ?? [];
    // the first row with text is the header; every other row keeps the number the spreadsheet shows for it
    const [head = [], ...body] = all;
    const bodyNums = nums.slice(1);
    setChoices({});
    setTypes({});
    setPicks({});
    if (all.length < 2) {
      setHeaders([]);
      setData([]);
      return setErr(`The tab “${book[i]?.name ?? ""}” needs a header row and at least one login.`);
    }
    if (body.length > 2000) {
      setHeaders([]);
      setData([]);
      return setErr("Upload at most 2,000 logins at a time.");
    }
    setHeaders(head.map((h) => h.trim()));
    setData(body);
    setCols(guessColumns(head));
    setRowNumbers(bodyNums);
    setKeys(Object.fromEntries(bodyNums.map((n) => [n, crypto.randomUUID()])));
  };

  const save = () =>
    start(async () => {
      setErr("");
      const websiteOf = new Map(matches.map((m) => [m.key, m.website]));
      const payload = go.map(({ row: r, target, url, movedToNote }) => ({
        importKey: keys[r.line],
        accountId: target!.to === "account" ? target!.id : null,
        otherName: target!.to === "other" ? target!.name.trim() : null,
        otherWebsite: target!.to === "other" ? websiteOf.get(nameKey(r.client)) ?? "" : "",
        name: defaultLoginName(r),
        type: r.type,
        url,
        username: r.username,
        password: r.password,
        note: noteWithPage(r, movedToNote),
      }));
      const res = await importLogins(payload);
      if (!res.ok) return setErr(res.error);
      const lineOf = new Map(go.map(({ row }) => [keys[row.line], row.line]));
      setResult({ toClients: res.toClients, toOthers: res.toOthers, failed: res.failed.map((f) => ({ line: lineOf.get(f.importKey) ?? 0, error: f.error })) });
    });

  // a picker for one name: its suggestions, every CRM client, or Other clients
  const picker = (m: NameMatch, id: string) => {
    const c = choiceOf(m);
    const value = !c ? "" : c.to === "other" ? "other" : `a:${c.id}`;
    const suggested = new Set(m.suggestions.map((s) => s.id));
    return (
      <select
        id={id}
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          choose(m, !v ? null : v === "other" ? { to: "other", name: m.existingOther ?? m.name } : { to: "account", id: v.slice(2) });
        }}
        style={{ maxWidth: 360 }}
      >
        <option value="">Choose…</option>
        {m.suggestions.length ? (
          <optgroup label="Likely client">
            {m.suggestions.map((s) => <option key={s.id} value={`a:${s.id}`}>{s.business} ({s.why})</option>)}
          </optgroup>
        ) : null}
        <option value="other">Other client (not in the CRM)</option>
        <optgroup label="All CRM clients">
          {accounts.filter((a) => !suggested.has(a.id)).map((a) => <option key={a.id} value={`a:${a.id}`}>{a.business}</option>)}
        </optgroup>
      </select>
    );
  };

  const step = (() => {
    let n = 2;
    return () => ++n;
  })();

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="card">
        <div className="card-h"><h3>1. Choose the file</h3></div>
        <div className="card-b stack" style={{ gap: 8 }}>
          <label className="btn" style={{ alignSelf: "flex-start" }}>
            <Icon n="upload" /> {fileName ? "Choose another file" : "Choose .xlsx or .csv"}
            <input type="file" accept=".xlsx,.csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          {fileName ? <span className="small muted">{fileName} · {rows.length} rows with data{sheets.length > 1 ? ` in “${sheets[sheetIdx]?.name}”` : ""}</span> : <span className="small muted">First row: column names. One login per row. Columns can be in any order.</span>}
          {sheets.length > 1 ? (
            <div className="banner info up-tabs" role="status">
              <div className="stack" style={{ gap: 8 }}>
                <span className="small">
                  This file has {sheets.length} tabs with data. Only one tab is read at a time: the others ({sheets.filter((_, i) => i !== sheetIdx).map((x) => `“${x.name}”`).join(", ")}) are not included. Upload again with another tab to add those.
                </span>
                <div className="row" style={{ gap: 8 }}>
                  <label htmlFor="up-tab" className="small"><b>Tab to read</b></label>
                  <select id="up-tab" value={sheetIdx} onChange={(e) => loadSheet(sheets, Number(e.target.value))} style={{ maxWidth: 320 }}>
                    {sheets.map((x, i) => <option key={i} value={i}>{x.name} ({Math.max(0, x.rows.length - 1)} rows)</option>)}
                  </select>
                </div>
              </div>
            </div>
          ) : null}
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

          {toCheck.length ? (
            <div className="card">
              <div className="card-h">
                <h3>{step()}. Check these names</h3>
                <span className="muted small">{plural(toCheck.length, "name")} close to a CRM client · {t.toCheck ? `${t.toCheck} still to decide` : "all decided"}</span>
              </div>
              <div className="card-b stack" style={{ gap: 4 }}>
                <p className="muted small" style={{ margin: "0 0 6px" }}>These names are not an exact match. Pick the client they belong to, or “Other client”. Logins under a name you have not decided are not saved.</p>
                {toCheck.map((m) => (
                  <div className={`up-name ${choiceOf(m) ? "" : "todo"}`} key={m.key}>
                    <span className="up-n"><b>{m.name}</b> <span className="muted small">· {plural(m.rows, "login")}</span></span>
                    <label className="sr-only" htmlFor={`pick-${m.key}`}>Client for {m.name}</label>
                    {picker(m, `pick-${m.key}`)}
                    {m.suggestions[0] && !choiceOf(m) ? (
                      <button type="button" className="btn sm" onClick={() => choose(m, { to: "account", id: m.suggestions[0].id })}>Use {m.suggestions[0].business}</button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {toOther.length ? (
            <div className="card">
              <div className="card-h">
                <h3>{step()}. Other clients</h3>
                <span className="muted small">{plural(toOther.length, "name")} with no CRM client</span>
              </div>
              <div className="card-b stack" style={{ gap: 4 }}>
                <p className="muted small" style={{ margin: "0 0 6px" }}>These go under “Other clients” in the vault, one entry per name. Change the name to merge two spellings, or send a name to a CRM client instead.</p>
                {toOther.map((m) => {
                  const c = choiceOf(m);
                  const asOther = c?.to === "other";
                  const known = asOther && others.some((o) => nameKey(o.name) === nameKey(c.name));
                  return (
                    <div className="up-name" key={m.key}>
                      <span className="up-n"><b>{m.name}</b> <span className="muted small">· {plural(m.rows, "login")}</span></span>
                      <label className="sr-only" htmlFor={`pick-${m.key}`}>Where {m.name} goes</label>
                      {picker(m, `pick-${m.key}`)}
                      {asOther ? (
                        <span className="row" style={{ gap: 6 }}>
                          <label className="sr-only" htmlFor={`oname-${m.key}`}>Save {m.name} as</label>
                          <input type="text" id={`oname-${m.key}`} value={c.name} maxLength={160} onChange={(e) => choose(m, { to: "other", name: e.target.value })} style={{ maxWidth: 260 }} />
                          <span className={`pill ${known ? "muted" : "info"}`}>{known ? "Already in Other clients" : "New"}</span>
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {exact.length ? (
            <details className="card up-exact">
              <summary className="card-h"><h3>{plural(exact.length, "name")} matched a CRM client exactly</h3><span className="muted small">open to change one</span></summary>
              <div className="card-b stack" style={{ gap: 4 }}>
                {exact.map((m) => (
                  <div className="up-name" key={m.key}>
                    <span className="up-n"><b>{m.name}</b> <span className="muted small">· {plural(m.rows, "login")}</span></span>
                    <label className="sr-only" htmlFor={`pick-${m.key}`}>Client for {m.name}</label>
                    {picker({ ...m, suggestions: [{ id: m.accountId!, business: byId.get(m.accountId!) ?? "", why: "same name" }] }, `pick-${m.key}`)}
                  </div>
                ))}
              </div>
            </details>
          ) : null}

          {plan.clashes.length ? (
            <div className="card">
              <div className="card-h">
                <h3>{step()}. Same login, different password</h3>
                <span className="muted small">{plural(plan.clashes.length, "login")} · {t.toPick ? `${t.toPick} still to decide` : "all decided"}</span>
              </div>
              <div className="card-b stack" style={{ gap: 4 }}>
                <p className="muted small" style={{ margin: "0 0 6px" }}>These rows are the same login (same client, type, username and login page) with different passwords. Passwords stay hidden: open the sheet, see which row is right (row numbers are the sheet&apos;s own), then pick it here. Undecided rows are not saved.</p>
                {plan.clashes.map((c) => {
                  const where = c.target.to === "account" ? byId.get(c.target.id) : `${c.target.name} (Other client)`;
                  const v = picks[c.key];
                  return (
                    <div className={`up-name ${v === undefined ? "todo" : ""}`} key={c.key}>
                      <span className="up-n">
                        <b>{where}</b> <span className="muted small">· {c.type} · {c.username || "no username"}{c.url ? ` · ${c.url.replace(/^https?:\/\//, "")}` : ""} </span>
                        <span className="small up-clash-rows">{c.rows.map((x) => <span key={x.line}>Row {x.line}: {x.name}</span>)}</span>
                      </span>
                      <label className="sr-only" htmlFor={`clash-${c.lines[0]}`}>Which spreadsheet row to save for {where}, {c.type}, {c.username}: rows {c.lines.join(", ")}</label>
                      <select
                        id={`clash-${c.lines[0]}`}
                        value={v === undefined ? "" : String(v)}
                        onChange={(e) => {
                          const x = e.target.value;
                          setPicks((p) => {
                            const n = { ...p };
                            if (!x) delete n[c.key];
                            else n[c.key] = x === "all" || x === "none" ? x : Number(x);
                            return n;
                          });
                        }}
                        style={{ maxWidth: 300 }}
                      >
                        <option value="">Choose…</option>
                        {c.rows.map((x) => <option key={x.line} value={x.line}>Save row {x.line} only ({x.name})</option>)}
                        <option value="all">Save all of them</option>
                        <option value="none">Skip them</option>
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="card">
            <div className="card-h">
              <h3>{step()}. Check and save</h3>
              <span className="spacer" />
              {Object.keys(t.skippedWhy).some((k) => k === "Already saved" || k === "Repeats an earlier row") || keepDupes ? (
                <label className="row small" style={{ gap: 6 }}>
                  <input type="checkbox" checked={keepDupes} onChange={(e) => setKeepDupes(e.target.checked)} /> Save duplicates too
                </label>
              ) : null}
              <button type="button" className="btn primary" disabled={busy || !go.length || cols.client == null} onClick={save}>
                {busy ? "Saving…" : result ? `Save again (${go.length})` : `Save ${plural(go.length, "login")}`}
              </button>
            </div>
            <div className="card-b up-totals" role="status" aria-live="polite">
              <div><b className="num">{t.toClients}</b> {t.toClients === 1 ? "login" : "logins"} to CRM clients</div>
              <div><b className="num">{t.toOthers}</b> to Other clients <span className="muted">({plural(t.newOtherNames, "new name")})</span></div>
              <div><b className="num">{t.skipped}</b> skipped{t.skipped ? ":" : ""} {Object.entries(t.skippedWhy).map(([why, n]) => `${n} ${why.toLowerCase()}`).join(" · ")}</div>
              {t.movedToNote ? <div className="small muted" style={{ flexBasis: "100%" }}>{plural(t.movedToNote, "login page")} that {t.movedToNote === 1 ? "is" : "are"} not a web address will be saved at the start of the login&apos;s note instead.</div> : null}
            </div>
            {result ? (
              <div className={`banner ${result.failed.length ? "warn" : "ok"} vault-banner`} role="status" style={{ margin: "0 16px 12px" }}>
                <div className="small">
                  <b>{result.toClients + result.toOthers} saved</b> ({result.toClients} to CRM clients, {result.toOthers} to Other clients).{" "}
                  {result.failed.length ? <>{result.failed.length} could not be saved: {result.failed.slice(0, 8).map((f) => `row ${f.line} (${f.error})`).join("; ")}. Saving again is safe: rows already saved are not added twice.</> : <>Done. <Link prefetch={false} className="link" href="/logins">Open Logins</Link></>}
                </div>
              </div>
            ) : null}
            <div className="tablewrap">
              <table className="tbl compact vault-tbl up-tbl">
                <thead>
                  <tr>
                    <th scope="col">Row in the sheet</th>
                    <th scope="col">Client in the sheet</th>
                    <th scope="col">Goes to</th>
                    <th scope="col">Login</th>
                    <th scope="col">Login page</th>
                    <th scope="col">Type</th>
                    <th scope="col">Username</th>
                    <th scope="col">Password</th>
                    <th scope="col">Check</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.planned.map(({ row: r, target, skip, url, movedToNote }) => (
                    <tr key={r.line}>
                      <td data-label="Row in the sheet" className="mono">{r.line}</td>
                      <td data-label="Client in the sheet">{r.client || <span className="vault-sub">blank</span>}</td>
                      <td data-label="Goes to">
                        {!target ? <span className="vault-sub">—</span> : target.to === "account" ? byId.get(target.id) : <>{target.name} <span className="pill muted vault-other">Other client</span></>}
                      </td>
                      <td data-label="Login">{defaultLoginName(r)}</td>
                      <td data-label="Login page" className="up-page">{movedToNote ? <span className="pill warn">Login page moved to the note</span> : url ? <span className="mono small">{url}</span> : <span className="vault-sub">blank</span>}</td>
                      <td data-label="Type">
                        <label className="sr-only" htmlFor={`type-${r.line}`}>Type for spreadsheet row {r.line}</label>
                        <select id={`type-${r.line}`} value={r.type} onChange={(e) => setTypes({ ...types, [r.line]: e.target.value as LoginType })} style={{ padding: "3px 6px" }}>
                          {LOGIN_TYPES.map((x) => <option key={x}>{x}</option>)}
                        </select>
                      </td>
                      <td data-label="Username" className="mono">{r.username || <span className="vault-sub">blank</span>}</td>
                      <td data-label="Password" className="mono">{r.password ? "••••••••" : <span className="vault-sub">blank</span>}</td>
                      <td data-label="Check">{skip ? <span className={`pill ${SKIP_TONE[skip]}`}>{skip}</span> : <span className="pill ok">Ready</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

const SKIP_TONE: Record<SkipReason, string> = {
  "No client": "bad",
  "Name not checked yet": "warn",
  "Nothing to save": "bad",
  "Login name is too long": "bad",
  "Already saved": "muted",
  "Repeats an earlier row": "muted",
  "Same login, different password": "warn",
  "Another row was chosen": "muted",
  "Skipped by you": "muted",
};
