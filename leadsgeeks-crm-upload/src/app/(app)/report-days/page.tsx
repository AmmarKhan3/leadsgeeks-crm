import { getProfile } from "@/lib/supabase/server";
import { perms } from "@/lib/perms";
import { getCountingFrom, listAccounts } from "@/lib/data";
import { Empty, PageHead } from "@/components/ui";
import { PageTitle } from "@/components/page-title";
import { monthLabel } from "@/lib/format";
import { prevMonth } from "@/lib/schedule";
import { ReportDays } from "./report-days";

export const metadata = { title: "Report days" };

export default async function ReportDaysPage() {
  const me = (await getProfile())!;
  if (!perms(me.role).reassign)
    return (
      <div className="card">
        <Empty icon="lock" title="Admins and team leads only" text="Report days are set by admins and team leads." />
      </div>
    );
  const [accounts, countingFrom] = await Promise.all([listAccounts(), getCountingFrom()]);
  const rows = accounts.map((a) => ({ id: a.id, business: a.business, status: a.status, city: [a.city, a.state].filter(Boolean).join(", "), day: a.report_due_day, cs: a.cs?.name ?? "", lead: a.lead?.name ?? "" }));
  return (
    <>
      <PageTitle title="Report days" />
      <PageHead
        title="Report days"
        sub={`The day of the month each client's report is due. A report covers the month before: due on the 5th of ${monthLabel(countingFrom)} means the ${monthLabel(prevMonth(countingFrom))} report. Reports count from the ${monthLabel(prevMonth(countingFrom))} report (due in ${monthLabel(countingFrom)}) and payments from ${monthLabel(countingFrom)}; earlier months never show as missing or overdue.`}
      />
      <ReportDays rows={rows} />
    </>
  );
}
