"use client";
import { useState } from "react";
import { requestReset } from "./actions";

/** Email-or-username field, password and "Forgot password?" (emails a link to choose a new password). */
export function LoginFields() {
  const [login, setLogin] = useState("");
  return (
    <>
      <div className="field">
        <label htmlFor="login">Email or username</label>
        <input
          id="login" name="login" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          required placeholder="you@leadsgeeks.ai" value={login} onChange={(e) => setLogin(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required placeholder="••••••••" />
      </div>
      <button className="btn primary block" type="submit">Sign in</button>
      <button className="link small" type="submit" formAction={requestReset} formNoValidate>Forgot password?</button>
    </>
  );
}
