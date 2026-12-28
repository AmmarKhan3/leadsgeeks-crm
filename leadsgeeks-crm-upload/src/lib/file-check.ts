// Files on notes and requests: which kinds are allowed, by name and size. Pure, used by the browser and the server.
// The check of what a file really is, from its bytes, is in file-content.ts (server only).

export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export type FileKind = "png" | "jpg" | "gif" | "webp" | "heic" | "pdf" | "doc" | "docx" | "xls" | "xlsx" | "pptx" | "csv" | "txt";

/** extension -> kind, MIME type stored with the file, and the plain name used in messages */
export const FILE_KINDS: Record<string, { kind: FileKind; mime: string; label: string }> = {
  png: { kind: "png", mime: "image/png", label: "PNG image" },
  jpg: { kind: "jpg", mime: "image/jpeg", label: "JPG image" },
  jpeg: { kind: "jpg", mime: "image/jpeg", label: "JPG image" },
  gif: { kind: "gif", mime: "image/gif", label: "GIF image" },
  webp: { kind: "webp", mime: "image/webp", label: "WebP image" },
  heic: { kind: "heic", mime: "image/heic", label: "HEIC photo" },
  pdf: { kind: "pdf", mime: "application/pdf", label: "PDF" },
  doc: { kind: "doc", mime: "application/msword", label: "Word document" },
  docx: { kind: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "Word document" },
  xls: { kind: "xls", mime: "application/vnd.ms-excel", label: "Excel file" },
  xlsx: { kind: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", label: "Excel file" },
  pptx: { kind: "pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", label: "PowerPoint file" },
  csv: { kind: "csv", mime: "text/csv", label: "CSV file" },
  txt: { kind: "txt", mime: "text/plain", label: "text file" },
};

/** For the file picker's accept attribute. */
export const ACCEPT = Object.keys(FILE_KINDS).map((e) => "." + e).join(",");
export const ALLOWED_TEXT = "images (PNG, JPG, GIF, WebP, HEIC), PDF, Word, Excel, PowerPoint (.pptx), CSV and TXT";

/** Images the browser can show as a preview (HEIC usually cannot). */
export const isPreviewable = (mime: string) => ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mime);
/** PDFs open in a new tab; everything else that is not a preview downloads. */
export const opensInTab = (mime: string) => mime === "application/pdf";

export const extOf = (name: string) => (/\.([A-Za-z0-9]{1,5})$/.exec(name.trim())?.[1] ?? "").toLowerCase();

/** A file name that is safe to show and to offer as a download name: no paths, control characters or odd spaces. */
export function cleanFileName(name: string): string {
  const base = String(name ?? "").split(/[\\/]/).pop() ?? "";
  const clean = base
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069"<>:|?*]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  if (!clean) return "file";
  if (clean.length <= 120) return clean;
  const ext = extOf(clean);
  return ext ? clean.slice(0, 115 - ext.length) + "…." + ext : clean.slice(0, 120);
}

export const sizeLabel = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`);

/** First look, before uploading (browser and server): kind allowed by name, and the size. */
export function precheckFile(name: string, size: number): { ok: true; ext: string; mime: string } | { ok: false; error: string } {
  const ext = extOf(name);
  const k = FILE_KINDS[ext];
  if (!k) {
    const what = ext === "docm" || ext === "xlsm" || ext === "pptm" || ext === "dotm" || ext === "xltm" ? "Files with macros" : ext ? `.${ext} files` : "Files without a type";
    return { ok: false, error: `${what} can't be attached. Allowed: ${ALLOWED_TEXT}.` };
  }
  if (!size) return { ok: false, error: `“${cleanFileName(name)}” is empty.` };
  if (size > MAX_FILE_BYTES) return { ok: false, error: `“${cleanFileName(name)}” is larger than 10 MB. Files can be up to 10 MB each.` };
  return { ok: true, ext, mime: k.mime };
}
