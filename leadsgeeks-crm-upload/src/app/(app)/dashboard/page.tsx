import Link from "next/link";
import { cache, Suspense } from "react";
import type { Profile } from "@/lib/supabase/server";
import { Sk, SkCard, SkStats, SkTable } from "@/components/skeleton";
import { SubmitButton } from "@/components/submit-button";
import { getProfile, createClient } from "@/lib/supabase/server";
import { perms } from "@/lib/perms";
import { listVisibleAccounts, loadExtras, computeExtras, listTeam } from "@/lib/data";
import { Tagged, asTagPeople } from "@/components/tagged";
import { businessToday, prevMonth } from "@/lib/schedule";
import { firstName, fmtDate, monthLabel, daysUntil } from "@/lib/format";
import { attentionRows } from "@/lib/attention-core";
import { attentionViewer, loginCounts, requestsForMe } from "@/lib/attention";
import { Stat, Person, Empty, Pill, Avatar, TeamStack, ApprovalChip, PageHead } from "@/components/ui";
import { Icon } from "@/components/icons";
import { Money } from "@/components/money";
import { PageTitle } from "@/components/page-title";
import { AccountsTable } from "@/components/accounts-table";
import { decideApproval } from "@/app/(app)/accounts/[id]/actions";
import { Confirm } from "@/app/(app)/accounts/[id]/widgets";
import { loginRequests } from "@/lib/vault";
import { fmtDateTime } from "@/lib/format";

export const metadata = { title: "Dashboard" };

type Named = { name: string; role?: string } | null;

const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// The top numbers need the account list and the requests for me; the rest of the page also needs the requested
// checklist items and the latest notes. Both loads start at once and are shared (cached per request), so the header
// shows straight away, the numbers right after, and the other cards stream in as soon as their data is there.
const loadCore = cache(async (me: Profile) => {
  const p = perms(me.role);
  const [accounts, extrasData, requests] = await Promise.all([listVisibleAccounts(), loadExtras(p.billing), requestsForMe(me.id)]);
  return { accounts, extrasData, requests };
});
const loadSide = cache(async () => {
  const supabase = await createClient();
  const [{ data: notes }, team] = await Promise.all([
    supabase.from("notes").select("id, account_id, body, kind, status, created_at, author:profiles!notes_author_fkey(name, role), account:accounts(business)").eq("is_private", false).order("created_at", { ascending: false }).limit(4),
    listTeam(),
  ]);
  return { notes, tagPeople: asTagPeople(team) };
});

const derive = cache(async (me: Profile) => {
  const p = perms(me.role);
  const tm = businessToday().slice(0, 7);
  const lm = prevMonth(tm);
  const [{ accounts, extrasData, requests }, viewer, logins] = await Promise.all([loadCore(me), attentionViewer(me), loginCounts(me)]);
  const live = accounts.filter((a) => a.approval === "approved");
  const extras = computeExtras(accounts, extrasData);
  const nm = (x: unknown) => (x as Named)?.name ?? "someone";

  const active = live.filter((a) => a.status === "Active").length;
  const onboarding = live.filter((a) => a.status === "Onboarding");
  const queue = p.approve ? accounts.filter((a) => a.approval === "pending").sort((x, y) => (x.approval_requested_at ?? "") < (y.approval_requested_at ?? "") ? -1 : 1) : [];
  // last month's reports: the ones expected (counted from the clean start), received, and late
  const expected = live.filter((a) => extras.get(a.id)?.report.state !== "none");
  const received = expected.filter((a) => extras.get(a.id)?.report.state === "uploaded").length;
  const missing = live.filter((a) => extras.get(a.id)?.missingReport);
  const gapsAll = live.filter((a) => (extras.get(a.id)?.access.requested ?? 0) > 0);
  const gapItems = gapsAll.reduce((s, a) => s + (extras.get(a.id)?.access.requested ?? 0), 0);
  const overdue = p.billing ? live.filter((a) => extras.get(a.id)?.pay.state === "overdue") : [];
  const dueSoon = p.billing ? live.filter((a) => { const s = extras.get(a.id)?.pay; return s?.state === "due" && (s.days ?? 99) <= 7; }) : [];
  const mrr = live.reduce((s, a) => s + (extras.get(a.id)?.mrr ?? 0), 0);
  const noBackend = p.reassign ? accounts.filter((a) => !a.backend.length && a.approval !== "rejected" && (p.manageUsers || a.lead_id === me.id)) : [];
  const forMe = requests ?? [];
  const forMeLate = forMe.filter((r) => r.due_on && daysUntil(r.due_on) < 0);
  const attention = attentionRows(accounts, extras, viewer, forMe.length, monthLabel(lm));

  return { p, lm, tm, accounts, extras, nm, live, active, onboarding, queue, expected, received, missing, gapsAll, gapItems, overdue, dueSoon, mrr, noBackend, forMe, forMeLate, logins, attention };
});

