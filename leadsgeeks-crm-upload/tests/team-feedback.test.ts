// Team feedback 1: what files may be attached (by name, size and real content), who may upload reports, the team
// lead's notice for requests to backend people, the channel lines for replaced and deleted reports, and the
// Timeline's paperclip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { deflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";

// src/lib files import each other without ".ts" (as Next does), and file-content starts with `import "server-only"`
register("data:text/javascript,export async function resolve(s,c,n){if(s==='server-only')return{url:'data:text/javascript,',shortCircuit:true};if(s.startsWith('./')&&!/\\.[a-z]+$/.test(s)&&c.parentURL&&c.parentURL.includes('/src/lib/'))return n(s+'.ts',c);return n(s,c)}");

const { ACCEPT, MAX_FILE_BYTES, cleanFileName, precheckFile, sizeLabel, isPreviewable, opensInTab } = await import("../src/lib/file-check.ts");
const { checkFileContent } = await import("../src/lib/file-content.ts");
const { leadToTell, planNoteNotices, readTags, tagRecipients } = await import("../src/lib/mentions-core.ts");
const { channelLine, kindOf, channelHref } = await import("../src/lib/channel-core.ts");
const { buildTimeline } = await import("../src/lib/timeline-core.ts");
const { canUploadReport, perms } = await import("../src/lib/perms.ts");
const { groupOf, wantsSlack } = await import("../src/lib/notify-core.ts");

// ---------------------------------------------------------------- made-up files

const bytes = (...parts: (string | number[] | Uint8Array)[]) => {
  const out: number[] = [];
  for (const p of parts) {
    if (typeof p === "string") for (const c of p) out.push(c.charCodeAt(0) & 0xff);
    else out.push(...p);
  }
  return new Uint8Array(out);
};
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "\0\0\0\rIHDR", new Array(40).fill(1));
const JPG = bytes([0xff, 0xd8, 0xff, 0xe0], "JFIF", new Array(40).fill(2));
const GIF = bytes("GIF89a", new Array(30).fill(3));
const WEBP = bytes("RIFF", [40, 0, 0, 0], "WEBPVP8 ", new Array(30).fill(4));
const HEIC = bytes([0, 0, 0, 24], "ftypheic", [0, 0, 0, 0], "mif1heic", new Array(30).fill(5));
const PDF = bytes("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const EXE = bytes("MZ", [0x90, 0, 3, 0], new Array(60).fill(0), "This program cannot be run in DOS mode");
const utf16 = (s: string) => Array.from(s).flatMap((c) => [c.charCodeAt(0), 0]);
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const DOC = bytes(OLE, new Array(500).fill(0), utf16("WordDocument"), new Array(100).fill(0));
const DOC_VBA = bytes(OLE, new Array(500).fill(0), utf16("WordDocument"), utf16("_VBA_PROJECT"), new Array(100).fill(0));
const XLS = bytes(OLE, new Array(500).fill(0), utf16("Workbook"), new Array(100).fill(0));

/** A small zip (deflated parts), enough to look like an Office file. */
function zip(files: Record<string, string>): Uint8Array {
  const local: number[] = [];
  const central: number[] = [];
  const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
  const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
  let count = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = deflateRawSync(raw);
    const nm = [...Buffer.from(name)];
    const off = local.length;
    local.push(...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(8), ...u16(0), ...u16(0), ...u32(0), ...u32(data.length), ...u32(raw.length), ...u16(nm.length), ...u16(0), ...nm, ...data);
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(8), ...u16(0), ...u16(0), ...u32(0), ...u32(data.length), ...u32(raw.length), ...u16(nm.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off), ...nm);
    count++;
  }
  const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(count), ...u16(count), ...u32(central.length), ...u32(local.length), ...u16(0)];
  return new Uint8Array([...local, ...central, ...end]);
}
// the general list mentions a macro type, as real Office files often do; only the parts count
const ct = (part: string, main: string) => `<?xml version="1.0"?><Types><Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/><Override PartName="/${part}" ContentType="${main}"/></Types>`;
const DOCX = zip({ "[Content_Types].xml": ct("word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"), "word/document.xml": "<w:document/>" });
const PPTX = zip({ "[Content_Types].xml": ct("ppt/presentation.xml", "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"), "ppt/presentation.xml": "<p:presentation/>" });
const DOCM = zip({ "[Content_Types].xml": ct("word/document.xml", "application/vnd.ms-word.document.macroEnabled.main+xml"), "word/document.xml": "<w:document/>" });
const DOCX_VBA = zip({ "[Content_Types].xml": ct("word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"), "word/document.xml": "<w:document/>", "word/vbaProject.bin": "x" });
const PLAIN_ZIP = zip({ "notes.txt": "hello" });
const realXlsx = () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["a", "b"], [1, 2]]), "Sheet1");
  return new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
};
const CSV = bytes("client,website\nAcme,acme.example\n");
const TXT = bytes("Call notes\r\n\tSecond line\n");

