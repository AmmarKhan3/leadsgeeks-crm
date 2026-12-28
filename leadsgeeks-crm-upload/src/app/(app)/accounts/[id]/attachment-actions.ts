"use server";
// Files on notes and requests. The browser uploads each file straight to the private "note-files" bucket with a
// one-time ticket from startAttachment; checkAttachment then reads the stored bytes and refuses anything that is not
// really one of the allowed kinds. Files are attached to a note only when it is posted (note_post, in the same
// transaction). Reading a file needs the note's own read rule (the database checks it for every link).
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireMember } from "@/lib/session";
import { cleanFileName, extOf, isPreviewable, opensInTab, precheckFile } from "@/lib/file-check";
import { checkFileContent } from "@/lib/file-content";

const BUCKET = "note-files";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** uploads a person may have waiting at once (posted or not, a message takes 5 at most) */
const MAX_PENDING = 25;

type Fail = { ok: false; error: string };

async function member() {
  const me = await requireMember();
  if (me.role === "sales") throw new Error("Not allowed");
  return me;
}

/** Uploads never posted within an hour, and stored files no row points at: removed (never report files). */
async function tidyStale() {
  try {
    const admin = createAdminClient();
    const { data } = await admin.rpc("note_files_stale", { p_limit: 200 });
    const paths = ((data ?? []) as unknown[]).map((p) => (typeof p === "string" ? p : (p as { note_files_stale?: string })?.note_files_stale)).filter((p): p is string => !!p);
    if (paths.length) await admin.storage.from(BUCKET).remove(paths);
  } catch {
    // tidying never gets in the way
  }
}

export type StartedUpload = { ok: true; id: string; path: string; token: string; mime: string; name: string };

/** A ticket to upload one file for a note on this client (checked by name and size here, by content afterwards). */
export async function startAttachment(accountId: string, name: string, size: number): Promise<StartedUpload | Fail> {
  try {
    const me = await member();
    if (!UUID_RE.test(accountId)) return { ok: false, error: "Client not found." };
    const pre = precheckFile(name, Number(size) || 0);
    if (!pre.ok) return pre;
    // the person must be able to open the client (their own row-level security decides)
    const supabase = await createClient();
    const { data: acc } = await supabase.from("accounts").select("id").eq("id", accountId).maybeSingle();
    if (!acc) return { ok: false, error: "Client not found." };
    const admin = createAdminClient();
    const { count } = await admin.from("note_files").select("id", { count: "exact", head: true }).eq("uploaded_by", me.id).is("note_id", null);
    if ((count ?? 0) >= MAX_PENDING) return { ok: false, error: "Too many files are waiting to be posted. Post or remove some first." };
    const clean = cleanFileName(name);
    const path = `${accountId}/${crypto.randomUUID()}.${pre.ext}`;
    const { data: row, error } = await admin
      .from("note_files")
      .insert({ account_id: accountId, uploaded_by: me.id, path, name: clean, size: Number(size), mime: pre.mime, state: "pending" })
      .select("id")
      .single();
    if (error || !row) return { ok: false, error: "The upload couldn't start. Try again." };
    const { data: ticket, error: e2 } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
    if (e2 || !ticket) {
      await admin.from("note_files").delete().eq("id", row.id);
      return { ok: false, error: "The upload couldn't start. Try again." };
    }
    after(tidyStale);
    return { ok: true, id: row.id as string, path, token: ticket.token, mime: pre.mime, name: clean };
  } catch (e) {
    return { ok: false, error: (e as Error).message || "The upload couldn't start." };
  }
}

/** After the browser's upload: read what was stored and keep it only if it really is the kind its name says. */
export async function checkAttachment(accountId: string, id: string): Promise<{ ok: true; size: number } | Fail> {
  try {
    const me = await member();
    const admin = createAdminClient();
    const { data: f } = await admin.from("note_files").select("id, path, name, state").eq("id", id).eq("account_id", accountId).eq("uploaded_by", me.id).is("note_id", null).maybeSingle();
    if (!f) return { ok: false, error: "That upload couldn't be found. Add the file again." };
    const drop = async () => {
      await admin.from("note_files").delete().eq("id", f.id);
      await admin.storage.from(BUCKET).remove([f.path]);
    };
    const { data: blob, error } = await admin.storage.from(BUCKET).download(f.path);
    if (error || !blob) {
      await drop();
      return { ok: false, error: `“${f.name}” didn't upload completely. Add it again.` };
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const problem = checkFileContent(bytes, extOf(f.path));
    if (problem) {
      await drop();
      return { ok: false, error: `“${f.name}”: ${problem}` };
    }
    await admin.from("note_files").update({ state: "ready", size: bytes.length }).eq("id", f.id).is("note_id", null);
    return { ok: true, size: bytes.length };
  } catch {
    return { ok: false, error: "The file couldn't be checked. Try again." };
  }
}

/** Removes an upload from the box before posting (only your own, only if not posted). */
export async function discardAttachment(accountId: string, id: string): Promise<void> {
  try {
    const me = await member();
    const admin = createAdminClient();
    const { data: f } = await admin.from("note_files").select("id, path").eq("id", id).eq("account_id", accountId).eq("uploaded_by", me.id).is("note_id", null).maybeSingle();
    if (!f) return;
    await admin.from("note_files").delete().eq("id", f.id).is("note_id", null);
    await admin.storage.from(BUCKET).remove([f.path]);
  } catch {
    // left for the tidy-up
  }
}

/**
 * A short-lived link to one file, made with the person's own access: the database refuses it unless they can read
 * the note (a private note's file only for its author). PDFs open in the browser; other documents download.
 */
export async function attachmentLink(id: string): Promise<{ ok: true; url: string } | Fail> {
  try {
    await requireMember();
    const supabase = await createClient();
    const { data: f } = await supabase.from("note_files").select("path, name, mime").eq("id", id).maybeSingle();
    if (!f) return { ok: false, error: "That file isn't there any more." };
    const inline = isPreviewable(f.mime) || opensInTab(f.mime);
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(f.path, 60, inline ? undefined : { download: f.name });
    if (error || !data) return { ok: false, error: "The file couldn't be opened. Try again." };
    return { ok: true, url: data.signedUrl };
  } catch {
    return { ok: false, error: "The file couldn't be opened. Try again." };
  }
}

/** Removes a posted file: the note's author, or an admin on a team note (never a private note's file). */
export async function removeNoteFile(accountId: string, id: string): Promise<{ ok: true } | Fail> {
  try {
    await requireMember();
    const supabase = await createClient();
    const { data: path, error } = await supabase.rpc("note_file_remove", { p_file: id });
    if (error) return { ok: false, error: error.code === "42501" ? "Only the person who posted it or an admin can remove this file." : "The file wasn't removed. Reload and try again." };
    if (typeof path === "string" && path) await createAdminClient().storage.from(BUCKET).remove([path]).catch(() => undefined);
    revalidatePath(`/accounts/${accountId}`);
    return { ok: true };
  } catch {
    return { ok: false, error: "The file wasn't removed. Try again." };
  }
}