export default async function DashboardPage() {
  const me = (await getProfile())!;
  const p = perms(me.role);
  // start both loads now; the sections below wait only for what they show
  void loadCore(me);
  void loadSide();
  const today = businessToday(); // the working date, US Central
  return (
    <>
      <PageTitle title="Dashboard" />
      <PageHead eyebrow={`${MONTHS_LONG[Number(today.slice(5, 7)) - 1]} ${Number(today.slice(8, 10))}, ${today.slice(0, 4)}`} title={`Welcome back, ${firstName(me.name)}`}>
        {p.create ? (
          <Link className="btn primary" href="/accounts/new">
            <Icon n="plus" /> New account
          </Link>
        ) : null}
      </PageHead>
      {me.role === "admin" ? (
        <Suspense fallback={null}>
          <PasswordRequests />
        </Suspense>
      ) : null}
      <Suspense fallback={<SkStats n={5} />}>
        <Stats me={me} />
      </Suspense>
      <Suspense
        fallback={
          <>
            <div className="grid c21"><SkCard lines={6} h={300} /><SkCard lines={4} h={300} /></div>
            <div className="card"><div className="card-h"><Sk w={140} h={16} /></div><SkTable rows={8} cols={7} bare /></div>
          </>
        }
      >
        <Cards me={me} />
      </Suspense>
    </>
  );
}

