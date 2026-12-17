"use client";
import { useActionState, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/icons";
import { MfaWho } from "./shell";
import { confirmSetup, emailMeACode, verifySignIn, type MfaResult } from "./actions";

type Who = { name: string; email: string; role: string | null };

function CodeField({ label, hint, backup }: { label: string; hint?: string; backup?: boolean }) {
  return (
    <div className="field">
      <label htmlFor="mfa-code">{label}</label>
      {backup ? (
        <input type="text" id="mfa-code" name="code" className="mfa-code" placeholder="12345-67890" autoComplete="off" required autoFocus />
      ) : (
        <input type="text" id="mfa-code" name="code" className="mfa-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" placeholder="000000" required autoFocus />
      )}
      {hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

const Err = ({ text }: { text?: string }) => (text ? <div className="banner bad"><Icon n="alert" /><div className="small">{text}</div></div> : null);

export function SignInStep({
  view, next, name, email, role, masked, canEmail, backupLeft, notice,
}: Who & { view: "code" | "email" | "backup"; next: string; masked: string; canEmail: boolean; backupLeft: number; notice: { tone: string; text: string } | null }) {
  const [state, action, pending] = useActionState<MfaResult, FormData>(verifySignIn, null);
  const href = (v: string) => `/mfa?v=${v}&next=${encodeURIComponent(next)}`;
  const emailBtn = (label: string) => (
    <button className="link small" type="submit" formAction={emailMeACode} formNoValidate>{label}</button>
  );
  return (
    <form action={action} className="form">
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="method" value={view === "code" ? "totp" : view} />
      {view === "code" ? (
        <>
          <h2>Two-step verification</h2>
          <MfaWho name={name} email={email} role={role} />
          <Err text={state?.error ?? notice?.text} />
          <CodeField label="Code from your authenticator app" hint="Open Google Authenticator and enter the 6-digit code shown next to LeadsGeeks CRM." />
          <label className="switch"><input type="checkbox" name="trust" value="1" /><i /><span className="small">Trust this browser for 30 days</span></label>
          <button className="btn primary block" type="submit" disabled={pending}>{pending ? "Checking…" : "Verify and sign in"}</button>
          <div className="mfa-alt">
            {canEmail ? emailBtn("Email me a code instead") : <span />}
            <Link className="link small" href={href("backup")}>Use a backup code</Link>
          </div>
        </>
      ) : view === "email" ? (
        <>
          <h2>Check your email</h2>
          <MfaWho name={name} email={email} role={role} />
          <Err text={state?.error ?? notice?.text} />
          <div className="banner info"><Icon n="info" /><div className="small">We sent a 6-digit code to <b>{masked}</b>. It expires in 10 minutes and works once.</div></div>
          <CodeField label="Code from the email" />
          <label className="switch"><input type="checkbox" name="trust" value="1" /><i /><span className="small">Trust this browser for 30 days</span></label>
          <button className="btn primary block" type="submit" disabled={pending}>{pending ? "Checking…" : "Verify and sign in"}</button>
          <div className="mfa-alt">
            {emailBtn("Resend code")}
            <Link className="link small" href={href("code")}>Back to authenticator</Link>
          </div>
        </>
      ) : (
        <>
          <h2>Use a backup code</h2>
          <MfaWho name={name} email={email} role={role} />
          <Err text={state?.error ?? notice?.text} />
          <CodeField label="One of your saved backup codes" hint={`${backupLeft} of 8 codes left. Each works once.`} backup />
          <label className="switch"><input type="checkbox" name="trust" value="1" /><i /><span className="small">Trust this browser for 30 days</span></label>
          <button className="btn primary block" type="submit" disabled={pending}>{pending ? "Checking…" : "Verify and sign in"}</button>
          <div className="mfa-alt">
            <Link className="link small" href={href("code")}>Back to authenticator</Link>
            {canEmail ? emailBtn("Email me a code") : <span />}
          </div>
        </>
      )}
    </form>
  );
}

/** Shows backup codes once, with Copy and Download .txt. */
export function BackupCodes({ codes }: { codes: string[] }) {
  const [msg, setMsg] = useState("");
  const text = codes.join("\n");
  return (
    <>
      <div className="codes mono">{codes.map((c) => <span key={c}>{c}</span>)}</div>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn sm" type="button" onClick={() => navigator.clipboard?.writeText(text).then(() => setMsg("Backup codes copied"), () => setMsg("Copy failed, download them instead"))}>Copy</button>
        <button
          className="btn sm"
          type="button"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([`LeadsGeeks CRM backup codes\nEach code works once.\n\n${text}\n`], { type: "text/plain" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = "leadsgeeks-crm-backup-codes.txt";
            a.click();
            URL.revokeObjectURL(url);
            setMsg("backup-codes.txt downloaded");
          }}
        >
          Download .txt
        </button>
        {msg ? <span className="small muted">{msg}</span> : null}
      </div>
    </>
  );
}

export function SetupStep({
  name, email, role, next, enrollment, alreadyOn,
}: Who & { next: string; enrollment: { factorId: string; qr: string; secret: string } | null; alreadyOn: boolean }) {
  const [state, action, pending] = useActionState<MfaResult, FormData>(confirmSetup, null);
  if (state?.codes) {
    return (
      <form className="form" action={() => { window.location.assign(next); }}>
        <h2>Save your backup codes</h2>
        <MfaWho name={name} email={email} role={role} />
        <div className="banner info"><Icon n="info" /><div className="small">If you lose your phone, one of these codes gets you in. Each works once. Keep them in your password manager, not in email.</div></div>
        <BackupCodes codes={state.codes} />
        <button className="btn primary block" type="submit">I&apos;ve saved them, continue</button>
      </form>
    );
  }
  if (alreadyOn || !enrollment) {
    return (
      <form className="form" action={() => { window.location.assign(next); }}>
        <h2>Two-step verification is on</h2>
        <MfaWho name={name} email={email} role={role} />
        <p className="small muted" style={{ margin: 0 }}>Your authenticator app is set up. If you lost your backup codes, make new ones under Settings once you&apos;re in.</p>
        <button className="btn primary block" type="submit">Continue</button>
      </form>
    );
  }
  const key = enrollment.secret.replace(/(.{4})/g, "$1 ").trim();
  return (
    <form action={action} className="form">
      <input type="hidden" name="factorId" value={enrollment.factorId} />
      <h2>Set up two-step verification</h2>
      <MfaWho name={name} email={email} role={role} />
      <div className="banner warn"><Icon n="info" /><div className="small">Required for everyone at LeadsGeeks. It takes about a minute and you only do it once per phone.</div></div>
      <Err text={state?.error} />
      <ol className="mfa-steps">
        <li><b>Install Google Authenticator</b> on your phone (App Store or Google Play). Any authenticator app works.</li>
        <li>
          <b>Scan this code</b> in the app, or type the key by hand.
          <div className="qr-wrap">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="qr" src={enrollment.qr} alt="QR code for your authenticator app" />
            <div>
              <div className="eyebrow">Setup key</div>
              <div className="mono mfa-key">{key}</div>
              <div className="faint small">Account: LeadsGeeks CRM ({email})</div>
            </div>
          </div>
        </li>
        <li>
          <b>Enter the 6-digit code</b> the app shows, to confirm it works.
          <CodeField label="Code from the app" />
        </li>
      </ol>
      <button className="btn primary block" type="submit" disabled={pending}>{pending ? "Checking…" : "Turn on two-step verification"}</button>
    </form>
  );
}
