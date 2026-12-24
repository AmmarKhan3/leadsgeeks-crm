import Link from "next/link";
import { getProfile, createClient } from "@/lib/supabase/server";
import { Empty, PageHead } from "@/components/ui";
import { PageTitle } from "@/components/page-title";
import { vaultEnabled, VAULT_OFF_MESSAGE } from "@/lib/crypto";
import { vaultLogins } from "@/lib/vault";
import { UploadLogins } from "./upload-logins";

export const metadata = { title: "Upload logins" };

export default async function UploadLoginsPage() {
  const me = (await getProfile())!;
  if (me.role !== "admin")
    return (
      <div className="card">
        <Empty icon="lock" title="Admins only" text="Only admins can upload a spreadsheet of logins." />
      </div>
    );
  const supabase = await createClient();
  const [{ data: accounts }, saved] = await Promise.all([supabase.from("accounts").select("id, business").order("business"), vaultLogins()]);
  return (
    <>
      <PageTitle title="Upload logins" />
      <div className="row small">
        <Link prefetch={false} href="/logins" className="link">Logins</Link>
        <span className="faint">/</span>
        <span className="muted">Upload a spreadsheet</span>
      </div>
      <PageHead
        title="Upload logins from a spreadsheet"
        sub="An .xlsx or .csv file is read here in your browser; the file itself is never uploaded or kept. Passwords are encrypted on the server as they are saved, and nobody is notified per row."
      />
      {vaultEnabled() ? (
        <UploadLogins accounts={(accounts ?? []) as { id: string; business: string }[]} saved={saved.map((l) => ({ account_id: l.account_id, type: l.type, username: l.username }))} />
      ) : (
        <div className="banner info" role="status">
          <div className="small">{VAULT_OFF_MESSAGE} The encryption key has to be set first.</div>
        </div>
      )}
    </>
  );
}
