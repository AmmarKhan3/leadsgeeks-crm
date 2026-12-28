// What an uploaded file really is, from its bytes (not its name). Server only (node:zlib reads the parts list inside
// Word, Excel and PowerPoint files); pure otherwise, so the tests run it directly. The server runs checkFileContent
// on every upload before it can be attached.
import "server-only";
import { inflateRawSync } from "node:zlib";
import { FILE_KINDS, MAX_FILE_BYTES } from "./file-check";

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, Math.min(to, b.length)));
const utf16 = (s: string) => Array.from(s).flatMap((c) => [c.charCodeAt(0), 0]);
function hasBytes(b: Uint8Array, needle: number[]) {
  outer: for (let i = 0; i + needle.length <= b.length; i++) {
    for (let j = 0; j < needle.length; j++) if (b[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** The parts inside a zip file (Word, Excel, PowerPoint): names from the central directory, and a reader. */
function zipParts(b: Uint8Array): { names: string[]; read: (name: string) => Uint8Array | null } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const entries = new Map<string, { method: number; size: number; local: number }>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || v.getUint32(p, true) !== 0x02014b50) return null;
    const method = v.getUint16(p + 10, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const extra = v.getUint16(p + 30, true);
    const comment = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { method, size, local });
    p += 46 + nameLen + extra + comment;
  }
  const read = (name: string) => {
    const e = entries.get(name);
    if (!e || e.local + 30 > b.length || v.getUint32(e.local, true) !== 0x04034b50) return null;
    const start = e.local + 30 + v.getUint16(e.local + 26, true) + v.getUint16(e.local + 28, true);
    const data = b.subarray(start, start + e.size);
    try {
      return e.method === 0 ? data : e.method === 8 ? new Uint8Array(inflateRawSync(data, { maxOutputLength: 4 * 1024 * 1024 })) : null;
    } catch {
      return null;
    }
  };
  return { names: [...entries.keys()], read };
}

/** Plain text: no NUL or other control bytes (tabs, line breaks and form feeds are fine). */
function looksLikeText(b: Uint8Array) {
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c < 0x20 && c !== 9 && c !== 10 && c !== 12 && c !== 13 && c !== 0x1a) return false;
    if (c === 0x7f) return false;
  }
  return true;
}

/**
 * What the bytes really are, checked against the kind the name claims. Returns null when they match, or a plain
 * sentence saying why the file is refused (never the file's content).
 */
export function checkFileContent(bytes: Uint8Array, ext: string): string | null {
  const want = FILE_KINDS[ext]?.kind;
  if (!want) return `.${ext} files can't be attached.`;
  if (!bytes.length) return "The file is empty.";
  if (bytes.length > MAX_FILE_BYTES) return "Files can be up to 10 MB.";
  const label = FILE_KINDS[ext].label;
  const not = `That file isn't really a ${label}, so it can't be attached.`;
  const b = bytes;
  switch (want) {
    case "png":
      return startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? null : not;
    case "jpg":
      return startsWith(b, [0xff, 0xd8, 0xff]) ? null : not;
    case "gif":
      return ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a" ? null : not;
    case "webp":
      return ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP" ? null : not;
    case "heic": {
      const brand = ascii(b, 8, 12);
      return ascii(b, 4, 8) === "ftyp" && ["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"].includes(brand) ? null : not;
    }
    case "pdf":
      return ascii(b, 0, 1024).includes("%PDF-") && ascii(b, 0, 5) === "%PDF-" ? null : not;
    case "doc":
    case "xls": {
      if (!startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return not;
      if (hasBytes(b, utf16("_VBA_PROJECT"))) return "Files with macros can't be attached.";
      const marker = want === "doc" ? hasBytes(b, utf16("WordDocument")) : hasBytes(b, utf16("Workbook")) || hasBytes(b, utf16("Book"));
      return marker ? null : not;
    }
    case "docx":
    case "xlsx":
    case "pptx": {
      if (!startsWith(b, [0x50, 0x4b, 0x03, 0x04])) return not;
      const z = zipParts(b);
      if (!z) return not;
      if (z.names.some((n) => /(^|\/)vba(Project|Data)\.(bin|xml)$/i.test(n))) return "Files with macros can't be attached.";
      const main = { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml" }[want];
      if (!z.names.includes("[Content_Types].xml") || !z.names.includes(main)) return not;
      const types = z.read("[Content_Types].xml");
      if (!types) return not;
      // the types of the parts the file really has (Override); a general list (Default) may mention macro types
      // even in a file without macros, so only the parts count
      const t = new TextDecoder().decode(types);
      const parts = new Map<string, string>();
      for (const m of t.matchAll(/<Override\b[^>]*>/gi)) {
        const part = /PartName\s*=\s*"([^"]*)"/i.exec(m[0])?.[1];
        const type = /ContentType\s*=\s*"([^"]*)"/i.exec(m[0])?.[1];
        if (part && type) parts.set(part.replace(/^\//, ""), type);
      }
      if ([...parts.values()].some((v) => /macroEnabled|vbaProject|vbaData/i.test(v))) return "Files with macros can't be attached.";
      const expected = {
        docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"],
        xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"],
        pptx: ["application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml", "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml"],
      }[want];
      return expected.includes(parts.get(main) ?? "") ? null : not;
    }
    case "csv":
    case "txt":
      return looksLikeText(b) ? null : not;
  }
}
