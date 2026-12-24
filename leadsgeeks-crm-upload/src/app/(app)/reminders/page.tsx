import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getProfile, createClient } from "@/lib/supabase/server";
import { Empty, PageHead, Pill, Switch } from "@/components/ui";
import { PageTitle } from "@/components/page-title";
import { SubmitButton } from "@/components/submit-button";
import { slackDmEnabled } from "@/lib/slack";
import { ROLES } from "@/lib/constants";
import { ZONE_LABEL, dayName, digestFor, dueNow, hourLabel, isWorkday } from "@/lib/reminders-core";
import { loadReminderInput, remindersOn } from "@/lib/reminders";

export const metadata = { title: "Reminders" };
export const dynamic = "force-dynamic";

async function saveReminders(formData: FormData) {
  "use server";
  const me = await getProfile();
  if (!me || me.role !== "admin") redirect("/reminders");
  // admins only, checked again in the database (set_app_setting)
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_app_setting", { p_key: "reminders", p_value: { enabled: formData.get("enabled") === "1" } });
  if (error) redirect("/reminders?error=1");
  revalidatePath("/reminders");
  redirect("/reminders");
}

/** Admins: switch the daily reminders on or off, and see who would get what today. Nothing is sent from here. */
export default async function RemindersPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const me = (await getProfile())!;
  if (me.role !== "admin")
    return (
      <div className="card">
        <Empty icon="lock" title="Admins only" text="Reminders are set up by admins." />
      </div>
    );
  const sp = await searchParams;
  const [on, input] = await Promise.all([remindersOn(), loadReminderInput()]);
  const now = new Date();
  const scheduled = !!process.env.CRON_SECRET;
  const rows = input.people
    .filter((p) => p.active)
    .map((p) => {
      const t = dueNow(p, now);
      return { p, t, d: digestFor(p, t.date, input) };
    })
    .sort((a, b) => Number(!!b.d) - Number(!!a.d) || a.p.name.localeCompare(b.p.name));
  const withMsg = rows.filter((r) => r.d).length;
  return (
    <>
      <PageTitle title="Reminders" />
      <PageHead title="Reminders" sub="One message a day per person, Monday to Friday, at their own time (Settings → Notifications). Reports to upload, late reports, and access waiting on the client 3 or more days; admins also get a summary on Mondays. Nothing to do means no message." />
      {sp.error ? <div className="banner bad small" role="status">That could not be saved. Try again.</div> : null}
      <div className="grid c2" style={{ alignItems: "start" }}>
        <form action={saveReminders} className="card">
          <div className="card-h"><h3>Daily reminders</h3>{on ? <Pill tone="ok" plain>On</Pill> : <Pill tone="muted" plain>Off</Pill>}</div>
          <div className="card-b stack" style={{ gap: 14 }}>
            <Switch name="enabled" defaultChecked={on} label="Send daily reminders" hint="Off by default. When off, nobody gets a reminder." />
            {!scheduled ? <div className="banner warn small">The schedule needs CRON_SECRET in Vercel. Until it is set, nothing is sent even when this is on.</div> : null}
            {!slackDmEnabled() ? <div className="small muted">The Slack bot is not connected, so reminders go to the bell only.</div> : null}
            <p className="small muted" style={{ margin: 0 }}>Payment reminders are off and stay off.</p>
            <div className="row" style={{ justifyContent: "flex-end" }}><SubmitButton className="btn primary sm" pendingLabel="Saving…">Save</SubmitButton></div>
          </div>
        </form>
        <div className="card">
          <div className="card-h"><h3>Preview for today</h3><span className="muted small">{withMsg} of {rows.length} would get a message · nothing is sent</span></div>
          <div className="card-b stack" style={{ gap: 14 }}>
            {rows.map(({ p, t, d }) => (
              <div key={p.id} className="bc-item">
                <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <b>{p.name} <span className="muted small">{ROLES[p.role as keyof typeof ROLES]?.short ?? p.role}</span></b>
                  <span className="small muted">{dayName(t.date)} · {hourLabel(t.at.hour)} {ZONE_LABEL[t.at.zone]}</span>
                </div>
                {d ? (
                  <ul className="small" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                    {d.lines.map((l, i) => <li key={i}>{l}</li>)}
                  </ul>
                ) : (
                  <div className="small muted">{isWorkday(t.date) ? "Nothing to do: no message." : "Weekend where they are: no message."}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
