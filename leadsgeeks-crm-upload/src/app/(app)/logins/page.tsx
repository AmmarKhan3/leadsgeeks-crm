import Link from "next/link";
import { Suspense } from "react";
import { getProfile } from "@/lib/supabase/server";
import { Empty, PageHead } from "@/components/ui";
import { PageTitle } from "@/components/page-title";
import { LinkPending } from "@/components/link-pending";
import { Icon } from "@/components/icons";
import { SkTable } from "@/components/skeleton";
import { vaultEnabled } from "@/lib/crypto";
import { hasLoginsPage, vaultAccess } from "@/lib/vault-core";
import { askStateFor, clockNow, loginRequests, missingLogins, otherAccess, otherClients, otherLogins, vaultClients, vaultLogins, type VaultLogin } from "@/lib/vault";
import { createClient } from "@/lib/supabase/server";
import { AddOtherClient } from "./add-other-client";
import { LoginsView, type ClientGroup, type MoveTargets } from "./logins-view";
import { RequestsList } from "./requests-list";

export const metadata = { title: "Logins" };

type Tab = "saved" | "missing" | "requests";

export default async function LoginsPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string }> }) {
  const me = (await getProfile())!;
  if (!hasLoginsPage(me.role))
    return (
      <div className="card">
        <Empty icon="lock" title="Logins are not part of the Sales role" text="Client logins are kept for the people who work on each client." />
      </div>
    );
  const sp = await searchParams;
  const hasRequests = me.role === "admin" || me.role === "cs";
  const tab: Tab = sp.tab === "missing" ? "missing" : sp.tab === "requests" && hasRequests ? "requests" : "saved";
  const tabs: [Tab, string][] = [
    ["saved", "Saved"],
    ["missing", "Missing"],
    ...(hasRequests ? ([["requests", me.role === "admin" ? "Password requests" : "My requests"]] as [Tab, string][]) : []),
  ];

  return (
    <>
      <PageTitle title="Logins" />
      <PageHead
        title="Logins"
        sub={
          me.role === "admin"
            ? "Every client's saved logins. Opening a password is recorded with your name and the time."
            : me.role === "cs"
              ? "Logins for the clients you own. To see a password or note, ask an admin; an approval lasts one hour."
              : "Logins for the clients you lead or work on. Opening a password is recorded with your name and the time."
        }
      >
        {me.role === "admin" ? (
          <>
            <AddOtherClient />
            <Link prefetch={false} className="btn" href="/logins/upload">
              <Icon n="upload" /> Upload a spreadsheet
            </Link>
          </>
        ) : null}
      </PageHead>
      <div className="tabs" style={{ marginBottom: 14 }}>
        {tabs.map(([k, label]) => (
          <Link prefetch={false} key={k} href={`/logins?tab=${k}`} className={tab === k ? "active" : ""} aria-current={tab === k ? "page" : undefined}>
            <LinkPending>{label}</LinkPending>
          </Link>
        ))}
      </div>
      <Suspense key={tab} fallback={<SkTable rows={6} cols={4} title />}>
        {tab === "saved" ? <Saved meId={me.id} role={me.role} q={typeof sp.q === "string" ? sp.q.slice(0, 120) : ""} /> : tab === "missing" ? <Missing canSave={vaultEnabled()} /> : <Requests meId={me.id} admin={me.role === "admin"} />}
      </Suspense>
    </>
  );
}

async function Saved({ meId, role, q }: { meId: string; role: string; q: string }) {
  const seesOther = await otherAccess(role);
  const [clients, logins, requests, others, oLogins, allAccounts] = await Promise.all([
    vaultClients(),
    vaultLogins(),
    role === "cs" ? loginRequests({ mineOnly: meId, limit: 100 }) : Promise.resolve([]),
    // other clients: only for admins and the people an admin added (the database returns nothing to anyone else)
    seesOther ? otherClients() : Promise.resolve([]),
    seesOther ? otherLogins() : Promise.resolve([]),
    role === "admin" ? createClient().then((s) => s.from("accounts").select("id, business").order("business")).then((r) => (r.data ?? []) as { id: string; business: string }[]) : Promise.resolve([]),
  ]);
  const byClient = new Map<string, VaultLogin[]>();
  for (const l of logins) if (l.account_id) byClient.set(l.account_id, [...(byClient.get(l.account_id) ?? []), l]);
  const byOther = new Map<string, VaultLogin[]>();
  for (const l of oLogins) if (l.other_client_id) byOther.set(l.other_client_id, [...(byOther.get(l.other_client_id) ?? []), l]);
  // admins see every client, so only the ones with logins are listed (add the first one from the client's page)
  const groups: ClientGroup[] = clients
    .filter((c) => role !== "admin" || byClient.has(c.id))
    .flatMap((c) => {
      const access = vaultAccess({ id: meId, role }, c);
      return access ? [{ kind: "account" as const, id: c.id, business: c.business, website: c.website, access, ask: askStateFor(requests, c.id, meId), logins: byClient.get(c.id) ?? [] }] : [];
    });
  const otherGroups: ClientGroup[] = others.map((o) => ({ kind: "other", id: o.id, business: o.name, website: o.website || null, access: "open", ask: { kind: "none" }, logins: byOther.get(o.id) ?? [] }));
  const moveTargets: MoveTargets | undefined = role === "admin" ? { accounts: allAccounts, others: others.map((o) => ({ id: o.id, name: o.name })) } : undefined;
  return (
    <>
      {role === "admin" ? <p className="muted small" style={{ margin: "0 0 10px" }}>To add a client&apos;s first login, open the client and use its Logins tab.</p> : null}
      <LoginsView groups={[...groups, ...otherGroups]} canSave={vaultEnabled()} layout="page" initialQ={q} moveTargets={moveTargets} />
    </>
  );
}

async function Missing({ canSave }: { canSave: boolean }) {
  const [clients, logins] = await Promise.all([vaultClients(), vaultLogins()]);
  const items = await missingLogins(clients, logins);
  if (!items.length)
    return (
      <div className="card">
        <Empty icon="check" title="Nothing missing" text="Every checklist item marked “Have it” on your clients has a saved login." />
      </div>
    );
  return (
    <div className="card">
      <div className="card-h">
        <h3>Marked “Have it” with no login saved</h3>
        <span className="muted small">{items.length} items</span>
      </div>
      <div className="tablewrap">
        <table className="tbl vault-tbl">
          <thead>
            <tr>
              <th scope="col">Client</th>
              <th scope="col">CS owner</th>
              <th scope="col">Checklist item</th>
              <th scope="col" className="r"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {items.map((m) => (
              <tr key={`${m.account_id}-${m.item_key}`}>
                <td><Link prefetch={false} className="link" href={`/accounts/${m.account_id}?tab=logins`}>{m.business}</Link></td>
                <td data-label="CS owner">{m.cs ?? <span className="vault-sub">No CS owner</span>}</td>
                <td data-label="Checklist item">{m.label}</td>
                <td className="r">
                  {canSave ? (
                    <Link prefetch={false} className="btn sm" href={`/accounts/${m.account_id}?tab=logins&add=${encodeURIComponent(m.item_key)}`}>Add login</Link>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

async function Requests({ meId, admin }: { meId: string; admin: boolean }) {
  const requests = await loginRequests(admin ? { limit: 200 } : { mineOnly: meId, limit: 200 });
  // waiting ones first, then newest
  const sorted = [...requests].sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending") || b.requested_at.localeCompare(a.requested_at));
  return <RequestsList requests={sorted} admin={admin} meId={meId} now={clockNow()} />;
}
