// "Needs attention" on the dashboard: one row per kind, each opening the accounts list filtered to exactly the
// clients it counts. The dashboard count and the list filter both call matches() below, so they cannot drift apart.
// Pure (no server imports), so tests run it directly.

export const ATTENTION_KINDS = [
  "reports_late",
  "payments_overdue",
  "requests_for_me",
  "access_requested",
  "logins_missing",
  "onboarding",
  "awaiting_approval",
  "rejected",
  "no_backend",
  "payments_due_week",
  "no_website",
  "contact_incomplete",
] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];

/** Kinds that only people who see billing ever get, on the dashboard or in the address. */
export const BILLING_KINDS: readonly AttentionKind[] = ["payments_overdue", "payments_due_week"];
/** Opens its own list of requests, not the accounts list. */
export const LIST_KINDS: readonly AttentionKind[] = ["requests_for_me"];

export type AttentionAccount = {
  id: string;
  status: string;
  approval: "approved" | "pending" | "rejected";
  lead_id: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  backend: unknown[];
};
export type AttentionExtras = {
  access: { requested: number };
  missingReport: boolean;
  pay: { state: "paid" | "due" | "overdue" | "na"; days?: number };
};
export type AttentionViewer = {
  id: string;
  billing: boolean;
  /** may assign backend teams (admins and team leads) */
  reassign: boolean;
  /** admins */
  manageUsers: boolean;
  /** ids of clients with a "Have it" checklist item and no saved login, among the clients whose logins this person may see */
  loginsMissing: ReadonlySet<string>;
};

export const isAttentionKind = (k: string | null | undefined): k is AttentionKind => !!k && (ATTENTION_KINDS as readonly string[]).includes(k);

/** May this person use this kind at all (on the dashboard or typed into the address)? */
export const kindAllowed = (k: AttentionKind, v: Pick<AttentionViewer, "billing">) => v.billing || !BILLING_KINDS.includes(k);

const blank = (s: string | null | undefined) => !s || !s.trim();
/** Clients still being worked with: not rejected and not churned. */
const current = (a: AttentionAccount) => a.approval !== "rejected" && a.status !== "Churned";

/** Does this client belong to this kind, for this person? Unknown or not-allowed kinds match nothing. */
export function matches(k: AttentionKind, a: AttentionAccount, ex: AttentionExtras | undefined, v: AttentionViewer): boolean {
  if (!kindAllowed(k, v)) return false;
  const live = a.approval === "approved";
  switch (k) {
    case "reports_late":
      return live && !!ex?.missingReport;
    case "payments_overdue":
      return live && ex?.pay.state === "overdue";
    case "payments_due_week":
      return live && ex?.pay.state === "due" && (ex.pay.days ?? 99) <= 7;
    case "access_requested":
      return live && (ex?.access.requested ?? 0) > 0;
    case "logins_missing":
      return v.loginsMissing.has(a.id);
    case "onboarding":
      return live && a.status === "Onboarding";
    case "awaiting_approval":
      return a.approval === "pending";
    case "rejected":
      return a.approval === "rejected";
    case "no_backend":
      // team leads see the ones handed to them; admins and everyone else see every one they can see
      return !a.backend.length && a.approval !== "rejected" && (!v.reassign || v.manageUsers || a.lead_id === v.id);
    case "no_website":
      return current(a) && blank(a.website);
    case "contact_incomplete":
      return current(a) && (blank(a.phone) || blank(a.email));
    case "requests_for_me":
      return false; // a list of requests, not of clients
  }
}

export function filterKind<A extends AttentionAccount>(k: AttentionKind, rows: A[], extras: Map<string, AttentionExtras>, v: AttentionViewer): A[] {
  return rows.filter((a) => matches(k, a, extras.get(a.id), v));
}

export type AttentionRow = { kind: AttentionKind; count: number; label: string; text: string; tone: "bad" | "warn" | "info"; href: string };

/** The short label and one line of explanation for a kind. */
export function describe(k: AttentionKind, v: Pick<AttentionViewer, "manageUsers" | "reassign">, month: string): { label: string; text: string } {
  switch (k) {
    case "requests_for_me":
      return { label: "Requests for me", text: "Open requests a teammate assigned to you." };
    case "reports_late":
      return { label: "Reports late", text: `${month} reports past their report day and not uploaded yet.` };
    case "access_requested":
      return { label: "Access still requested", text: "Checklist items asked of the client and not received yet." };
    case "logins_missing":
      return { label: "Logins not saved", text: "Items marked “Have it” with no login saved in the CRM." };
    case "onboarding":
      return { label: "Still in Onboarding", text: "Approved clients that have not gone Active yet." };
    case "awaiting_approval":
      return v.manageUsers ? { label: "Awaiting your approval", text: "New accounts go live once an admin approves them." } : { label: "Awaiting approval", text: "New accounts waiting for an admin to approve them." };
    case "rejected":
      return { label: "Rejected", text: "Sent back by an admin: fix the details and resubmit." };
    case "no_backend":
      return v.reassign ? { label: "Backend team not assigned", text: "Add the SEO, GBP and other backend people." } : { label: "Backend team not assigned", text: "Waiting for the team lead to add the backend people." };
    case "payments_overdue":
      return { label: "Payments overdue", text: "This month's payment is past its billing day and not recorded." };
    case "payments_due_week":
      return { label: "Payments due this week", text: "This month's payment falls due in the next 7 days." };
    case "no_website":
      return { label: "No website on file", text: "Add the client's website address in Edit details." };
    case "contact_incomplete":
      return { label: "Contact details incomplete", text: "No phone number or no email address on file." };
  }
}

const TONE: Partial<Record<AttentionKind, "bad" | "info">> = { reports_late: "bad", payments_overdue: "bad", onboarding: "info", payments_due_week: "info", no_website: "info", contact_incomplete: "info" };

export const kindHref = (k: AttentionKind) => (k === "requests_for_me" ? "/requests" : `/accounts?need=${k}`);

/** Every kind with something in it, in dashboard order (late reports first). Kinds this person may not use are left out. */
export function attentionRows(rows: AttentionAccount[], extras: Map<string, AttentionExtras>, v: AttentionViewer, requestsForMe: number, month: string): AttentionRow[] {
  const out: AttentionRow[] = [];
  for (const k of ATTENTION_KINDS) {
    if (!kindAllowed(k, v)) continue;
    const count = k === "requests_for_me" ? requestsForMe : filterKind(k, rows, extras, v).length;
    if (!count) continue;
    out.push({ kind: k, count, ...describe(k, v, month), tone: TONE[k] ?? "warn", href: kindHref(k) });
  }
  return out;
}
