import { getProfile, createClient } from "@/lib/supabase/server";
import { listAccounts } from "@/lib/data";
import { Empty, PageHead } from "@/components/ui";
import { PageTitle } from "@/components/page-title";
import { slackDmEnabled } from "@/lib/slack";
import { STATUS_LABEL, type RecipientStatus } from "@/lib/broadcast-core";
import { ROLES } from "@/lib/constants";
import { fmtDateTime } from "@/lib/format";
import { SendForm, RetryButton } from "./send-form";

export const metadata = { title: "Send notification" };

type Hist = {
  id: string; message: string; audience: string; created_at: string; account_id: string | null;
  by: { name: string } | null; acc: { business: string } | null;
  recipients: { status: RecipientStatus; person: { name: string } | null }[];
};

export default async function SendPage() {
  const me = (await getProfile())!;
  if (me.role !== "admin")
    return (
      <div className="card">
        <Empty icon="lock" title="Admins only" text="Only admins send notifications to the team." />
      </div>
    );
  const supabase = await createClient();
  const [{ data: people }, accounts, { data: hist }] = await Promise.all([
    supabase.from("profiles").select("id, name, role").eq("active", true).order("name"),
    listAccounts(),
    // admins only, in the database too (RLS on broadcasts and broadcast_recipients)
    supabase
      .from("broadcasts")
      .select("id, message, audience, created_at, account_id, by:profiles!broadcasts_created_by_fkey(name), acc:accounts(business), recipients:broadcast_recipients(status, person:profiles(name))")
      .order("created_at", { ascending: false })
      .limit(30),
  ]);
  const list = (hist ?? []) as unknown as Hist[];
  return (
    <>
      <PageTitle title="Send notification" />
      <PageHead title="Send notification" sub="A private Slack message and the bell for each person, whatever their own notification settings say. Never include passwords or amounts." />
      <div className="grid c2 bc-grid" style={{ alignItems: "start" }}>
        <SendForm
          people={(people ?? []).map((p) => ({ id: p.id, name: p.name, role: ROLES[p.role as keyof typeof ROLES]?.short ?? p.role }))}
          clients={accounts.map((a) => ({ id: a.id, business: a.business }))}
          bot={slackDmEnabled()}
        />
        <div className="card">
          <div className="card-h"><h3>Sent</h3><span className="muted small">Last 30</span></div>
          {list.length ? (
            <div className="card-b stack" style={{ gap: 16 }}>
              {list.map((b) => {
                const failed = b.recipients.filter((r) => r.status === "failed").length;
                const by = (s: RecipientStatus) => b.recipients.filter((r) => r.status === s);
                return (
                  <div key={b.id} className="bc-item">
                    <div className="small muted">{fmtDateTime(b.created_at)} · {b.by?.name ?? "An admin"} · {b.audience}{b.acc ? ` · ${b.acc.business}` : ""}</div>
                    <p className="bc-msg">{b.message}</p>
                    <details>
                      <summary className="small">
                        {(["sent", "not_on_slack", "failed", "sending"] as RecipientStatus[]).filter((s) => by(s).length).map((s) => `${by(s).length} ${STATUS_LABEL[s].toLowerCase()}`).join(" · ")}
                      </summary>
                      <ul className="bc-people">
                        {b.recipients
                          .slice()
                          .sort((x, y) => (x.person?.name ?? "").localeCompare(y.person?.name ?? ""))
                          .map((r, i) => (
                            <li key={i}><span>{r.person?.name ?? "Removed person"}</span><span className={`small ${r.status === "failed" ? "bc-bad" : "muted"}`}>{STATUS_LABEL[r.status]}</span></li>
                          ))}
                      </ul>
                    </details>
                    {failed ? <RetryButton id={b.id} count={failed} /> : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="card-b muted small">Nothing sent yet.</div>
          )}
        </div>
      </div>
    </>
  );
}
