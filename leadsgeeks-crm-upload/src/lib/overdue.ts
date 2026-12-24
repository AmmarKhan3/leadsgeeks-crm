// Pure: which accounts' payments are overdue today, for the daily reminder. No imports (tested in tests/).

/** Today's date and hour in US Central time (Chicago), whatever the server's own time zone. */
export function centralNow(at: Date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

export type OverdueInput = {
  today: string; // YYYY-MM-DD (US Central)
  accounts: { id: string; business: string; status: string; approval: string; client_since: string; cs_id: string | null }[];
  billing: { account_id: string; billing_day: number }[];
  paidThisMonth: Set<string>; // account ids with a payment for this month
  remindedThisMonth: Set<string>; // account ids already reminded this billing cycle
  billable: string[];
  /** the clean start (YYYY-MM): months before it are never overdue */
  countingFrom?: string;
};

/**
 * Overdue = an approved account in a billable status, with billing set up, no payment recorded for this month,
 * and this month's due date (its billing day, or the month's last day if shorter) already passed, and the
 * client had started by then. Each account is returned at most once per month (billing cycle).
 */
export function findOverdue(i: OverdueInput) {
  const [y, m, d] = i.today.split("-").map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cycle = `${i.today.slice(0, 7)}-01`;
  const out: { id: string; business: string; cs_id: string | null; due: string; cycle: string }[] = [];
  if (i.today.slice(0, 7) < (i.countingFrom || "2027-01")) return out;
  for (const a of i.accounts) {
    if (a.approval !== "approved" || !i.billable.includes(a.status)) continue;
    const b = i.billing.find((x) => x.account_id === a.id);
    if (!b || i.paidThisMonth.has(a.id) || i.remindedThisMonth.has(a.id)) continue;
    const dueDay = Math.min(Math.max(1, b.billing_day), lastDay);
    if (d <= dueDay) continue;
    const due = `${i.today.slice(0, 7)}-${String(dueDay).padStart(2, "0")}`;
    if (a.client_since > due) continue;
    out.push({ id: a.id, business: a.business, cs_id: a.cs_id, due, cycle });
  }
  return out;
}
