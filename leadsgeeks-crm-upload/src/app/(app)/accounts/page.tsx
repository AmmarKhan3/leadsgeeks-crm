import Link from "next/link";
import { Suspense } from "react";
import { getProfile } from "@/lib/supabase/server";
import { perms } from "@/lib/perms";
import { listVisibleAccounts, loadExtras, computeExtras, listTeam } from "@/lib/data";
import { STATUSES, SERVICES, INDUSTRY_GROUPS, ROLES, serviceLabel } from "@/lib/constants";
import { COUNTRIES, regionsOf } from "@/lib/address";
import { Icon } from "@/components/icons";
import { PageTitle } from "@/components/page-title";
import type { FilterDef } from "./filter-bar";
import { AccountsBrowser } from "./accounts-browser";
import { describe, filterKind, isAttentionKind, kindAllowed, LIST_KINDS } from "@/lib/attention-core";
import { attentionViewer } from "@/lib/attention";
import { monthLabel } from "@/lib/format";
import { businessToday, prevMonth } from "@/lib/schedule";
import { countText, followUpState, lastText, type FuStats } from "@/lib/followups-core";
import { createClient } from "@/lib/supabase/server";
import type { ExtraCell } from "@/components/accounts-table";

export const metadata = { title: "Accounts" };

export default async function AccountsPage({ searchParams }: { searchParams: Promise<{ need?: string }> }) {
  const me = (await getProfile())!;
  const p = perms(me.role);
  const { need: needKey } = await searchParams;
  // every account this person may see, once; the filters and search then run in the browser (accounts-browser.tsx)
  // follow-ups: only admins and the roles that can be a CS owner ask; the database answers for the clients they may
  // see follow-ups for (all for admins, the ones they are CS owner of otherwise), and nothing for anyone else
  const askFu = me.role === "admin" || me.role === "cs" || me.role === "lead";
  const [all, extrasData, team, fuRes] = await Promise.all([
    listVisibleAccounts(),
    loadExtras(p.billing),
    p.seesAll ? listTeam() : Promise.resolve([]),
    askFu ? (await createClient()).rpc("follow_up_stats") : Promise.resolve({ data: null }),
  ]);
  const fuRows = ((fuRes.data as (FuStats & { account_id: string; today: string })[] | null) ?? []);
  const byId = new Map(all.map((a) => [a.id, a]));
  const fu = fuRows.flatMap((r) => {
    const a = byId.get(r.account_id);
    return a ? [{ id: r.account_id, st: followUpState(a, r, r.today) }] : [];
  });
  const quietIds = fu.filter((x) => x.st.reminderOn).map((x) => x.id);
  const extra = fu.length
    ? {
        title: "Follow-ups",
        cells: fu.map(({ id, st }): [string, ExtraCell] => [id, { main: st.applies ? lastText(st) : st.off ?? "", sub: st.applies ? countText(st) : "", tone: st.tone === "red" ? "bad" : st.tone === "amber" ? "warn" : null, strong: st.reminderOn }]),
        filter: { key: "fu", value: "quiet", ids: quietIds },
      }
    : null;
  const extras = computeExtras(all, extrasData);
  // a "Needs attention" row from the dashboard: exactly the clients it counted (same rule, same person). A kind
  // this person may not use (billing, for people without billing) is ignored, even when typed into the address.
  let need: { key: string; label: string; ids: string[] } | null = null;
  if (isAttentionKind(needKey) && !LIST_KINDS.includes(needKey)) {
    const viewer = await attentionViewer(me);
    if (kindAllowed(needKey, viewer))
      need = { key: needKey, label: describe(needKey, viewer, monthLabel(prevMonth(businessToday().slice(0, 7)))).label, ids: filterKind(needKey, all, extras, viewer).map((a) => a.id) };
  }

  const count = (f: (a: (typeof all)[number]) => boolean) => all.filter(f).length;
  const defs: FilterDef[] = [
    { key: "status", label: "Status", options: STATUSES.map((s) => [s, s, count((a) => a.status === s)]) },
    { key: "service", label: "Service", options: SERVICES.map((s) => [s, serviceLabel(s), count((a) => a.services.includes(s))]) },
    { key: "industry", label: "Industry", searchable: true, groups: INDUSTRY_GROUPS.map((g) => ({ label: g.label, options: g.items.map((i) => [i, i, count((a) => a.industry === i)] as [string, string, number]) })) },
    {
      key: "state", label: "State / province", searchable: true,
      groups: COUNTRIES.map(([c, n]) => ({ label: n, options: regionsOf(c).filter(([k]) => all.some((a) => a.state === k)).map(([k, name]) => [k, `${name} (${k})`, count((a) => a.state === k)] as [string, string, number]) })).filter((g) => g.options.length),
    },
    ...(extra ? [{ key: "fu", label: "Follow-ups", options: [["quiet", "No contact in 10 days", quietIds.length]] as [string, string, number][] }] : []),
    ...(p.seesAll ? [{ key: "owner", label: "Owner", options: team.filter((u) => u.active && (u.role === "cs" || u.role === "backend" || all.some((a) => a.cs_id === u.id))).map((u) => [u.id, `${u.name} (${ROLES[u.role].short})`, count((a) => a.cs_id === u.id || a.backend.some((b) => b.user_id === u.id))] as [string, string, number]) }] : []),
  ];
  const title = p.seesAll ? "All accounts" : me.role === "sales" ? "Closed accounts" : "My accounts";

  return (
    <>
      <PageTitle title="Accounts" />
      <Suspense>
        <AccountsBrowser need={need} extra={extra} rows={all} extras={[...extras]} defs={defs} title={title} mine={!p.seesAll} showMoney={p.billing} emptyText="When an admin or team lead assigns you to an account it will show up here.">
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