/** Admins: password requests from Customer Success that are waiting for a decision (only shown when there are some). */
async function PasswordRequests() {
  const waiting = (await loginRequests({ limit: 50 })).filter((r) => r.status === "pending");
  if (!waiting.length) return null;
  return (
    <div className="card queue queue-hot">
      <div className="card-h">
        <h3>Password requests</h3>
        <Pill tone="warn" plain>{waiting.length} waiting</Pill>
        <div className="spacer" />
        <Link prefetch={false} href="/logins?tab=requests" className="btn primary sm"><Icon n="key" /> Review requests</Link>
      </div>
      <div className="tablewrap">
        <table className="tbl compact">
          <thead><tr><th>Who</th><th>Client</th><th>Reason</th><th>Asked at</th></tr></thead>
          <tbody>
            {waiting.slice(0, 5).map((r) => (
              <tr key={r.id}>
                <td><b>{r.requester?.name ?? "Someone"}</b></td>
                <td>{r.account?.business ?? "Client"}</td>
                <td style={{ maxWidth: "40ch", wordBreak: "break-word" }}>{r.reason}</td>
                <td className="nowrap mono">{fmtDateTime(r.requested_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

async function Stats({ me }: { me: Profile }) {
  const { p, lm, accounts, active, onboarding, expected, received, missing, gapsAll, gapItems, forMe, forMeLate, overdue, dueSoon, mrr, noBackend, logins } = await derive(me);
  return (
      <div className="grid c5">
        <Stat label={p.seesAll ? "All accounts" : "My accounts"} value={accounts.length} detail={`${active} active · ${onboarding.length} onboarding`} href="/accounts" />
        <Stat label={`${monthLabel(lm)} reports`} value={<>{received} <span className="of">of {expected.length}</span></>} detail={expected.length ? (missing.length ? <b style={{ color: "var(--bad)" }}>{missing.length} late</b> : "None late") : "None expected yet"} alert={!!missing.length} href={missing.length ? "/accounts?need=reports_late" : undefined} />
        <Stat label="Access gaps" value={gapsAll.length} detail={`${gapItems} item${gapItems === 1 ? "" : "s"} still requested`} alert={!!gapsAll.length} href={gapsAll.length ? "/accounts?need=access_requested" : undefined} />
        {logins ? (
          <Stat label="Logins saved" value={logins.saved} detail={logins.toAdd ? `${logins.toAdd} still to add` : "None still to add"} href={logins.toAdd ? "/logins?tab=missing" : "/logins"} />
        ) : (
          <Stat label="Requests for me" value={forMe.length} detail={forMe.length ? `${forMeLate.length} overdue · ${forMe.length - forMeLate.length} on time` : "Nothing waiting on you"} alert={!!forMeLate.length} href={forMe.length ? "/requests" : undefined} />
        )}
        {p.billing ? (
          <Stat label="Monthly recurring" value={<Money value={mrr} />} detail={<>{overdue.length ? <b style={{ color: "var(--bad)" }}>{overdue.length} overdue</b> : "0 overdue"} · {dueSoon.length} due this week</>} alert={!!overdue.length} href={overdue.length ? "/accounts?need=payments_overdue" : dueSoon.length ? "/accounts?need=payments_due_week" : undefined} />
        ) : p.reassign ? (
          <Stat label="Backend to assign" value={noBackend.length} detail={noBackend.length ? noBackend.map((a) => a.business).slice(0, 2).join(", ") : "All accounts have a backend team"} alert={!!noBackend.length} href={noBackend.length ? "/accounts?need=no_backend" : undefined} />
        ) : (
          <Stat label="Onboarding" value={onboarding.length} detail={onboarding.map((a) => a.business).slice(0, 2).join(", ") || "None in setup"} href={onboarding.length ? "/accounts?need=onboarding" : undefined} />
        )}
      </div>
  );
}

async function Cards({ me }: { me: Profile }) {
  const [{ p, accounts, extras, nm, queue, noBackend, attention }, { notes, tagPeople }] = await Promise.all([derive(me), loadSide()]);

  const tableRows = [...accounts].sort((x, y) => Number(!!extras.get(y.id)?.missingReport) - Number(!!extras.get(x.id)?.missingReport) || x.business.localeCompare(y.business)).slice(0, 8);

  return (
    <>
      {p.reassign && noBackend.length ? (
        <div className="card queue queue-hot">
          <div className="card-h">
            <h3>Assign backend team</h3>
            <Pill tone="warn" plain>{noBackend.length} account{noBackend.length === 1 ? "" : "s"}</Pill>
            <div className="spacer" />
            <span className="muted small">{p.manageUsers ? "Accounts waiting for a backend team." : "Accounts handed to you by Customer Success. Add the SEO, GBP and other backend people."}</span>
          </div>
          {(
            <div className="tablewrap">
              <table className="tbl compact">
                <thead>
                  <tr><th>Business</th><th>Created by</th><th>When</th><th>CS owner</th><th>Team lead</th><th></th></tr>
                </thead>
                <tbody>
                  {noBackend.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <Link prefetch={false} href={`/accounts/${a.id}`} className="link">{a.business}</Link>
                        <span className="sub">{a.industry} · {a.city}, {a.state} <ApprovalChip approval={a.approval} /></span>
                      </td>
                      <td><Person name={a.requester?.name ?? a.cs?.name} role="cs" size="sm" /></td>
                      <td className="nowrap">{fmtDate(a.approval_requested_at ?? a.created_at)}</td>
                      <td><Person name={a.cs?.name} role="cs" size="sm" /></td>
                      <td><Person name={a.lead?.name} role="lead" size="sm" /></td>
                      <td className="r nowrap">
                        <Link prefetch={false} href={`/accounts/${a.id}?tab=overview&edit=team`} className="btn primary sm"><Icon n="users" /> Assign backend team</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {p.manageUsers && queue.length ? (
        <div className="card queue">
          <div className="card-h">
            <h3>Pending approval</h3>
            <Pill tone="warn" plain>{queue.length} account{queue.length === 1 ? "" : "s"}</Pill>
            <div className="spacer" />
            <span className="muted small">New accounts from CS and team leads go live once you approve them.</span>
          </div>
          {(
            <div className="tablewrap">
              <table className="tbl compact">
                <thead>
                  <tr><th>Business</th><th>Created by</th><th>When</th><th>CS owner</th><th>Backend</th><th></th></tr>
                </thead>
                <tbody>
                  {queue.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <Link prefetch={false} href={`/accounts/${a.id}`} className="link">{a.business}</Link>
                        <span className="sub">{a.industry} · {a.city}, {a.state}</span>
                      </td>
                      <td><Person name={a.requester?.name} role="cs" size="sm" /></td>
                      <td className="nowrap">{fmtDate(a.approval_requested_at ?? a.created_at)}</td>
                      <td><Person name={a.cs?.name} role="cs" size="sm" /></td>
                      <td><TeamStack backend={a.backend} /></td>
                      <td className="r nowrap">
                        <span className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                          <form action={decideApproval.bind(null, a.id, true, "")}>
                            <SubmitButton className="btn primary sm"><Icon n="check" /> Approve</SubmitButton>
                          </form>
                          <Confirm label="Reject" prompt="Reason for rejecting (the creator sees this)" action={decideApproval.bind(null, a.id, false)} className="btn sm ghost danger" />
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      <div className="grid c21">
        <div className="card">
          <div className="card-h">
            <h3>Needs attention</h3>
          </div>
          {attention.length ? (
            <div className="alist">
              {attention.map((x) => (
                <Link prefetch={false} key={x.kind} href={x.href} className={`ai ${x.tone}`} style={{ textDecoration: "none" }}>
                  <span className="bar" />
                  <div>
                    <b><span className="num">{x.count}</span> {x.label}</b>
                    <span>{x.text}</span>
                  </div>
                  <Icon n="chevron" size={16} style={{ color: "var(--fg-3)" }} />
                </Link>
              ))}
            </div>
          ) : (
            <Empty icon="check" title="Nothing missing" text="Reports, access, logins, approvals and contact details are all up to date for your accounts." />
          )}
        </div>
        <div className="card">
          <div className="card-h">
            <h3>Recent notes</h3>
          </div>
          <div className="card-b" style={{ paddingTop: 4, paddingBottom: 4 }}>
            <div className="timeline">
              {notes?.length ? (
                notes.map((n) => (
                  <div key={n.id} className="tl-item">
                    <Avatar name={nm(n.author)} role={(n.author as unknown as Named)?.role} size="sm" />
                    <div>
                      <div className="head">
                        <b>{nm(n.author)}</b>
                        <span className="faint">on</span>
                        <Link prefetch={false} href={`/accounts/${n.account_id}?tab=notes`} className="link">{(n.account as unknown as { business: string } | null)?.business}</Link>
                        <time>{fmtDate(n.created_at)}</time>
                      </div>
                      <p className="small">
                        {n.kind === "request" ? <span className="spec" style={{ marginRight: 4 }}>{n.status === "open" ? "request" : "done"}</span> : null}
                        <Tagged text={n.body} people={tagPeople} />
                      </p>
                    </div>
                  </div>
                ))
              ) : (
                <p className="muted" style={{ padding: "12px 0" }}>No notes yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-h">
          <h3>{p.seesAll ? "All accounts" : "My accounts"}</h3>
          <span className="muted small">{accounts.length} total</span>
          <div className="spacer" />
          <Link className="btn sm" href="/accounts">Open full list</Link>
        </div>
        <AccountsTable rows={tableRows} extras={extras} compact emptyTitle="No accounts assigned yet" emptyText={p.create ? "Create the first one from New account, or import your spreadsheet." : "When an admin or team lead assigns you to an account it will show up here."} />
      </div>
    </>
  );
}