// ---------------------------------------------------------------- names and sizes

test("files: every allowed type passes by name and by content", () => {
  const ok: [string, Uint8Array][] = [
    ["shot.png", PNG], ["photo.JPG", JPG], ["photo.jpeg", JPG], ["anim.gif", GIF], ["pic.webp", WEBP], ["iphone.heic", HEIC],
    ["report.pdf", PDF], ["old.doc", DOC], ["old.xls", XLS], ["new.docx", DOCX], ["sheet.xlsx", realXlsx()], ["deck.pptx", PPTX],
    ["list.csv", CSV], ["notes.txt", TXT],
  ];
  for (const [name, b] of ok) {
    const pre = precheckFile(name, b.length);
    assert.ok(pre.ok, name);
    assert.equal(checkFileContent(b, pre.ok ? pre.ext : ""), null, name);
  }
  for (const e of ["png", "jpg", "jpeg", "gif", "webp", "heic", "pdf", "doc", "docx", "xls", "xlsx", "pptx", "csv", "txt"]) assert.ok(ACCEPT.split(",").includes("." + e), e);
});

test("files: refused by name (SVG, HTML, zip, macro files, programs, no type)", () => {
  for (const n of ["logo.svg", "page.html", "page.htm", "files.zip", "virus.exe", "x.js", "x.ppt", "noextension"]) {
    const r = precheckFile(n, 100);
    assert.equal(r.ok, false, n);
  }
  for (const n of ["macro.docm", "macro.xlsm", "macro.pptm"]) {
    const r = precheckFile(n, 100);
    assert.ok(!r.ok && /macros/.test(r.error), n);
  }
  const r = precheckFile("page.html", 100);
  assert.ok(!r.ok && r.error.includes("Allowed:"));
});

test("files: over 10 MB and empty files are refused; exactly 10 MB is fine", () => {
  assert.ok(precheckFile("big.pdf", MAX_FILE_BYTES).ok);
  const big = precheckFile("big.pdf", MAX_FILE_BYTES + 1);
  assert.ok(!big.ok && /larger than 10 MB/.test(big.error));
  assert.equal(precheckFile("empty.png", 0).ok, false);
  assert.equal(checkFileContent(new Uint8Array(MAX_FILE_BYTES + 1), "pdf"), "Files can be up to 10 MB.");
});

