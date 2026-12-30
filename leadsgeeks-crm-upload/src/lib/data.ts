import { cache } from "react";
import { createClient, type Profile } from "@/lib/supabase/server";
import { BILLABLE_STATUSES, STATUSES, accessRollup, type AccountStatus, type CheckStatus } from "@/lib/constants";
import { DEFAULT_COUNTING_FROM, billingDue, businessToday, daysBetween, prevMonth, paymentsCount, reportState, type ReportState } from "@/lib/schedule";
import { regionSearch } from "@/lib/address";
import { reportName } from "@/lib/report-range";

export type AccountRow = {
  id: string;
  business: string;
  industry: string;
  status: AccountStatus;
  city: string | null;
  state: string | null;
  country: "US" | "CA";
  /** for searching the list in the browser; the same rows, so nobody sees more than before */
  phone: string | null;
  email: string | null;
  zip: string | null;
  website: string | null;
  approval: "approved" | "pending" | "rejected";
  approval_requested_by: string | null;
  approval_requested_at: string | null;
  created_at: string;
  cs_id: string | null;
  lead_id: string | null;
  sales_id: string | null;
  services: string[];
  platform: string;
  client_since: string;
  /** day of the month the report is due (1 to 28); the report covers the month before */
  report_due_day: number;
  cs: { name: string } | null;
  lead: { name: string } | null;
  requester: { name: string } | null;
  backend: { user_id: string; specialty: string; profile: { name: string } | null }[];
};

const ACCOUNT_LIST_COLS = `id, business, industry, status, city, state, country, phone, email, zip, website, approval, approval_requested_by, approval_requested_at, created_at, cs_id, lead_id, sales_id, services, platform, client_since, report_due_day,
  cs:profiles!accounts_cs_id_fkey(name), lead:profiles!accounts_lead_id_fkey(name), requester:profiles!accounts_approval_requested_by_fkey(name),
  backend:account_backend(user_id, specialty, profile:profiles(name))`;

export type AccountFilters = { q?: string; status?: string; service?: string; industry?: string; state?: string; owner?: string };

