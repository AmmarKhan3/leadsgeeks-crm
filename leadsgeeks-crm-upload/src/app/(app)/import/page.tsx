import { redirect } from "next/navigation";
import { getProfile } from "@/lib/supabase/server";
import { PageHead } from "@/components/ui";
import { PageTitle } from "@/components/page-title";
import { ImportForm } from "./form";
import { Icon } from "@/components/icons";

export const metadata = { title: "Import" };

export default async function ImportPage() {
  const me = (await getProfile())!;
  if (me.role !== "admin") redirect("/dashboard");
  return (
    <>
      <PageTitle title="Import accounts" />
      <PageHead title="Import accounts" sub="Bring your current client spreadsheet in. Fill in the LeadsGeeks client import template and upload it here." />
      <div className="card" style={{ maxWidth: 820 }}>
        <div className="card-b stack" style={{ gap: 14 }}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <span className="small muted">Start from the latest template: its dropdowns (services, platforms, checklist items, team names) always match the CRM.</span>
            <a className="btn" href="/import/template" download><Icon n="download" /> Download template</a>
          </div>
          <ImportForm />
          <ul className="small muted" style={{ paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
            <li>Each row becomes a live account with its contact, team, services, billing and checklist statuses.</li>
            <li>Invite the team first (Team page): CS owner, team lead and backend names must match team members exactly.</li>
            <li>Rows whose business name already exists are skipped. The EXAMPLE row is ignored.</li>
            <li>Imported accounts are approved immediately because an admin imports them.</li>
            <li>Canadian clients: put <b>Canada</b> in the Country column, the province code in State (ON, AB, BC…) and the postal code in ZIP (A1A 1A1). A blank Country means the United States.</li>
          </ul>
        </div>
      </div>
    </>
  );
}
