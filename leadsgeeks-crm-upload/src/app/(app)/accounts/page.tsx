import Link from "next/link";
import { Suspense } from "react";
import { getProfile } from "@/lib/supabase/server";
import { perms } from "@/lib/perms";
import { listAccounts, loadExtras, computeExtras, listTeam } from "@/lib/data";
import { STATUSES, SERVICES, INDUSTRY_GROUPS, ROLES } from "@/lib/constants";
import { COUNTRIES, regionsOf } from "@/lib/address";
import { Icon } from "@/components/icons";
import { PageTitle } from "@/components/page-title";
import type { FilterDef } from "./filter-bar";
import { AccountsBrowser } from "./accounts-browser";

export const metadata = { title: "Accounts" };

export default async function AccountsPage() {
  const me = (await getProfile())!;
  const p = perms(me.role);
  // every account this person may see, once; the filters and search then run in the browser (accounts-browser.tsx)
  const [all, extrasData, team] = await Promise.all([listAccounts(), loadExtras(p.billing), p.seesAll ? listTeam() : Promise.resolve([])]);
  const extras = computeExtras(all, extrasData);

  const count = (f: (a: (typeof all)[number]) => boolean) => all.filter(f).length;
  const defs: FilterDef[] = [
    { key: "status", label: "Status", options: STATUSES.map((s) => [s, s, count((a) => a.status === s)]) },
    { key: "service", label: "Service", options: SERVICES.map((s) => [s, s, count((a) => a.services.includes(s))]) },
    { key: "industry", label: "Industry", searchable: true, groups: INDUSTRY_GROUPS.map((g) => ({ label: g.label, options: g.items.map((i) => [i, i, count((a) => a.industry === i)] as [string, string, number]) })) },
    {
      key: "state", label: "State / province", searchable: true,
      groups: COUNTRIES.map(([c, n]) => ({ label: n, options: regionsOf(c).filter(([k]) => all.some((a) => a.state === k)).map(([k, name]) => [k, `${name} (${k})`, count((a) => a.state === k)] as [string, string, number]) })).filter((g) => g.options.length),
    },
    ...(p.seesAll ? [{ key: "owner", label: "Owner", options: team.filter((u) => u.active && (u.role === "cs" || u.role === "backend")).map((u) => [u.id, `${u.name} (${ROLES[u.role].short})`, count((a) => a.cs_id === u.id || a.backend.some((b) => b.user_id === u.id))] as [string, string, number]) }] : []),
  ];
  const title = p.seesAll ? "All accounts" : me.role === "sales" ? "Closed accounts" : "My accounts";

  return (
    <>
      <PageTitle title="Accounts" />
      <Suspense>
        <AccountsBrowser rows={all} extras={[...extras]} defs={defs} title={title} mine={!p.seesAll} showMoney={p.billing} emptyText="When an admin or team lead assigns you to an account it will show up here.">
          {p.create ? (
            <Link href="/accounts/new" className="btn primary">
              <Icon n="plus" /> New account
            </Link>
          ) : null}
        </AccountsBrowser>
      </Suspense>
    </>
  );
}
