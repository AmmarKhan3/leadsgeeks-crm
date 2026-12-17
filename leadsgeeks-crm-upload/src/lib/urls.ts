// Links people type into the CRM (website, Google Business Profile, login pages, checklist links) are opened
// by other people with one click, so only plain web addresses are accepted: never javascript:, data: and the like.

const HTTP_RE = /^https?:\/\/[^\s]+$/i;

/** True for an http(s) address. Use before rendering or opening a stored link. */
export const isHttpUrl = (v: string | null | undefined) => !!v && HTTP_RE.test(v.trim());

/**
 * Cleans a link typed into a form: "" stays empty, "acme.com" becomes "https://acme.com",
 * http(s) links pass, anything else (another scheme, spaces) throws with a message for the person.
 */
export function cleanUrl(raw: string | null | undefined, label = "Link"): string {
  const v = String(raw ?? "").trim();
  if (!v) return "";
  if (HTTP_RE.test(v)) return v;
  // a bare domain like "acme.com/contact": no scheme, no spaces, starts with a letter or digit
  if (/^[a-z0-9][^\s:]*$/i.test(v) && v.includes(".")) return `https://${v}`;
  throw new Error(`${label} must be a web address starting with https://`);
}
