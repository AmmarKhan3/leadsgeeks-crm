// Which addresses the middleware (src/proxy.ts) lets through without the sign-in and two-step checks.
// An address counts only as itself or a folder under it: "/login" covers /login and /login/…, never /logins.

// the address itself, or anything under it
export function at(path: string, base: string): boolean {
  return path === base || path.startsWith(base + "/");
}

// scheduled jobs check their own secret (CRON_SECRET) and have no signed-in user
export function isCronPath(path: string): boolean {
  return path.startsWith("/api/cron/");
}

// sign-in, email links (confirm, recover, callback) and setting a new password
export function isPublicPath(path: string): boolean {
  return at(path, "/login") || at(path, "/auth") || at(path, "/reset-password");
}

// signed in, but allowed before two-step verification is passed (the two-step screens and the deactivated notice)
export function isBeforeTwoStep(path: string): boolean {
  return at(path, "/mfa") || path === "/deactivated";
}
