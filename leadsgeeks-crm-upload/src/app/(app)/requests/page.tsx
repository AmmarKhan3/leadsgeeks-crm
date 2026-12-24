import Link from "next/link";
import { getProfile } from "@/lib/supabase/server";
import { requestsForMe } from "@/lib/attention";
import { daysUntil, fmtDate } from "@/lib/format";
import { Empty, PageHead, Pill } from "@/components/ui";
import { PageTitle } from "@/components/page-title";

export const metadata = { title: "Requests for me" };

/** The open requests teammates assigned to the signed-in person (the dashboard's "Requests for me" row). */
export default async function RequestsPage() {
  const me = (await getProfile())!;
  const rows = await requestsForMe(me.id);
  return (
    <>
      <PageTitle title="Requests for me" />
      <div className="row small">
        <Link prefetch={false} className="link" href="/dashboard">Dashboard</Link>
        <span className="faint">/</span>
        <span className="muted">Requests for me</span>
      </div>
      <PageHead title="Requests for me" sub={`${rows.length} open request${rows.length === 1 ? "" : "s"} assigned to you. Open one to answer it or mark it done on the client's Notes tab.`} />
      <div className="card">
        {rows.length ? (
          <div className="tablewrap">
            <table className="tbl vault-tbl">
              <thead>
                <tr><th scope="col">Client</th><th scope="col">Request</th><th scope="col">From</th><th scope="col">Due</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const d = r.due_on ? daysUntil(r.due_on) : null;
                  return (
                    <tr key={r.id}>
                      <td data-label="Client"><Link prefetch={false} className="link" href={`/accounts/${r.account_id}?tab=notes`}>{r.account?.business ?? "Client"}</Link></td>
                      <td data-label="Request" style={{ maxWidth: "52ch", overflowWrap: "anywhere" }}>{r.body}</td>
                      <td data-label="From">{r.author?.name ?? "Someone"}</td>
                      <td data-label="Due" className="nowrap">
                        {d == null ? <span className="faint">No due date</span> : d < 0 ? <Pill tone="bad" plain>{-d} day{d === -1 ? "" : "s"} overdue</Pill> : d === 0 ? <Pill tone="warn" plain>Due today</Pill> : <span className="num">{fmtDate(r.due_on!)}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon="check" title="Nothing waiting on you" text="When a teammate assigns you a request on a client's Notes tab, it shows up here." />
        )}
      </div>
    </>
  );
}
