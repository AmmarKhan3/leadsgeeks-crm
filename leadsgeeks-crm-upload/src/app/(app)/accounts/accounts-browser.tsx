"use client";
import { useMemo } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Icon } from "@/components/icons";
import { AccountsTable } from "@/components/accounts-table";
import { PageHead } from "@/components/ui";
import { matchAccount, searchText } from "@/lib/account-match";
import type { AccountExtras, AccountFilters, AccountRow } from "@/lib/data";
import { regionMatch } from "@/lib/address";
import { FilterBar, type FilterDef } from "./filter-bar";

/**
 * The accounts list, filtered and searched in the browser over the rows the server already sent (the rows the
 * person may see, as the database allows). Filters live in the URL, so a link or a reload keeps them.
 */
export function AccountsBrowser({ need, rows, extras, defs, title, mine, showMoney, emptyText, children }: {
  /** a dashboard "Needs attention" kind: the ids it counted (worked out on the server) */
  need: { key: string; label: string; ids: string[] } | null;
  rows: AccountRow[];
  extras: [string, AccountExtras][];
  defs: FilterDef[];
  title: string;
  mine: boolean;
  showMoney: boolean;
  emptyText: string;
  children?: React.ReactNode;
}) {
  const sp = useSearchParams();
  const path = usePathname();
  const needOn = need && sp.get("need") === need.key ? need : null;
  const needIds = useMemo(() => (needOn ? new Set(needOn.ids) : null), [needOn]);
  const ex = useMemo(() => new Map(extras), [extras]);
  const f: AccountFilters = { q: sp.get("q") ?? "", status: sp.get("status") ?? "", service: sp.get("service") ?? "", industry: sp.get("industry") ?? "", state: sp.get("state") ?? "", owner: sp.get("owner") ?? "" };
  const key = JSON.stringify(f);
  const list = useMemo(() => {
    const { codes, countries } = regionMatch(searchText(f.q));
    return rows.filter((a) => (!needIds || needIds.has(a.id)) && matchAccount(a, f, codes, countries));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, key, needIds]);
  const clearNeed = () => {
    const p = new URLSearchParams(sp.toString());
    p.delete("need");
    const qs = p.toString();
    window.history.replaceState(null, "", qs ? `${path}?${qs}` : path);
  };
  return (
    <>
      <PageHead title={title} sub={`${list.length} of ${rows.length} accounts${mine ? " assigned to you" : ""}`}>
        {children}
      </PageHead>
      <div className="card">
        <FilterBar defs={defs} placeholder="Search business, city, province or state, ZIP, phone…" />
        {needOn ? (
          <div className="chipsrow">
            <span className="fchip">
              Needs attention: <b>{needOn.label}</b>
              <button onClick={clearNeed} aria-label="Remove the needs attention filter" type="button">
                <Icon n="x" />
              </button>
            </span>
          </div>
        ) : null}
        <AccountsTable rows={list} extras={ex} showMoney={showMoney} emptyTitle={rows.length ? "No matches" : "No accounts assigned yet"} emptyText={rows.length ? "Try clearing a filter." : emptyText} />
      </div>
    </>
  );
}