export async function listAccounts(opts: AccountFilters = {}) {
  const supabase = await createClient();
  let query = supabase.from("accounts").select(ACCOUNT_LIST_COLS).order("business");
  // a value from the URL: one that is not a status (e.g. "active") would make the database refuse the whole query
  const status = STATUSES.find((x) => x.toLowerCase() === (opts.status ?? "").toLowerCase());
  if (status) query = query.eq("status", status);
  if (opts.industry) query = query.eq("industry", opts.industry);
  if (opts.state) query = query.eq("state", opts.state);
  if (opts.service) query = query.contains("services", [opts.service]);
  // the search text goes into a PostgREST filter string: drop the characters that structure it
  const q = (opts.q ?? "").replace(/[,()\\*%:"]/g, " ").trim();
  if (q) query = query.or([`business.ilike.%${q}%`, `city.ilike.%${q}%`, `industry.ilike.%${q}%`, `email.ilike.%${q}%`, `phone.ilike.%${q}%`, `zip.ilike.%${q}%`, ...regionSearch(q)].join(","));
  const { data, error } = await query;
  if (error) throw error;
  let rows = (data ?? []) as unknown as AccountRow[];
  if (opts.owner) rows = rows.filter((a) => a.cs_id === opts.owner || a.backend.some((b) => b.user_id === opts.owner));
  return rows;
}

/** Every account this person may see, once per request (the dashboard, the accounts list and their counts share it). */
export const listVisibleAccounts = cache(() => listAccounts());

/** Per-account rollups the lists and dashboard show: access progress, last report, billing status. */
export type AccountExtras = {
  access: { have: number; total: number; requested: number; pending: number };
  lastReport: string | null;
  /** this month's report: the month it covers, when due, where it stands */
  report: ReportState;
  /** the report is late (past its report day, not uploaded, and counted) */
  missingReport: boolean;
  mrr: number;
  billingDay: number | null;
  method: string | null;
  pay: { state: "paid" | "due" | "overdue" | "na"; days?: number; date?: string };
};

type ExtrasData = {
  checks: { account_id: string; item_key: string; status: string }[];
  reports: { account_id: string; month: string; period_start: string | null; period_end: string | null }[];
  billing: { account_id: string; mrr: number; billing_day: number; method: string }[];
  upsells: { account_id: string; amount: number }[];
  payments: { account_id: string; month: string; collected_on: string }[];
  countingFrom: string;
};

/** The clean start: the first month in which reports and payments count (admin setting, default 2027-01). */
export const getCountingFrom = cache(async (): Promise<string> => {
  const supabase = await createClient();
  const { data } = await supabase.from("app_settings").select("value").eq("key", "counting_from").maybeSingle();
  const v = typeof data?.value === "string" ? data.value : "";
  return /^\d{4}-\d{2}$/.test(v) ? v : DEFAULT_COUNTING_FROM;
});

/**
 * The rows behind accountExtras, for every account this person can see (row-level security limits them).
 * Not tied to a list of ids, so a page can start it at the same time as listAccounts().
 */
export async function loadExtras(withBilling: boolean): Promise<ExtrasData> {
  const supabase = await createClient();
  const tm = businessToday().slice(0, 7);
  const none = Promise.resolve({ data: [] });
  const [checks, reports, billing, upsells, payments, countingFrom] = await Promise.all([
    // "Not needed" items are never counted, so they are not fetched
    supabase.from("checklist_items").select("account_id, item_key, status").neq("status", "none"),
    supabase.from("reports").select("account_id, month, period_start, period_end").order("month", { ascending: false }),
    withBilling ? supabase.from("billing").select("account_id, mrr, billing_day, method") : none,
    withBilling ? supabase.from("upsells").select("account_id, amount").eq("recurring", true) : none,
    withBilling ? supabase.from("payments").select("account_id, month, collected_on").gte("month", tm + "-01") : none,
    getCountingFrom(),
  ]);
  return {
    checks: (checks.data ?? []) as ExtrasData["checks"],
    reports: (reports.data ?? []) as ExtrasData["reports"],
    billing: (billing.data ?? []) as ExtrasData["billing"],
    upsells: (upsells.data ?? []) as ExtrasData["upsells"],
    payments: (payments.data ?? []) as ExtrasData["payments"],
    countingFrom,
  };
}

const groupBy = <T extends { account_id: string }>(rows: T[]) => {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const list = m.get(r.account_id);
    if (list) list.push(r);
    else m.set(r.account_id, [r]);
  }
  return m;
};

/** Per-account rollups from loadExtras() data. */
export function computeExtras(accounts: Pick<AccountRow, "id" | "status" | "approval" | "client_since" | "report_due_day">[], d: ExtrasData) {
  const out = new Map<string, AccountExtras>();
  const todayStr = businessToday();
  const tm = todayStr.slice(0, 7);
  const checks = groupBy(d.checks), reports = groupBy(d.reports), upsells = groupBy(d.upsells), payments = groupBy(d.payments);
  const billing = new Map(d.billing.map((b) => [b.account_id, b]));
  for (const a of accounts) {
    // setup items (the AI chatbot among them) count only once set up; see accessRollup
    const { have, total, requested, pending } = accessRollup(checks.get(a.id) ?? []);
    const access = { have, total, requested, pending };
    const reps = reports.get(a.id) ?? []; // newest first
    const rep = reps[0];
    const live = a.approval === "approved";
    const billable = BILLABLE_STATUSES.includes(a.status) && live;
    const covers = prevMonth(tm);
    const report = reportState({ today: todayStr, dueDay: a.report_due_day, clientSince: a.client_since, status: a.status, approval: a.approval, uploaded: reps.some((r) => r.month.startsWith(covers)), countingFrom: d.countingFrom });
    const missingReport = report.state === "late";
    const b = billing.get(a.id);
    const mrr = b ? Number(b.mrr) + (upsells.get(a.id) ?? []).reduce((s, u) => s + Number(u.amount), 0) : 0;
    let pay: AccountExtras["pay"] = { state: "na" };
    // payments count only from the clean start (counting_from); earlier months are never due or overdue
    if (b && billable && paymentsCount(tm, d.countingFrom)) {
      const paid = (payments.get(a.id) ?? []).find((p) => p.month.startsWith(tm));
      if (paid) pay = { state: "paid", date: paid.collected_on };
      else {
        // this month's due day, counted on the working date (US Central)
        const due = billingDue(todayStr, b.billing_day);
        const days = daysBetween(todayStr, due);
        pay = days >= 0 ? { state: "due", days, date: due } : { state: "overdue", days: -days, date: due };
      }
    }
    out.set(a.id, { access, lastReport: rep ? reportName(rep) : null, report, missingReport, mrr, billingDay: b?.billing_day ?? null, method: b?.method ?? null, pay });
  }
  return out;
}

/** loadExtras + computeExtras for a list of accounts already loaded. */
export async function accountExtras(accounts: Pick<AccountRow, "id" | "status" | "approval" | "client_since" | "report_due_day">[], withBilling: boolean) {
  if (!accounts.length) return new Map<string, AccountExtras>();
  return computeExtras(accounts, await loadExtras(withBilling));
}

export type Account = AccountRow & {
  industry_other: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  gbp_url: string | null;
  street: string | null;
  zip: string | null;
  built_by: string;
  built_by_name: string | null;
  hosted_by: string;
  hosted_by_name: string | null;
  domain_by: string;
  domain_by_name: string | null;
  service_other: string | null;
  approval_decided_by: string | null;
  approval_decided_at: string | null;
  approval_reason: string | null;
  created_by: string | null;
  sales: { name: string } | null;
  decider: { name: string } | null;
  contacts: { id: string; name: string; title: string | null; phone: string | null; email: string | null; is_primary: boolean }[];
};

/** One account with its team and contacts. Cached per request (the page title and the page both ask). */
export const getAccount = cache(async (id: string) => {
  const supabase = await createClient();
  const { data } = await supabase
    .from("accounts")
    .select(`*, cs:profiles!accounts_cs_id_fkey(name), lead:profiles!accounts_lead_id_fkey(name), sales:profiles!accounts_sales_id_fkey(name),
      requester:profiles!accounts_approval_requested_by_fkey(name), decider:profiles!accounts_approval_decided_by_fkey(name),
      backend:account_backend(user_id, specialty, profile:profiles(name)), contacts:account_contacts(*)`)
    .eq("id", id)
    .maybeSingle();
  return (data as unknown as Account | null) ?? null;
});

export type ChecklistRow = {
  item_key: string;
  status: CheckStatus;
  note: string;
  external_link: string;
  updated_at: string;
  updated_by: string | null;
  updater: { name: string } | null;
};

export async function getChecklist(accountId: string) {
  const supabase = await createClient();
  const { data } = await supabase.from("checklist_items").select("item_key, status, note, external_link, updated_at, updated_by, updater:profiles(name)").eq("account_id", accountId);
  return (data ?? []) as unknown as ChecklistRow[];
}

export async function listTeam() {
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select("id, name, email, role, active, username, department").order("name");
  return (data ?? []) as Profile[];
}

export const ownerLabel = (k: string, name: string | null, domain = false) => (k === "us" ? "LeadsGeeks" : k === "client" ? "Client" : name ? `${domain ? "Third party" : "Another agency"} · ${name}` : domain ? "Third party" : "Another agency");

export const ord = (n: number) => n + (["th", "st", "nd", "rd"][n % 10 > 3 || Math.floor((n % 100) / 10) === 1 ? 0 : n % 10] ?? "th");
