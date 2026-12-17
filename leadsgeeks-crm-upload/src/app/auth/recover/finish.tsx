"use client";
import { useEffect, useRef, useState } from "react";
import { finishRecovery } from "./actions";

/** Reads the tokens from the #fragment (browsers never send it to the server), wipes it, and signs in. */
export function FinishRecovery() {
  const [failed, setFailed] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // run once, even when React runs effects twice in development
    started.current = true;
    const h = new URLSearchParams(window.location.hash.slice(1));
    window.history.replaceState(null, "", window.location.pathname);
    const access = h.get("access_token");
    const refresh = h.get("refresh_token");
    if (!access || !refresh) {
      window.location.replace("/login?error=link_invalid");
      return;
    }
    finishRecovery(access, refresh).catch(() => setFailed(true));
  }, []);
  return failed ? (
    <p className="small muted" style={{ margin: 0 }}>Something went wrong. <a href="/login">Back to sign in</a></p>
  ) : (
    <p className="small muted" style={{ margin: 0 }}>Opening your password reset…</p>
  );
}