test("files: the content must really be what the name says (a renamed program is refused)", () => {
  for (const ext of ["png", "jpg", "gif", "webp", "heic", "pdf", "doc", "xls", "docx", "xlsx", "pptx"]) assert.match(checkFileContent(EXE, ext) ?? "", /isn't really/, ext);
  assert.match(checkFileContent(EXE, "txt") ?? "", /isn't really/); // control bytes
  assert.match(checkFileContent(PDF, "png") ?? "", /isn't really a PNG image/);
  assert.match(checkFileContent(PNG, "pdf") ?? "", /isn't really a PDF/);
  assert.match(checkFileContent(PLAIN_ZIP, "docx") ?? "", /isn't really/); // a zip named .docx
  assert.match(checkFileContent(DOCX, "xlsx") ?? "", /isn't really/); // a Word file named .xlsx
  assert.match(checkFileContent(DOC, "xls") ?? "", /isn't really/);
  assert.match(checkFileContent(bytes("<svg xmlns='http://www.w3.org/2000/svg'/>"), "png") ?? "", /isn't really/);
  assert.equal(checkFileContent(new Uint8Array(0), "txt"), "The file is empty.");
});

test("files: macros are refused even when the name says .docx or .doc", () => {
  assert.match(checkFileContent(DOCM, "docx") ?? "", /macros/);
  assert.match(checkFileContent(DOCX_VBA, "docx") ?? "", /macros/);
  assert.match(checkFileContent(DOC_VBA, "doc") ?? "", /macros/);
});

test("files: names are cleaned (no folders, control or direction characters); sizes read well", () => {
  assert.equal(cleanFileName("C:\\Users\\x\\Desktop\\plan.pdf"), "plan.pdf");
  assert.equal(cleanFileName("../../etc/passwd.txt"), "passwd.txt");
  assert.equal(cleanFileName("in\u202evoice\u0000.pdf"), "invoice.pdf");
  assert.equal(cleanFileName('a<b>"c".png'), "abc.png");
  assert.equal(cleanFileName("   "), "file");
  assert.equal(cleanFileName("...hidden.txt"), "hidden.txt");
  const long = cleanFileName("x".repeat(300) + ".docx");
  assert.ok(long.length <= 120 && long.endsWith(".docx"));
  assert.equal(sizeLabel(512), "512 B");
  assert.equal(sizeLabel(2048), "2 KB");
  assert.equal(sizeLabel(2.5 * 1024 * 1024), "2.5 MB");
  assert.ok(isPreviewable("image/png") && !isPreviewable("image/heic") && !isPreviewable("image/svg+xml"));
  assert.ok(opensInTab("application/pdf") && !opensInTab("application/vnd.ms-excel"));
});

// ---------------------------------------------------------------- report uploads

test("reports: admins, every team lead and the client's backend people upload; CS, Sales and other backend don't", () => {
  const a = { lead_id: "lead1", backend: [{ user_id: "be1" }] };
  assert.equal(canUploadReport({ id: "adm", role: "admin" }, a), true);
  assert.equal(canUploadReport({ id: "lead1", role: "lead" }, a), true);
  // a lead who is not this client's lead (lead on no clients at all) may too
  assert.equal(canUploadReport({ id: "lead2", role: "lead" }, a), true);
  assert.equal(canUploadReport({ id: "lead2", role: "lead" }, { backend: [] }), true);
  assert.equal(canUploadReport({ id: "be1", role: "backend" }, a), true);
  assert.equal(canUploadReport({ id: "be2", role: "backend" }, a), false);
  assert.equal(canUploadReport({ id: "cs1", role: "cs" }, a), false);
  assert.equal(canUploadReport({ id: "s1", role: "sales" }, a), false);
  // being named as the client's lead doesn't count without the lead role
  assert.equal(canUploadReport({ id: "lead1", role: "cs" }, a), false);
  assert.equal(perms("lead").upload, true);
  assert.equal(perms("cs").upload, false);
  assert.equal(perms("sales").upload, false);
});

// ---------------------------------------------------------------- the team lead hears about requests to backend

const T = (id: string, name: string, role: string, o: Partial<{ active: boolean; canSee: boolean }> = {}) => ({ id, name, username: name.toLowerCase().replace(/ /g, "."), role, active: true, canSee: true, ...o });
const lead = T("lead", "Lena Lead", "lead");
const be = T("be", "Bo Backend", "backend");
const cs = T("cs", "Cy Support", "cs");
const adm = T("adm", "Ada Admin", "admin");
const team = [lead, be, cs, adm, T("be2", "Bea Second", "backend")];

const plan = (o: { by?: typeof lead; to?: typeof lead | null; body?: string; kind?: "note" | "request"; isPrivate?: boolean; leadP?: typeof lead | null; files?: number }) => {
  const me = o.by ?? cs;
  const tags = readTags(o.body ?? "please look", team, me.id);
  const id = leadToTell({ kind: o.kind ?? "request", isPrivate: !!o.isPrivate, meId: me.id, assignee: o.to ?? null, lead: o.leadP === undefined ? lead : o.leadP, tagged: tagRecipients(tags) });
  return planNoteNotices({ me, accountId: "acc", business: "Acme", kind: o.kind ?? "request", isPrivate: !!o.isPrivate, assignee: o.to?.id ?? null, due: "Jan 5, 2027", tags, lead: id && o.to ? { id, assigneeName: o.to.name } : null, files: o.files });
};

test("lead notice: a request to a backend person tells the client's team lead, with who, whom, client and due date (no text)", () => {
  const n = plan({ to: be, body: "secret wording here" });
  assert.deepEqual(n.map((x) => [x.user_id, x.type]), [["be", "request"], ["lead", "team_request"]]);
  const l = n.find((x) => x.user_id === "lead")!;
  assert.equal(l.text, "Cy Support sent Bo Backend a request on Acme (due Jan 5, 2027)");
  assert.ok(!l.text.includes("secret"));
  assert.equal(l.account_id, "acc");
});

test("lead notice: not for CS or admin assignees, notes, private notes, or a client without a lead", () => {
  assert.deepEqual(plan({ to: cs, by: adm }).map((x) => x.type), ["request"]);
  assert.deepEqual(plan({ to: adm }).map((x) => x.type), ["request"]);
  assert.deepEqual(plan({ kind: "note", to: be }).map((x) => x.type), []);
  assert.deepEqual(plan({ to: be, isPrivate: true }), []);
  assert.deepEqual(plan({ to: be, leadP: null }).map((x) => x.type), ["request"]);
});

test("lead notice: one message per person (lead is the author, the assignee or already tagged)", () => {
  // the lead asks a backend person: the backend person only
  assert.deepEqual(plan({ by: lead, to: be }).map((x) => x.user_id), ["be"]);
  // the lead tagged in the request: one mention, no second notice
  const tagged = plan({ to: be, body: "@lena.lead fyi" });
  assert.deepEqual(tagged.map((x) => [x.user_id, x.type]), [["be", "request"], ["lead", "mention"]]);
  // a lead who is (oddly) the assignee is never told twice: leadToTell needs a backend assignee anyway
  assert.equal(leadToTell({ kind: "request", isPrivate: false, meId: "cs", assignee: { ...be, id: "lead" }, lead, tagged: [] }), null);
});

test("lead notice: not to a deactivated lead or one who can't open the client; not for a deactivated assignee", () => {
  assert.deepEqual(plan({ to: be, leadP: { ...lead, active: false } }).map((x) => x.user_id), ["be"]);
  assert.deepEqual(plan({ to: be, leadP: { ...lead, canSee: false } }).map((x) => x.user_id), ["be"]);
  assert.equal(leadToTell({ kind: "request", isPrivate: false, meId: "cs", assignee: { ...be, active: false }, lead, tagged: [] }), null);
});

test("lead notice: the lead's own Slack settings apply (group Tags and requests); the bell is always written", () => {
  assert.equal(groupOf("team_request"), "tags");
  assert.equal(wantsSlack({ tags: false }, groupOf("team_request"), "team_request"), false);
  assert.equal(wantsSlack({ slack: false }, groupOf("team_request"), "team_request"), false);
  assert.equal(wantsSlack({}, groupOf("team_request"), "team_request"), true);
});

test("notices say how many files, never their names", () => {
  const n = plan({ to: be, files: 2 });
  for (const x of n) assert.match(x.text, /\(with 2 files\)$/);
  assert.match(plan({ to: cs, by: adm, files: 1 })[0].text, /\(with 1 file\)$/);
  assert.doesNotMatch(plan({ to: be, files: 0 })[0].text, /file/);
});

// ---------------------------------------------------------------- the shared channel

test("channel: report replaced and deleted are one line each, under the report switch, with no file names", () => {
  const r = channelLine({ kind: "report_replaced", who: "Lena Lead", business: "Acme <b>", month: "2026-11" }) ?? "";
  const d = channelLine({ kind: "report_deleted", who: "Lena Lead", business: "Acme", month: "2026-11" }) ?? "";
  assert.match(r, /Lena Lead replaced the November 2026 report for/);
  assert.match(d, /Lena Lead deleted the November 2026 report for/);
  assert.ok(!r.includes("<b>"));
  assert.equal(kindOf({ kind: "report_replaced", who: "x", business: "y", month: "2026-11" }), "report_uploaded");
  assert.equal(kindOf({ kind: "report_deleted", who: "x", business: "y", month: "2026-11" }), "report_uploaded");
  assert.equal(channelHref({ kind: "report_deleted", who: "x", business: "y", month: "2026-11" }, "acc"), "/accounts/acc?tab=reports");
});

// ---------------------------------------------------------------- the Timeline

test("timeline: a paperclip count on notes and requests with files; removals show without the file name", () => {
  const by = { name: "Cy Support", role: "cs" };
  const items = buildTimeline({
    changes: [{ id: 1, at: "2026-12-02T10:00:00Z", area: "Notes", text: "File removed from a request", from_value: null, to_value: null, by_p: by }],
    reports: [],
    notes: [
      { id: "n1", kind: "request", body: "Fix it", status: "open", is_private: false, created_at: "2026-12-01T10:00:00Z", done_at: null, author_p: by, assignee_p: by, files: [{ count: 2 }] },
      { id: "n2", kind: "note", body: "Plain", status: "open", is_private: false, created_at: "2026-12-01T09:00:00Z", done_at: null, author_p: by, assignee_p: null, files: [{ count: 0 }] },
      { id: "n3", kind: "note", body: "Mine", status: "open", is_private: true, created_at: "2026-12-01T08:00:00Z", done_at: null, author_p: by, assignee_p: null, files: [{ count: 3 }] },
    ],
  } as never);
  const req = items.find((i) => i.key === "nn1")!;
  assert.equal(req.files, 2);
  assert.equal(items.find((i) => i.key === "nn2")!.files, undefined);
  assert.ok(!items.some((i) => i.key === "nn3")); // private: never
  const removed = items.find((i) => i.text.includes("File removed"))!;
  assert.equal(removed.group, "notes");
  assert.equal(removed.text, "File removed from a request");
});
