// Shared by editing notes (0024) and follow-ups (0025): how texts are compared and what a refused save says.

/** Two texts are the same when they differ only in line endings (a form sends CRLF, a script may store LF). */
export const sameText = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");

/** The database's refusal codes, in plain words. */
export const EDIT_ERRORS: [string, string][] = [
  ["note_changed", "This was changed somewhere else (another tab?) since you started editing. Your text is still in the box: copy it, then Cancel to see the latest version."],
  ["request_done", "This request is finished. Reopen it first, then you can edit it."],
  ["empty", "Write something first: the text can't be empty."],
  ["too_long", "That's too long for one note. Shorten it or split it into two."],
];

/** The plain words for a refusal, and whether the page should refresh so Cancel shows the newest text. */
export function editError(message: string): { code: string; text: string; refresh: boolean } | null {
  const known = EDIT_ERRORS.find(([k]) => message.includes(k));
  return known ? { code: known[0], text: known[1], refresh: known[0] === "note_changed" || known[0] === "request_done" } : null;
}
