"use client";
import { useState } from "react";
import { requestReset } from "./actions";

/** Username-or-email field, password and the reset option (only email logins can reset by email). */
export function LoginFields() {
  const [login, setLogin] = useState("");
  const isEmail = login.includes("@");
  return (
    <>
      <div className="field">
        <label htmlFor="login">Username or email</label>
        <input
          id="login" name="login" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          required placeholder="first.last" value={login} onChange={(e) => setLogin(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required placeholder="••••••••" />
      </div>
      <button className="btn primary block" type="submit">Sign in</button>
      {isEmail ? (
        <button className="link small" type="submit" formAction={requestReset} formNoValidate>Forgot password?</button>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>Forgot your password? Ask an admin for a new sign-in link.</p>
      )}
    </>
  );
}
