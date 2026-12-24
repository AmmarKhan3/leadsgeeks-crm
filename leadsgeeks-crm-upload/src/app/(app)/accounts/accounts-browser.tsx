"use client";
import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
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
export function AccountsBrowser({ rows, extras, defs, title, mine, showMoney, emptyText, children }: {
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
  const ex = useMemo(() => new Map(extras), [extras]);
  const f: AccountFilters = { q: sp.get("q") ?? "", status: sp.get("status") ?? "", service: sp.get("service") ?? "", industry: sp.get("industry") ?? "", state: sp.get("state") ?? "", owner: sp.get("owner") ?? "" };
  const key = JSON.stringify(f);
  const list = useMemo(() => {
    const { codes, countries } = regionMatch(searchText(f.q));
    return rows.filter((a) => matchAccount(a, f, codes, countries));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, key]);
  return (
    <>
      <PageHead title={title} sub={`${list.length} of ${rows.length} accounts${mine ? " assigned to you" : ""}`}>
        {children}
      </PageHead>
      <div className="card">
        <FilterBar defs={defs} placeholder="Search business, city, province or state, ZIP, phone…" />
        <AccountsTable rows={list} extras={ex} showMoney={showMoney} emptyTitle={rows.length ? "No matches" : "No accounts assigned yet"} emptyText={rows.length ? "Try clearing a filter." : emptyText} />
      </div>
    </>
  );
}
