import Link from "next/link";
import { getProfile, createClient } from "@/lib/supabase/server";
import { Empty, PageHead } from "@/components/ui";
import { PageTitle } from "@/components/page-title";
import { vaultEnabled, VAULT_OFF_MESSAGE } from "@/lib/crypto";
import { otherClients, otherLogins, vaultLogins } from "@/lib/vault";
import { nameKey } from "@/lib/vault-core";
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
  const [{ data: accounts }, saved, others, oSaved] = await Promise.all([supabase.from("accounts").select("id, business, website").order("business"), vaultLogins(), otherClients(), otherLogins()]);
  // what is already in the vault, by place (a CRM client, or an other client by name), type, username and login page
  const otherKey = new Map(others.map((o) => [o.id, `other:${nameKey(o.name)}`]));
  const already = [
    ...saved.flatMap((l) => (l.account_id ? [{ place: l.account_id, type: l.type, username: l.username, url: l.login_url }] : [])),
    ...oSaved.flatMap((l) => (l.other_client_id && otherKey.has(l.other_client_id) ? [{ place: otherKey.get(l.other_client_id)!, type: l.type, username: l.username, url: l.login_url }] : [])),
  ];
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
        sub="An .xlsx or .csv file is read here in your browser; the file itself is never uploaded or kept. Exact client names go to that client, close ones wait for you to check, and the rest go to Other clients. Passwords are encrypted on the server as they are saved, and nobody is notified."
      />
      {vaultEnabled() ? (
        <UploadLogins accounts={(accounts ?? []) as { id: string; business: string; website: string | null }[]} others={others.map((o) => ({ id: o.id, name: o.name }))} saved={already} />
      ) : (
        <div className="banner info" role="status">
          <div className="small">{VAULT_OFF_MESSAGE} The encryption key has to be set first.</div>
        </div>
      )}
    </>
  );
}
