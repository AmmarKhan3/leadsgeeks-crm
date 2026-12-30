import Link from "next/link";
import { Suspense } from "react";
import { LinkPending } from "@/components/link-pending";
import { TabSkeleton } from "./skeletons";
import { SubmitButton } from "@/components/submit-button";
import { isHttpUrl } from "@/lib/urls";
import { countryName, regionName } from "@/lib/address";
import { notFound } from "next/navigation";
import { getProfile, createClient } from "@/lib/supabase/server";
import { canUploadReport, perms } from "@/lib/perms";
import { timelinePage } from "@/lib/timeline";
import { TIMELINE_FILTERS, isTimelineFilter, type TimelineFilter } from "@/lib/timeline-core";
import { Timeline } from "./timeline";
import { vaultAccess } from "@/lib/vault-core";
import { vaultEnabled } from "@/lib/crypto";
import { askStateFor, loginRequests, vaultLogins } from "@/lib/vault";
import { LoginsView } from "../../logins/logins-view";
import { getAccount, getChecklist, getCountingFrom, listTeam, ownerLabel, ord, type Account } from "@/lib/data";
import { billingDue, businessToday, daysBetween, ordinal, paymentsCount, prevMonth, reportState } from "@/lib/schedule";
import { ROLES, CHECKLIST_ITEMS, neededItems, accessRollup, serviceLabel, type Role, type CheckStatus } from "@/lib/constants";
import { fmtDate, monthLabel, daysUntil } from "@/lib/format";
import { dayLabel, dueOfSlot, reportName } from "@/lib/report-range";
import { Person, StatusPill, ApprovalChip, Pill, Empty, Avatar, TeamList, Tags, Stat, Banner } from "@/components/ui";
import { Icon } from "@/components/icons";
import { Money } from "@/components/money";
import { PageTitle } from "@/components/page-title";
import { Checklist } from "./checklist";
import { ReassignButton, ReportLink, ReportRowActions, UploadReportButton, EditBillingButton, LogPaymentButton, AddUpsellButton, Confirm } from "./widgets";
import { decideApproval, resubmit, setRequestDone, setStatus, togglePin } from "./actions";
import { STATUSES } from "@/lib/constants";
import { canSeeAccount, type TagPerson } from "@/lib/mentions-core";
import { EditLink, EditableText, EditedMark } from "./note-edit";
import { Tagged, asTagPeople } from "@/components/tagged";
import { NoteComposer, PrivateComposer } from "./note-composer";
import { NoteFiles } from "./attachments";
import { isPreviewable } from "@/lib/file-check";
import { MINIMUM, byMonth, canFollowUp, channelLabel, dateRange, followUpState, type Channel, type FuStats } from "@/lib/followups-core";
import { dayName, monthName, remindAtOf } from "@/lib/reminders-core";
import { dateIn } from "@/lib/schedule";
import { FollowUpEditLink, FollowUpForm, FollowUpText, RemoveFollowUp } from "./followups-lazy";

type Tab = "overview" | "checklist" | "logins" | "reports" | "followups" | "billing" | "notes" | "timeline";
const TABS: Tab[] = ["overview", "checklist", "logins", "reports", "followups", "billing", "notes", "timeline"];
type SP = { tab?: Tab | "changes"; edit?: string; f?: string; view?: string; area?: string; add?: string; tl?: string };

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  // runs alongside the layout's sign-in check, so it checks for itself: no name for a closed or inactive session
  const [me, a] = await Promise.all([getProfile(), getAccount((await params).id)]);
  return { title: (me && a?.business) || "Account" };
}

