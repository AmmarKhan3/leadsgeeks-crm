// Staff sign in with their work email; a username (first.last) is an optional alias the login form also accepts.
// Old username-only logins used <username>@users.leadsgeeks.internal, an address that never receives mail; new
// logins never do. Shared by browser and server code.

export const INTERNAL_DOMAIN = "users.leadsgeeks.internal";

export const DEPARTMENTS = ["Leadership", "Customer Success", "Sales", "Backend", "Development"] as const;
export type Department = (typeof DEPARTMENTS)[number];

/** lowercase letters and digits, groups joined by single dots: ammar.khan, sara.ali2 */
export const USERNAME_RE = /^[a-z0-9]+(\.[a-z0-9]+)*$/;
export const validUsername = (u: string) => USERNAME_RE.test(u) && u.length >= 2 && u.length <= 40;

export const internalEmail = (username: string) => `${username}@${INTERNAL_DOMAIN}`;
export const isInternalEmail = (email: string | null | undefined) => !!email && email.toLowerCase().endsWith(`@${INTERNAL_DOMAIN}`);

/** What a person signs in with: their username, or their email for email logins. */
export const loginName = (p: { username?: string | null; email?: string | null }) =>
  p.username || (isInternalEmail(p.email) ? p.email!.split("@")[0]! : p.email ?? "");