export default async function AccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params;
  const sp = await searchParams;
  const me = (await getProfile())!;
  const p = perms(me.role);
  // the old "Change log" tab is now the Timeline; old links keep working
  const asked = sp.tab === "changes" ? "timeline" : sp.tab;
  let tab: Tab = asked && TABS.includes(asked) ? asked : "overview";
  const supabase = await createClient();
  const today = businessToday();
  const lm = prevMonth(today.slice(0, 7)); // the month this month's report covers
  // The header and the tab badges load first (the badges in one database call, under the person's own row-level
  // security); each tab then loads only its own data, inside a Suspense boundary so the page shows at once.
  const [a, counts, team, loginCount, countingFrom, fuRow] = await Promise.all([
    getAccount(id),
    supabase.rpc("account_tab_counts", { p_account: id, p_last_month: `${lm}-01` }).single(),
    p.reassign ? listTeam() : Promise.resolve([]),
    supabase.from("vault_logins").select("id", { count: "exact", head: true }).eq("account_id", id),
    getCountingFrom(),
    // follow-ups: only admins and roles that can be a CS owner ask; the database answers only for those who may
    me.role === "admin" || me.role === "cs" || me.role === "lead" ? supabase.rpc("follow_up_stats", { p_account: id }).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  if (!a) notFound();
  // Follow-ups: admins and this client's CS owner (customer success or team lead). For everyone else the tab does
  // not exist: no tab, no badge, and ?tab=followups shows the Overview, as any unknown tab does.
  type FuRow = FuStats & { today: string };
  const fu = canFollowUp(me, a) && fuRow.data ? (fuRow.data as FuRow) : null;
  const fuState = fu ? followUpState(a, fu, fu.today) : null;
  if (tab === "followups" && !fu) tab = "overview";
  // who may see this client's logins (the database checks the same rule again on every call)
  const access = vaultAccess(me, a);
  const canLogins = access !== null;
  const live = a.approval === "approved";
  type Counts = { statuses: Record<string, CheckStatus>; reports: number; has_last_month_report: boolean; open_requests: number; notes: number; changes: number };
  const c = (counts.data as Counts | null) ?? { statuses: {}, reports: 0, has_last_month_report: false, open_requests: 0, notes: 0, changes: 0 };
  // items added to the app after this account was created have no row yet: needed -> pending, otherwise not needed
  const neededKeys = new Set(neededItems(a.services, a.platform).map((i) => i.key));
  const statusOf = (key: string): CheckStatus => c.statuses[key] ?? (neededKeys.has(key) ? "pending" : "none");
  const { have, total: accessTotal, requested } = accessRollup(CHECKLIST_ITEMS.map((it) => ({ item_key: it.key, status: statusOf(it.key) })));
  // this month's report (covers last month), judged against the client's report day and the clean start
  const report = reportState({ today, dueDay: a.report_due_day, clientSince: a.client_since, status: a.status, approval: a.approval, uploaded: c.has_last_month_report, countingFrom });
  const missingReport = report.state === "late";

  const tabs: [Tab, string, React.ReactNode][] = [
    ["overview", "Overview", null],
    ["checklist", "Access checklist", <span key="c" className={`badge ${requested ? "warn" : ""}`}>{have}/{accessTotal}</span>],
    ...(canLogins ? ([["logins", "Logins", access === "ask" ? <Icon key="l" n="lock" /> : <span key="l" className="badge">{loginCount.count ?? 0}</span>]] as [Tab, string, React.ReactNode][]) : []),
    ["reports", "Reports", missingReport ? <span key="r" className="badge warn">overdue</span> : <span key="r" className="badge">{c.reports}</span>],
    ...(fuState ? ([["followups", "Follow-ups", <span key="f" className={`badge ${fuState.reminderOn ? "warn" : ""}`} title={fuState.reminderOn ? "No contact in the last 10 days" : undefined}>{fuState.count}</span>]] as [Tab, string, React.ReactNode][]) : []),
    ["billing", "Billing", p.billing ? null : <Icon key="b" n="lock" />],
    ["notes", "Notes & requests", c.open_requests ? <span key="n" className="badge warn">{c.open_requests} open</span> : <span key="n" className="badge">{c.notes}</span>],
    ["timeline", "Timeline", null],
  ];

  return (
    <>
      <PageTitle title={a.business} />
      <div className="row small">
        <Link prefetch={false} href="/accounts" className="link">{p.seesAll ? "All accounts" : "My accounts"}</Link>
        <span className="faint">/</span>
        <span className="muted">{a.business}</span>
      </div>

      {a.approval === "pending" ? (
        <Banner tone="warn" icon="shield" actions={p.approve ? (
          <>
            <form action={decideApproval.bind(null, a.id, true, "")}><SubmitButton className="btn primary sm"><Icon n="check" /> Approve</SubmitButton></form>
            <Confirm label="Reject" prompt="Reason for rejecting (the creator sees this)" action={decideApproval.bind(null, a.id, false)} className="btn sm ghost danger" />
          </>
        ) : undefined}>
          <b>Pending admin approval.</b> Created by {a.requester?.name ?? "someone"} on {fmtDate(a.approval_requested_at ?? a.created_at)}. {p.approve ? "Approve it to make it live; reports, billing and alerts start then." : "An admin will review it. You can keep filling in access and notes meanwhile; reports and billing start after approval."}
        </Banner>
      ) : a.approval === "rejected" ? (
        <Banner tone="bad" icon="alert" actions={p.approve || a.approval_requested_by === me.id ? (
          <>
            <form action={resubmit.bind(null, a.id)}><SubmitButton className="btn primary sm">Resubmit for approval</SubmitButton></form>
            {p.approve ? <form action={decideApproval.bind(null, a.id, true, "")}><SubmitButton className="btn sm"><Icon n="check" /> Approve anyway</SubmitButton></form> : null}
          </>
        ) : undefined}>
          <b>Rejected by {a.decider?.name ?? "an admin"} on {fmtDate(a.approval_decided_at)}.</b> {a.approval_reason ?? ""} {p.approve || a.approval_requested_by === me.id ? "Fix the details and resubmit." : ""}
        </Banner>
      ) : null}

      {!a.backend.length && a.approval !== "rejected" ? (
        <Banner tone="warn" icon="users" actions={p.reassign ? <ReassignButton accountId={a.id} team={team} isAdmin={me.role === "admin"} csId={a.cs_id} leadId={a.lead_id} salesId={a.sales_id} backend={a.backend.map((b) => ({ user_id: b.user_id, specialty: b.specialty }))} label="Assign backend team" primary autoOpen={sp.edit === "team"} /> : undefined}>
          <b>No backend team yet.</b> {p.reassign ? "Add the SEO, GBP and other backend people so work can start." : `${a.lead?.name ?? "The team lead"} will assign the backend team.`}
        </Banner>
      ) : null}

      <div className="card acct-head">
        <div className="id">
          <div className="row">
            <h2>{a.business}</h2>
            {p.editAccount ? (
              <form action={async (fd) => { "use server"; await setStatus(a.id, String(fd.get("status"))); }} className="row" style={{ gap: 6 }}>
                <StatusSelect status={a.status} />
                <SubmitButton className="btn sm ghost" title="Save status">Set</SubmitButton>
              </form>
            ) : (
              <StatusPill status={a.status} />
            )}
            <ApprovalChip approval={a.approval} />
          </div>
          <div className="meta">
            <span>{a.industry === "Other (specify)" ? a.industry_other : a.industry}</span>
            <span className="faint">·</span>
            <span><Icon n="pin" size={14} style={{ display: "inline", verticalAlign: -2 }} /> {a.city}, <span title={regionName(a.state)}>{a.state}</span>{a.country === "CA" ? ", Canada" : ""}</span>
            <span className="faint">·</span>
            <span className="mono">Client since {fmtDate(a.client_since)}</span>
          </div>
          <div className="quick">
            {isHttpUrl(a.website) ? <a className="btn sm" href={a.website!} target="_blank" rel="noopener"><Icon n="globe" /> Website <Icon n="external" /></a> : null}
            {isHttpUrl(a.gbp_url) ? <a className="btn sm" href={a.gbp_url!} target="_blank" rel="noopener"><Icon n="pin" /> Google Business Profile <Icon n="external" /></a> : null}
            {p.editAccount ? <Link prefetch={false} className="btn sm ghost" href={`/accounts/${a.id}/edit`}><Icon n="edit" /> Edit details</Link> : null}
          </div>
        </div>
        <div className="owners">
          <div className="owner"><span className="k">CS owner</span><Person name={a.cs?.name} role="cs" /></div>
          <div className="owner"><span className="k">Backend team</span>{a.backend.length ? <TeamList backend={a.backend} /> : <span className="muted small">Not assigned yet{a.lead?.name ? ` · waiting on ${a.lead.name.split(" ")[0]}` : ""}</span>}</div>
          <div className="owner"><span className="k">Team lead</span><Person name={a.lead?.name} role="lead" /></div>
          <div className="owner"><span className="k">Sales rep</span><Person name={a.sales?.name} role="sales" /></div>
          {p.reassign ? (
            <div className="owner"><span className="k">&nbsp;</span><ReassignButton accountId={a.id} team={team} isAdmin={me.role === "admin"} csId={a.cs_id} leadId={a.lead_id} salesId={a.sales_id} backend={a.backend.map((b) => ({ user_id: b.user_id, specialty: b.specialty }))} autoOpen={sp.edit === "team" && a.backend.length > 0} /></div>
          ) : null}
        </div>
      </div>

      <div className="tabs">
        {tabs.map(([k, l, extra]) => (
          <Link prefetch={false} key={k} href={`/accounts/${a.id}?tab=${k}`} className={`${tab === k ? "active" : ""} ${k === "billing" && !p.billing ? "locked" : ""}`}>
            <LinkPending>
              {l}
              {extra}
            </LinkPending>
          </Link>
        ))}
      </div>

      {/* keyed by tab: switching tabs shows that tab's outline at once while its data loads */}
      <Suspense key={tab} fallback={<TabSkeleton tab={tab} />}>
        {tab === "overview" ? <Overview a={a} /> : null}
        {tab === "checklist" ? <ChecklistTab a={a} /> : null}
        {tab === "logins" ? (canLogins ? <LoginsTab a={a} /> : <div className="card"><Empty icon="lock" title="Logins are kept for the client's team" text="Admins, the team lead, the assigned backend people and the CS owner see this client's logins." /></div>) : null}
        {tab === "reports" ? <ReportsTab a={a} /> : null}
        {tab === "followups" && fu ? <FollowUpsTab a={a} stats={fu} /> : null}
        {tab === "billing" ? (p.billing ? <Billing a={a} meName={me.name} /> : <div className="card"><Empty icon="lock" title="Billing is visible to Customer Success and Admins only" text={`Signed in as ${me.name} (${ROLES[me.role].label}). Ask the CS owner${a.cs?.name ? `, ${a.cs.name},` : ""} if you need billing details.`} /></div>) : null}
        {tab === "notes" ? <NotesTab a={a} /> : null}
        {tab === "timeline" ? <TimelineTab a={a} filter={isTimelineFilter(sp.tl) ? sp.tl : "all"} /> : null}
      </Suspense>
    </>
  );

  // ------------------------------------------------------------ tabs
  async function ChecklistTab({ a }: { a: Account }) {
    const [savedChecks, logins] = await Promise.all([getChecklist(a.id), canLogins ? vaultLogins(a.id) : Promise.resolve([])]);
    const checks = CHECKLIST_ITEMS.map(
      (it) => savedChecks.find((x) => x.item_key === it.key) ?? { item_key: it.key, status: (neededKeys.has(it.key) ? "pending" : "none") as CheckStatus, note: "", external_link: "", updated_at: "", updated_by: null, updater: null },
    );
    const linked = [...new Set(logins.map((l) => l.item_key).filter((k): k is string => !!k))];
    return <Checklist accountId={a.id} rows={checks} linked={linked} loginCount={logins.length} canEdit={p.editChecklist} canLogins={canLogins} canSave={canLogins && vaultEnabled()} />;
  }

  async function LoginsTab({ a }: { a: Account }) {
    const [logins, requests] = await Promise.all([vaultLogins(a.id), access === "ask" ? loginRequests({ accountId: a.id, mineOnly: me.id, limit: 20 }) : Promise.resolve([])]);
    const group = { kind: "account" as const, id: a.id, business: a.business, website: a.website, access: access!, ask: askStateFor(requests, a.id, me.id), logins };
    return <LoginsView groups={[group]} canSave={vaultEnabled()} layout="client" addItem={sp.add ?? null} />;
  }

  async function ReportsTab({ a }: { a: Account }) {
    const { data: reports } = await supabase.from("reports").select("id, month, period_start, period_end, file_path, file_name, uploaded_at, uploader:profiles(name, role)").eq("account_id", a.id).order("month", { ascending: false });
    return <Reports a={a} reports={reports ?? []} missing={missingReport} canUpload={canUploadReport(me, a)} live={live} />;
  }

  async function FollowUpsTab({ a, stats }: { a: Account; stats: FuStats & { today: string } }) {
    const today = stats.today;
    const [{ data: rows, error: rowsError }, { data: prefs }] = await Promise.all([
      supabase.from("follow_ups").select("id, channel, contact_on, summary, author, created_at, edited_at, removed_at, author_p:profiles!follow_ups_author_fkey(name, role), remover:profiles!follow_ups_removed_by_fkey(name)").eq("account_id", a.id).order("contact_on", { ascending: false }).order("created_at", { ascending: false }),
      supabase.from("profiles").select("notify_prefs").eq("id", me.id).maybeSingle(),
    ]);
    // the day a contact was logged, on the person's own calendar (as "today")
    const zone = remindAtOf(me.role, (prefs?.notify_prefs as { remind_at?: unknown } | null)?.remind_at).zone;
    type R = NonNullable<typeof rows>[number] & { author_p: { name: string; role: Role } | null; remover: { name: string } | null };
    const all = (rows ?? []) as R[];
    const st = followUpState(a, stats, today);
    const isAdmin = me.role === "admin";
    const last = all.find((r) => !r.removed_at);
    const range = dateRange(today);
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const ago = st.quietDays === null ? "None logged" : st.quietDays === 0 ? "Today" : st.quietDays === 1 ? "Yesterday" : `${st.quietDays} days ago`;
    const left = Math.max(0, MINIMUM - st.count);
    return (
      <div className="card fu-card">
        <div className="card-h">
          <h3>Follow-ups</h3>
          <span className="muted small fu-private"><Icon n="lock" size={13} /> Only admins and this client&apos;s customer success person see this tab</span>
        </div>
        <div className="fu-facts">
          <div className={`fu-fact ${st.under ? "bad" : ""}`}>
            <span className="k">Last 30 days</span>
            <span className="v">{plural(st.count, "contact")}</span>
            <span className="fu-bar" aria-hidden="true">{Array.from({ length: MINIMUM }, (_, i) => <i key={i} className={i < st.count ? "on" : ""} />)}</span>
            <span className="d">{left ? `${left} more to reach the minimum of ${MINIMUM}` : `Minimum of ${MINIMUM} met`}</span>
          </div>
          <div className={`fu-fact ${st.reminderOn ? (st.under ? "bad" : "warn") : ""}`}>
            <span className="k">Last contact</span>
            <span className="v">{ago}</span>
            <span className="d">{last ? `${dayName(last.contact_on)}, ${channelLabel(last.channel)}, ${last.author_p?.name ?? "someone"}` : "Log the first contact below"}</span>
          </div>
          <div className={`fu-fact ${st.reminderOn ? (st.under ? "bad" : "warn") : ""}`}>
            <span className="k">Reminder</span>
            {st.off ? (
              <><span className="v">Off</span><span className="d">{st.off}</span></>
            ) : st.reminderOn ? (
              <><span className="v">On</span><span className="d">Goes out every working day until a contact is logged</span></>
            ) : (
              <><span className="v">Starts {dayName(st.remindFrom)}</span><span className="d">Only if there is no contact for 10 days</span></>
            )}
          </div>
        </div>
        {/* if the history could not be read, no form either: logging the same contact again must not look needed */}
        {rowsError ? null : (
          <div className="fu-log">
            <FollowUpForm accountId={a.id} today={today} min={range.min} />
          </div>
        )}
        <div className="card-b" style={{ paddingTop: 4, paddingBottom: 4 }}>
          {rowsError ? <p className="vault-err" role="alert" style={{ padding: "12px 0" }}>The follow-ups couldn&apos;t be loaded. Reload the page.</p> : all.length ? byMonth(all).map(([ym, list]) => {
            const n = list.filter((r) => !r.removed_at).length;
            return (
              <section key={ym} aria-label={monthName(ym)}>
                <div className="acc-group">{monthName(ym)} · {plural(n, "contact")}</div>
                <div className="timeline">
                  {list.map((r) => {
                    const logged = dateIn(zone, new Date(r.created_at));
                    const mine = r.author === me.id && !r.removed_at;
                    return (
                      <div key={r.id} className={`tl-item fu-item ${r.removed_at ? "fu-removed" : ""}`}>
                        <Avatar name={r.author_p?.name ?? "?"} role={r.author_p?.role} size="sm" />
                        <div>
                          <div className="head">
                            <b>{r.author_p?.name ?? "Someone"}</b>
                            <span className={`fu-ch ${r.channel}`}><Icon n={r.channel === "call" ? "phone" : r.channel === "sms" ? "message" : "mail"} size={13} /> {channelLabel(r.channel)}</span>
                            <time dateTime={r.contact_on}>{dayName(r.contact_on)}</time>
                            {logged !== r.contact_on ? <span className="faint small">· logged {dayName(logged)}</span> : null}
                            <span className="note-acts">
                              {mine ? <FollowUpEditLink id={r.id} /> : null}
                              {isAdmin && !r.removed_at ? <RemoveFollowUp accountId={a.id} id={r.id} label={`the ${channelLabel(r.channel)} on ${dayName(r.contact_on)}`} /> : null}
                            </span>
                          </div>
                          <FollowUpText accountId={a.id} entry={{ id: r.id, channel: r.channel as Channel, summary: r.summary, edited_at: r.edited_at, removed: !!r.removed_at }} canEdit={mine} canOpenVersions={r.author === me.id || isAdmin} />
                          {r.removed_at ? <p className="small fu-removed-note"><Icon n="trash" size={13} /> Removed by {r.remover?.name ?? "an admin"} on {dayName(dateIn(zone, new Date(r.removed_at)))}. It no longer counts; only admins see it.</p> : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          }) : <p className="muted" style={{ padding: "12px 0" }}>No contacts logged yet.</p>}
        </div>
      </div>
    );
  }

  async function NotesTab({ a }: { a: Account }) {
    const people = p.reassign ? team : await listTeam();
    return <Notes a={a} me={me} canAdd={p.addNote} filter={sp.f ?? "all"} view={sp.view ?? "team"} team={people} />;
  }

  function StatusSelect({ status }: { status: string }) {
    return (
      <select name="status" aria-label="Account status" defaultValue={status} style={{ width: "auto", padding: "4px 28px 4px 10px", fontSize: 12.5, fontWeight: 600, borderRadius: 999 }}>
        {STATUSES.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
    );
  }

  function Overview({ a }: { a: Account }) {
    const own = (v: string, name: string | null, domain = false) => (v === "us" ? <Pill tone="accent" plain>LeadsGeeks</Pill> : <Pill tone="muted" plain>{ownerLabel(v, name, domain)}</Pill>);
    return (
      <div className="grid c2">
        <div className="stack">
          <div className="card">
            <div className="card-h"><h3>Business details</h3></div>
            <div className="card-b">
              <dl className="dl">
                <dt>Phone</dt><dd className="num">{a.phone || <span className="faint">—</span>}</dd>
                <dt>Email</dt><dd>{a.email || <span className="faint">—</span>}</dd>
                <dt>Address</dt><dd>{a.street}{a.street ? <br /> : null}{a.city}, {a.state} {a.zip}<span className="sub faint small" style={{ display: "block" }}>{regionName(a.state)}, {countryName(a.country)}</span></dd>
                <dt>Website</dt><dd>{isHttpUrl(a.website) ? <a href={a.website!} target="_blank" rel="noopener noreferrer">{a.website!.replace(/^https?:\/\//, "")}</a> : a.website ? <span>{a.website}</span> : <span className="faint">—</span>}</dd>
                <dt>Google Business Profile</dt><dd>{isHttpUrl(a.gbp_url) ? <a href={a.gbp_url!} target="_blank" rel="noopener noreferrer">Open listing</a> : <span className="faint">—</span>}</dd>
                <dt>Industry</dt><dd>{a.industry === "Other (specify)" ? a.industry_other : a.industry}</dd>
              </dl>
            </div>
          </div>
          <div className="card">
            <div className="card-h"><h3>Website</h3></div>
            <div className="card-b">
              <dl className="dl">
                <dt>Built by</dt><dd>{own(a.built_by, a.built_by_name)}</dd>
                <dt>Hosted by</dt><dd>{own(a.hosted_by, a.hosted_by_name)}</dd>
                <dt>Domain held by</dt><dd>{own(a.domain_by || "client", a.domain_by_name, true)}</dd>
                <dt>Platform</dt><dd>{a.platform}</dd>
              </dl>
              {a.built_by !== "us" && a.hosted_by !== "us" ? (
                <div className="banner info" style={{ marginTop: 14 }}>
                  <Icon n="info" />
                  <div>Client-owned site. We need CMS and hosting access before making changes. Check the <Link prefetch={false} href={`/accounts/${a.id}?tab=checklist`} className="link">access checklist</Link>.</div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        <div className="stack">
          <div className="card">
            <div className="card-h">
              <h3>Contacts</h3>
              <div className="spacer" />
              {p.editAccount ? <Link prefetch={false} className="btn sm ghost" href={`/accounts/${a.id}/edit`}><Icon n="plus" /> Add</Link> : null}
            </div>
            {a.contacts.length ? (
              <div className="tablewrap">
                <table className="tbl compact">
                  <tbody>
                    {a.contacts.map((c) => (
                      <tr key={c.id}>
                        <td><b>{c.name}</b> {c.is_primary ? <Pill tone="accent" plain>Primary</Pill> : null}<span className="sub">{c.title}</span></td>
                        <td className="num">{c.phone}</td>
                        <td>{c.email}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="card-b muted small">No contacts yet. Add the owner or office manager from Edit details.</div>
            )}
          </div>
          <div className="card">
            <div className="card-h"><h3>Services</h3><span className="muted small">{a.services.length + (a.service_other ? 1 : 0)} active</span></div>
            <div className="card-b">{a.services.length || a.service_other ? <Tags items={[...a.services.map(serviceLabel), ...(a.service_other ? [a.service_other] : [])]} /> : <span className="muted small">None recorded</span>}</div>
          </div>
          <div className="card">
            <div className="card-h"><h3>Team</h3></div>
            <div className="card-b">
              <dl className="dl narrow">
                <dt>CS owner</dt><dd><Person name={a.cs?.name} role="cs" size="sm" /></dd>
                <dt>Backend team</dt><dd>{a.backend.length ? <TeamList backend={a.backend} size="sm" /> : <span className="muted">Not assigned yet</span>}</dd>
                <dt>Team lead</dt><dd><Person name={a.lead?.name} role="lead" size="sm" /></dd>
                <dt>Sales rep</dt><dd><Person name={a.sales?.name} role="sales" size="sm" /></dd>
                <dt>Created</dt><dd className="muted">{fmtDate(a.created_at)}</dd>
              </dl>
            </div>
          </div>
        </div>
      </div>
    );
  }

  function Reports({ a, reports, missing, canUpload, live }: { a: Account; reports: { id: string; month: string; period_start: string | null; period_end: string | null; file_path: string; file_name: string; uploaded_at: string; uploader: unknown }[]; missing: boolean; canUpload: boolean; live: boolean }) {
    const seo = a.backend.find((b) => b.specialty === "SEO") ?? a.backend[0];
    const onFile = reports.map((r) => ({ month: r.month.slice(0, 7), path: r.file_path, name: r.file_name, from: r.period_start, to: r.period_end }));
    const rules = { reportDay: a.report_due_day, countingFrom };
    return (
      <>
        {missing ? (
          <Banner tone="warn" icon="alert"><b>Report due {dayLabel(report.due)} is {report.days} day{report.days === 1 ? "" : "s"} late.</b> {canUpload ? "Upload it from the button on the right." : `${seo?.profile?.name ?? "The backend owner"} hasn't uploaded it yet.`}</Banner>
        ) : report.state === "today" || report.state === "upcoming" ? (
          <Banner tone="info" icon="info"><b>Next report is due {report.state === "today" ? `today, ${dayLabel(report.due)}` : `${dayLabel(report.due)} (in ${report.days} day${report.days === 1 ? "" : "s"})`}.</b></Banner>
        ) : a.status === "Onboarding" ? (
          <Banner tone="info" icon="info">First report is due after the first full month of service.</Banner>
        ) : null}
        <div className="card">
          <div className="card-h">
            <h3>Monthly reports</h3>
            <span className="muted small">{reports.length} on file · due on the {ordinal(a.report_due_day)} of each month</span>
            <div className="spacer" />
            {canUpload && live ? <UploadReportButton accountId={a.id} csName={a.cs?.name} rules={rules} onFile={onFile} /> : canUpload ? <span className="muted small">Reports start after admin approval</span> : null}
          </div>
          {reports.length ? (
            <div className="tablewrap">
              <table className="tbl">
                <thead><tr><th>Covers</th><th>File</th><th>Uploaded by</th><th>Date</th><th></th></tr></thead>
                <tbody>
                  {reports.map((r) => (
                    <tr key={r.id}>
                      <td><b className="nowrap">{reportName(r)}</b><div className="small muted nowrap">due {dayLabel(dueOfSlot(r.month.slice(0, 7), a.report_due_day))}</div></td>
                      <td><span className="row" style={{ gap: 6 }}><Icon n="file" size={16} style={{ color: "var(--accent-deep)" }} /><span className="mono">{r.file_name}</span></span></td>
                      <td><Person name={(r.uploader as { name: string; role: Role } | null)?.name} role={(r.uploader as { name: string; role: Role } | null)?.role ?? null} size="sm" /></td>
                      <td className="nowrap">{fmtDate(r.uploaded_at)}</td>
                      <td className="r nowrap">
                        <span className="rep-actions">
                          <ReportLink path={r.file_path} name={r.file_name} />
                          {canUpload && live ? <ReportRowActions accountId={a.id} csName={a.cs?.name} rules={rules} onFile={onFile} report={{ month: r.month.slice(0, 7), path: r.file_path, name: r.file_name, from: r.period_start, to: r.period_end }} /> : null}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon="file" title="No reports yet" text={canUpload ? "Upload the first monthly progress report as a PDF." : "The backend team or the team lead uploads a PDF each month. It will appear here."} />
          )}
        </div>
      </>
    );
  }

  async function Billing({ a, meName }: { a: Account; meName: string }) {
    const [{ data: b }, { data: ups }, { data: pays }] = await Promise.all([
      supabase.from("billing").select("*").eq("account_id", a.id).maybeSingle(),
      supabase.from("upsells").select("*, seller:profiles(name)").eq("account_id", a.id).order("sold_on", { ascending: false }),
      supabase.from("payments").select("*, collector:profiles(name)").eq("account_id", a.id).order("month", { ascending: false }).limit(36),
    ]);
    const tm = today.slice(0, 7);
    const recurring = (ups ?? []).filter((u) => u.recurring).reduce((s, u) => s + Number(u.amount), 0);
    const effective = b ? Number(b.mrr) + recurring : 0;
    const paid = (pays ?? []).find((p) => p.month.startsWith(tm));
    const billable = live && ["Active", "Past due"].includes(a.status);
    let st: { state: string; v: string; d: string; alert?: boolean; date?: string } = { state: "na", v: "—", d: a.status === "Onboarding" ? "First charge after onboarding" : `${a.status}, not billed` };
    if (paid) st = { state: "paid", v: "Paid", d: `Received ${fmtDate(paid.collected_on)}` };
    else if (b && billable && !paymentsCount(tm, countingFrom)) st = { state: "na", v: "—", d: `Payments count from ${monthLabel(countingFrom)}` };
    // payments count from the clean start; earlier months are never due or overdue
    else if (b && billable && paymentsCount(tm, countingFrom)) {
      // this month's due day, counted on the working date (US Central)
      const due = billingDue(today, b.billing_day);
      const days = daysBetween(today, due);
      st = days >= 0 ? { state: "due", v: days === 0 ? "Due today" : `Due in ${days} day${days === 1 ? "" : "s"}`, d: fmtDate(due), date: due } : { state: "overdue", v: `${-days} day${-days === 1 ? "" : "s"} overdue`, d: `Was due ${fmtDate(due)}`, alert: true, date: due };
    }
    const total = (pays ?? []).reduce((s, p) => s + Number(p.amount), 0);
    const paidMonths = (pays ?? []).map((p) => p.month.slice(0, 7));
    return (
      <>
        <div className="grid c4">
          <Stat label="Monthly charge (MRC)" value={b ? <Money value={effective} /> : <span className="muted" style={{ fontSize: 18 }}>Not set up</span>} detail={b ? <><Money value={Number(b.mrr)} /> base{recurring ? <> + <Money value={recurring} /> recurring upsells</> : null}</> : "Set the monthly charge in Billing details"} />
          <Stat label={monthLabel(tm)} value={st.v} detail={st.d} alert={st.alert} small />
          <Stat label="Billed on" value={b ? `The ${ord(b.billing_day)}` : "—"} detail={b ? `Every month · ${b.method} · month to month` : "No billing day yet"} small />
          <Stat label="Client since" value={fmtDate(b?.started_on ?? a.client_since)} detail={<>{pays?.length ?? 0} payment{pays?.length === 1 ? "" : "s"} · <Money value={total} /> collected</>} small />
        </div>
        <div className="grid c21">
          <div className="card">
            <div className="card-h">
              <h3>Payments</h3>
              <span className="muted small">MRC collected, newest first</span>
              <div className="spacer" />
              <LogPaymentButton accountId={a.id} amount={effective} method={b?.method ?? "Card"} paidMonths={paidMonths} primary={st.state === "due" || st.state === "overdue"} meName={meName} />
            </div>
            {pays?.length || st.state === "due" || st.state === "overdue" ? (
              <div className="tablewrap">
                <table className="tbl">
                  <thead><tr><th>Month</th><th>Amount</th><th>Received</th><th>Logged by</th><th>Note</th></tr></thead>
                  <tbody>
                    {st.state === "due" || st.state === "overdue" ? (
                      <tr style={{ background: st.state === "overdue" ? "var(--bad-soft)" : "var(--info-soft)" }}>
                        <td><b>{monthLabel(tm)}</b></td>
                        <td className="num"><Money value={effective} /></td>
                        <td colSpan={3}><Pill tone={st.state === "overdue" ? "bad" : "info"}>{st.state === "overdue" ? `Overdue · was due ${fmtDate(st.date)}` : `Due ${fmtDate(st.date)}`}</Pill></td>
                      </tr>
                    ) : null}
                    {(pays ?? []).map((pm) => (
                      <tr key={pm.id}>
                        <td><b>{monthLabel(pm.month)}</b></td>
                        <td className="num"><Money value={Number(pm.amount)} /></td>
                        <td className="nowrap">{fmtDate(pm.collected_on)}</td>
                        <td><Person name={(pm.collector as { name: string } | null)?.name} role="cs" size="sm" /></td>
                        <td className="small muted">{pm.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty icon="dollar" title="No payments logged yet" text="When the client's first monthly charge comes in, log it here." />
            )}
          </div>
          <div className="stack">
            <div className="card">
              <div className="card-h"><h3>Billing details</h3><div className="spacer" /><EditBillingButton accountId={a.id} billing={b ? { mrr: Number(b.mrr), billing_day: b.billing_day, method: b.method, started_on: b.started_on } : null} clientSince={a.client_since} /></div>
              <div className="card-b">
                <dl className="dl narrow">
                  <dt>Base MRC</dt><dd className="num">{b ? <Money value={Number(b.mrr)} /> : <span className="faint">—</span>}</dd>
                  <dt>Billing day</dt><dd>{b ? `The ${ord(b.billing_day)} of each month` : <span className="faint">—</span>}</dd>
                  <dt>Method</dt><dd>{b?.method ?? <span className="faint">—</span>}</dd>
                  <dt>Terms</dt><dd>Month to month, no contract term</dd>
                  <dt>Client since</dt><dd>{fmtDate(b?.started_on ?? a.client_since)}</dd>
                </dl>
                <div className="banner info" style={{ marginTop: 16 }}>
                  <Icon n="shield" />
                  <div className="small">Only Customer Success and Admins can see this tab. Backend, Team Leads and Sales see a locked tab.</div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-h"><h3>Upsells</h3><span className="muted small">{ups?.length ?? 0} sold</span><div className="spacer" /><AddUpsellButton accountId={a.id} /></div>
          {ups?.length ? (
            <div className="tablewrap">
              <table className="tbl">
                <thead><tr><th>Upsell</th><th>Type</th><th>Amount</th><th>Date</th><th>Sold by</th></tr></thead>
                <tbody>
                  {ups.map((u) => (
                    <tr key={u.id}>
                      <td><b>{u.name}</b></td>
                      <td><Pill tone={u.recurring ? "accent" : "muted"} plain>{u.recurring ? "Recurring" : "One-time"}</Pill></td>
                      <td className="num"><Money value={Number(u.amount)} suffix={u.recurring ? "/mo" : undefined} /></td>
                      <td>{fmtDate(u.sold_on)}</td>
                      <td><Person name={(u.seller as { name: string } | null)?.name} role="cs" size="sm" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon="dollar" title="No upsells yet" text="Log add-ons like extra ad management, a redesign or a second location here." />
          )}
        </div>
      </>
    );
  }

  async function Notes({ a, me, canAdd, filter, view, team }: { a: Account; me: { id: string; name: string; role: Role }; canAdd: boolean; filter: string; view: string; team: { id: string; name: string; username?: string | null; role: Role; active: boolean }[] }) {
    // files come through the same read rule as their note (note_files_read), so a private note's files only reach its author
    const { data: notes } = await supabase.from("notes").select("*, author_p:profiles!notes_author_fkey(name, role), assignee_p:profiles!notes_assignee_fkey(name, role), files:note_files(id, name, size, mime, path, created_at)").eq("account_id", a.id).order("created_at", { ascending: false });
    type F = { id: string; name: string; size: number; mime: string; path: string; created_at: string };
    type N = NonNullable<typeof notes>[number] & { author_p: { name: string; role: Role } | null; assignee_p: { name: string; role: Role } | null; files: F[] | null };
    const all = (notes ?? []) as N[];
    // image previews: short-lived links made with the viewer's own access (storage checks the note's read rule again)
    const pics = all.flatMap((n) => ((n.files ?? []) as F[]).filter((f) => isPreviewable(f.mime)).map((f) => f.path));
    const previews = new Map<string, string>();
    if (pics.length) {
      const { data: signed } = await supabase.storage.from("note-files").createSignedUrls(pics, 600);
      for (const x of signed ?? []) if (x.path && x.signedUrl && !x.error) previews.set(x.path, x.signedUrl);
    }
    const filesOf = (n: N) => {
      const fs = [...(n.files ?? [])].sort((x, y) => x.created_at.localeCompare(y.created_at)).map((f) => ({ id: f.id, name: f.name, size: f.size, mime: f.mime, preview: previews.get(f.path) ?? null }));
      if (!fs.length) return null;
      const author = n.author === me.id;
      const admin = me.role === "admin" && !n.is_private;
      return <NoteFiles accountId={a.id} files={fs} canRemove={author || admin} adminRemove={!author && admin} />;
    };
    // Edit: only on your own notes (and never for Sales, who cannot post). The earlier texts of your own notes
    // say who was already told about each, so the edit box names only people an edit would newly tell.
    const editable = (n: N) => canAdd && n.author === me.id;
    const ownIds = all.filter(editable).filter((n) => n.edited_at).map((n) => n.id);
    const { data: versions } = ownIds.length ? await supabase.from("note_versions").select("note_id, body").in("note_id", ownIds).order("replaced_at").order("id") : { data: [] };
    const earlierOf = (n: N) => [...(versions ?? []).filter((v) => v.note_id === n.id).map((v) => v.body as string), n.body];
    const editLink = (n: N) => (editable(n) ? <EditLink noteId={n.id} /> : null);
    const edited = (n: N) => (n.edited_at ? <EditedMark noteId={n.id} editedAt={n.edited_at} isPrivate={n.is_private} canOpen={n.author === me.id || (me.role === "admin" && !n.is_private)} /> : null);
    const text = (n: N, shown: React.ReactNode) =>
      editable(n) ? (
        <EditableText accountId={a.id} noteId={n.id} body={n.body} kind={n.kind === "request" ? "request" : "note"} isPrivate={n.is_private} done={n.kind === "request" && n.status === "done"} people={tagPeople} meId={me.id} assignee={n.assignee} leadId={a.lead_id} earlier={earlierOf(n)}>
          {shown}
        </EditableText>
      ) : (
        shown
      );
    const mine = all.filter((n) => n.is_private);
    const shared = all.filter((n) => !n.is_private);
    const open = shared.filter((n) => n.kind === "request" && n.status === "open").sort((x, y) => (x.due_on ?? "9").localeCompare(y.due_on ?? "9"));
    const counts = { all: shared.length, open: open.length, mine: shared.filter((n) => n.kind === "request" && (n.assignee === me.id || n.author === me.id)).length, notes: shared.filter((n) => n.kind !== "request").length };
    const pinnedReqs = filter === "notes" ? [] : filter === "mine" ? open.filter((r) => r.assignee === me.id || r.author === me.id) : open;
    const pinnedNotes = filter === "open" || filter === "mine" ? [] : shared.filter((n) => n.kind !== "request" && n.pinned);
    const history = shared.filter((n) => !(n.kind === "request" && n.status === "open") && !(n.kind !== "request" && n.pinned)).filter((n) => filter === "all" || (filter === "notes" && n.kind !== "request") || (filter === "mine" && n.kind === "request" && (n.assignee === me.id || n.author === me.id)));
    const people = team.filter((u) => u.active && u.id !== me.id && (u.id === a.cs_id || u.id === a.lead_id || u.id === a.sales_id || a.backend.some((b) => b.user_id === u.id) || u.role === "admin" || u.role === "lead"));
    // everyone, with whether they can open this client: the list while typing, warnings and highlighting
    const tagPeople: TagPerson[] = team.map((u) => ({ id: u.id, name: u.name, username: u.username ?? null, role: u.role, active: u.active, canSee: canSeeAccount(u, a) }));
    const roleOf = (id: string) => (id === a.cs_id ? "CS owner" : a.backend.filter((b) => b.user_id === id).map((b) => b.specialty).join("/") || ROLES[team.find((u) => u.id === id)?.role ?? "cs"].label);
    const href = (q: Record<string, string>) => `/accounts/${a.id}?tab=notes&${new URLSearchParams({ view, f: filter, ...q }).toString()}`;

    const dueInfo = (r: N) => {
      if (!r.due_on) return null;
      const d = daysUntil(r.due_on);
      return { d, cls: d < 0 ? "late" : d <= 3 ? "soon" : "", label: d < 0 ? `${-d} day${-d === 1 ? "" : "s"} overdue` : d === 0 ? "Due today" : `Due ${fmtDate(r.due_on)}` };
    };
    const reqCard = (r: N) => {
      const due = dueInfo(r);
      if (r.status === "done")
        return (
          <div key={r.id} className="req done collapsed">
            <Icon n="check" />
            <span className="txt"><b>{r.author_p?.name.split(" ")[0]} → {r.assignee_p?.name.split(" ")[0] ?? "anyone"}</b> · <Tagged text={r.body} people={tagPeople} /></span>
            <span className="faint small nowrap">done {fmtDate(r.done_at)}</span>
            {edited(r)}
            {editLink(r)}
            {canAdd ? <form action={setRequestDone.bind(null, a.id, r.id, false)}><SubmitButton className="btn sm ghost" title="Reopen">Reopen</SubmitButton></form> : null}
            {editable(r) ? <div className="req-edit">{text(r, null)}</div> : null}
            {r.files?.length ? <div className="req-files">{filesOf(r)}</div> : null}
          </div>
        );
      return (
        <div key={r.id} className={`req ${due && due.d < 0 ? "overdue" : "open"}`}>
          <div className="top">
            <span className="who"><Avatar name={r.author_p?.name ?? "?"} role={r.author_p?.role} size="sm" /><b>{r.author_p?.name.split(" ")[0]}</b></span>
            <span className="arrow"><Icon n="chevron" /></span>
            <span className="who"><Avatar name={r.assignee_p?.name ?? "?"} role={r.assignee_p?.role} size="sm" /><b>{r.assignee_p?.name.split(" ")[0] ?? "anyone"}</b></span>
            <span className="faint small">{fmtDate(r.created_at)}</span>
            {due ? <span className={`due ${due.cls}`}>{due.label}</span> : null}
            {edited(r)}
            {editLink(r)}
          </div>
          <div className="txt">{text(r, <Tagged text={r.body} people={tagPeople} />)}</div>
          {filesOf(r)}
          <div className="foot">
            {canAdd ? <form action={setRequestDone.bind(null, a.id, r.id, true)}><SubmitButton className={`btn sm ${r.assignee === me.id ? "primary" : ""}`}><Icon n="check" /> Mark done</SubmitButton></form> : null}
            <span className="faint small">{r.assignee === me.id ? "Assigned to you" : `Waiting on ${r.assignee_p?.name.split(" ")[0] ?? "anyone"}`}</span>
          </div>
        </div>
      );
    };
    const row = (n: N) => (
      <div key={n.id} className="tl-item">
        <Avatar name={n.author_p?.name ?? "?"} role={n.author_p?.role} size="sm" />
        <div>
          <div className="head">
            <b>{n.author_p?.name}</b>
            <span className="faint small">{n.author_p ? ROLES[n.author_p.role as Role].label : ""}</span>
            <time>{fmtDate(n.created_at)}</time>
            {n.kind === "request" ? <span className="faint small">· request</span> : (
              <>
                {edited(n)}
                <span className="note-acts">
                  {editLink(n)}
                  {canAdd ? <form action={togglePin.bind(null, a.id, n.id, !n.pinned)}><SubmitButton className={`link small pinlink ${n.pinned ? "on" : ""}`} title={n.pinned ? "Unpin" : "Pin to the top"}><Icon n="pin" /> {n.pinned ? "Unpin" : "Pin"}</SubmitButton></form> : null}
                </span>
              </>
            )}
          </div>
          {n.kind === "request" ? reqCard(n) : <>{text(n, <p style={{ whiteSpace: "pre-wrap" }}><Tagged text={n.body} people={tagPeople} /></p>)}{filesOf(n)}</>}
        </div>
      </div>
    );
    const viewSwitch = (
      <div className="noteview">
        <div className="seg">
          <Link prefetch={false} href={href({ view: "team" })} className={`btn ghost ${view !== "private" ? "on" : ""}`} style={{ border: 0, borderRadius: 0, padding: "7px 12px", background: view !== "private" ? "var(--ink)" : "var(--surface)", color: view !== "private" ? "#fff" : "inherit" }}><Icon n="users" /> Team</Link>
          <Link prefetch={false} href={href({ view: "private" })} className="btn ghost" style={{ border: 0, borderLeft: "1px solid var(--line-strong)", borderRadius: 0, padding: "7px 12px", background: view === "private" ? "var(--ink)" : "var(--surface)", color: view === "private" ? "#fff" : "inherit" }}><Icon n="lock" /> Private</Link>
        </div>
        <span className="muted small">{view === "private" ? "Your own notes on this account. Nobody else can see them, not even admins." : "Shared with everyone on this account."}</span>
      </div>
    );

    if (view === "private") {
      return (
        <div className="card">
          {viewSwitch}
          {canAdd ? (
            <PrivateComposer accountId={a.id} me={me} />
          ) : null}
          <div className="card-b" style={{ paddingTop: 4, paddingBottom: 4 }}>
            <div className="timeline">{mine.length ? mine.sort((x, y) => Number(y.pinned) - Number(x.pinned)).map((n) => (
              <div key={n.id} className={`tl-item ${n.pinned ? "is-pinned" : ""}`}>
                <Avatar name={me.name} role={me.role} size="sm" />
                <div>
                  <div className="head"><b>You</b><time>{fmtDate(n.created_at)}</time>{edited(n)}{n.pinned ? <Pill tone="accent" plain>Pinned</Pill> : null}<span className="note-acts">{editLink(n)}<form action={togglePin.bind(null, a.id, n.id, !n.pinned)}><SubmitButton className={`link small pinlink ${n.pinned ? "on" : ""}`}><Icon n="pin" /> {n.pinned ? "Unpin" : "Pin"}</SubmitButton></form></span></div>
                  {text(n, <p style={{ whiteSpace: "pre-wrap" }}>{n.body}</p>)}
                  {filesOf(n)}
                </div>
              </div>
            )) : <p className="muted" style={{ padding: "12px 0" }}>No private notes yet.</p>}</div>
          </div>
        </div>
      );
    }

    return (
      <div className="card">
        {viewSwitch}
        {canAdd ? (
          <NoteComposer accountId={a.id} me={me} people={tagPeople} leadId={a.lead_id} assignable={people.map((u) => ({ id: u.id, label: `${u.name} · ${roleOf(u.id)}` }))} />
        ) : null}
        <div className="filt">
          {([["all", "All"], ["open", "Open requests"], ["mine", "My requests"], ["notes", "Notes"]] as const).map(([k, l]) => (
            <Link prefetch={false} key={k} href={href({ f: k })} className={`fbtn ${filter === k ? "on" : ""}`} style={{ textDecoration: "none" }}>{l}<span className="cnt">{counts[k]}</span></Link>
          ))}
        </div>
        {pinnedNotes.length ? (
          <div className="pinned pinned-notes"><h4><Icon n="pin" /> Pinned<Pill tone="accent" plain>{pinnedNotes.length}</Pill></h4><div className="timeline">{pinnedNotes.map(row)}</div></div>
        ) : null}
        {pinnedReqs.length ? (
          <div className="pinned"><h4>Open requests<Pill tone="warn" plain>{pinnedReqs.length}</Pill><span className="faint small" style={{ fontWeight: 400 }}>· sorted by due date</span></h4>{pinnedReqs.map(reqCard)}</div>
        ) : filter === "open" ? (
          <div className="empty" style={{ padding: 28 }}><Icon n="check" /><h4>No open requests</h4><p>Nothing is waiting on anyone for this account.</p></div>
        ) : null}
        {filter !== "open" ? (
          <div className="card-b" style={{ paddingTop: 4, paddingBottom: 4 }}>
            <div className="acc-group">{filter === "notes" ? "Notes" : "History"}</div>
            <div className="timeline">{history.length ? history.map(row) : <p className="muted" style={{ padding: "12px 0" }}>Nothing here yet.</p>}</div>
          </div>
        ) : null}
      </div>
    );
  }

  async function TimelineTab({ a, filter }: { a: Account; filter: TimelineFilter }) {
    const [first, people] = await Promise.all([timelinePage(me, a, filter, null), p.reassign ? team : listTeam()]);
    return (
      <div className="card">
        <div className="card-h">
          <h3>Timeline</h3>
          <span className="muted small">Newest first · times in US Central · read-only</span>
        </div>
        <div className="filt" role="navigation" aria-label="Timeline filters">
          {TIMELINE_FILTERS.map(([k, l]) => (
            <Link prefetch={false} key={k} href={`/accounts/${a.id}?tab=timeline${k === "all" ? "" : `&tl=${k}`}`} className={`fbtn ${filter === k ? "on" : ""}`} style={{ textDecoration: "none" }} aria-current={filter === k ? "page" : undefined}>{l}</Link>
          ))}
        </div>
        {first.items.length ? (
          <Timeline key={filter} accountId={a.id} filter={filter} initial={first} people={asTagPeople(people)} />
        ) : (
          <Empty icon="file" title="Nothing here yet" text="Changes, reports, shared notes and requests on this client will show up here." />
        )}
      </div>
    );
  }

}
