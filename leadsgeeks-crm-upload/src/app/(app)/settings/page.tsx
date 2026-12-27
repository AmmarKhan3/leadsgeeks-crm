import { redirect } from "next/navigation";
import { SubmitButton } from "@/components/submit-button";
import { revalidatePath } from "next/cache";
import { getProfile, createClient, getAuthUser } from "@/lib/supabase/server";
import { ROLES } from "@/lib/constants";
import { perms } from "@/lib/perms";
import { Pill, PageHead, Switch } from "@/components/ui";
import { Icon } from "@/components/icons";
import { Money, MoneySwitch } from "@/components/money";
import { PageTitle } from "@/components/page-title";
import { backupCodesLeft, canEmailCodes, changePassword, emailEnabled, verifiedTotp } from "@/lib/mfa";
import { isInternalEmail } from "@/lib/usernames";
import { slackDmEnabled } from "@/lib/slack";
import { NOTIFY_GROUPS, type NotifyPrefs } from "@/lib/notify-core";
import { REMIND_HOURS, ZONES, ZONE_LABEL, hourLabel, remindAtOf, remindAtValue, type Zone } from "@/lib/reminders-core";
import { CHANNEL_KINDS, isChannelId, kindOn, readChannelSetting } from "@/lib/channel-core";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { MfaButtons } from "./mfa";
import { OtherOpeners } from "./other-openers";
import { otherOpeners } from "@/lib/vault";

export const metadata = { title: "Settings" };

const MSGS: Record<string, string> = { saved: "Saved", email: "Your new email address is confirmed." };
const ERRORS: Record<string, string> = {
  short: "Password needs at least 10 characters.",
  failed: "That password could not be saved. Try a longer or different one.",
  channel: "That is not a Slack channel id. It starts with C (or G) and has 9 to 21 letters and digits, like C0123456789.",
  slack: "The Slack settings could not be saved. Try again.",
};

async function saveProfile(formData: FormData) {
  "use server";
  const me = await getProfile();
  if (!me) redirect("/login");
  const supabase = await createClient();
  await supabase.from("profiles").update({ name: String(formData.get("name") ?? me.name).trim() || me.name }).eq("id", me.id);
  const pw = String(formData.get("password") ?? "");
  if (pw) {
    if (pw.length < 10) redirect("/settings?error=short");
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const error = user ? await changePassword(supabase, user, pw) : "Not signed in";
    if (error) redirect("/settings?error=failed");
  }
  revalidatePath("/", "layout");
  redirect("/settings?msg=saved");
}

async function saveSlack(formData: FormData) {
  "use server";
  const me = await getProfile();
  if (!me || me.role !== "admin") redirect("/settings");
  const supabase = await createClient();
  // admins only, checked again in the database (set_app_setting)
  const channelId = String(formData.get("channel_id") ?? "").trim().toUpperCase();
  if (channelId && !isChannelId(channelId)) redirect("/settings?error=channel");
  const kinds = Object.fromEntries(CHANNEL_KINDS.map((k) => [k.key, formData.get(`k_${k.key}`) === "1"]));
  const a = await supabase.rpc("set_app_setting", { p_key: "crm_channel", p_value: { channel_id: channelId, kinds } });
  const b = await supabase.rpc("set_app_setting", { p_key: "slack", p_value: { enabled: formData.get("enabled") === "1" } });
  if (a.error || b.error) redirect("/settings?error=slack");
  revalidatePath("/", "layout");
  redirect("/settings?msg=saved");
}

async function saveNotifications(formData: FormData) {
  "use server";
  const me = await getProfile();
  if (!me) redirect("/login");
  const prefs: NotifyPrefs = { slack: formData.get("slack") === "1" };
  for (const g of NOTIFY_GROUPS) prefs[g.key] = formData.get(g.key) === "1";
  const hour = Number(formData.get("remind_hour"));
  const zone = String(formData.get("remind_zone") ?? "");
  if (REMIND_HOURS.includes(hour) && (ZONES as readonly string[]).includes(zone)) prefs.remind_at = remindAtValue({ hour, zone: zone as Zone });
  const supabase = await createClient();
  const { error } = await supabase.from("profiles").update({ notify_prefs: prefs }).eq("id", me.id);
  if (error) redirect("/settings?error=failed");
  revalidatePath("/", "layout");
  redirect("/settings?msg=saved");
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ msg?: string; error?: string }> }) {
  const sp = await searchParams;
  const me = (await getProfile())!;
  const p = perms(me.role);
  const supabase = await createClient();
  const [{ data: slack }, { data: chan }] = await Promise.all([
    supabase.from("app_settings").select("value").eq("key", "slack").maybeSingle(),
    supabase.from("app_settings").select("value").eq("key", "crm_channel").maybeSingle(),
  ]);
  const sv = (slack?.value ?? {}) as { enabled?: boolean };
  const cv = readChannelSetting(chan?.value);
  const hook = !!process.env.SLACK_WEBHOOK_URL;
  const bot = slackDmEnabled();
  const { data: mine } = await supabase.from("profiles").select("notify_prefs, slack_user_id").eq("id", me.id).maybeSingle();
  const prefs = (mine?.notify_prefs ?? {}) as NotifyPrefs;
  const remindAt = remindAtOf(me.role, prefs.remind_at);
  const user = await getAuthUser();
  const factor = verifiedTotp(user);
  const [left, { data: signIns }, openers, { data: staff }] = await Promise.all([
    backupCodesLeft(me.id),
    supabase.from("security_log").select("text, at").eq("user_id", me.id).order("at", { ascending: false }).limit(5),
    me.role === "admin" ? otherOpeners() : Promise.resolve([]),
    me.role === "admin" ? supabase.from("profiles").select("id, name, role").eq("active", true).in("role", ["lead", "backend"]).order("name") : Promise.resolve({ data: [] }),
  ]);
  const canEmail = canEmailCodes(me.email);
  const usernameLogin = isInternalEmail(me.email);
  return (
    <>
      <PageTitle title="Settings" />
      <PageHead title="Settings" />
      {sp.msg && MSGS[sp.msg] ? <div className="banner info"><Icon n="info" /><div>{MSGS[sp.msg]}</div></div> : null}
      {sp.error ? <div className="banner bad"><Icon n="alert" /><div>{ERRORS[sp.error] ?? ERRORS.failed}</div></div> : null}
      <div className="grid c2">
        <div className="stack">
          <form action={saveProfile} className="card">
            <div className="card-h"><h3>Profile</h3></div>
            <div className="card-b form-grid">
              <div className="field"><label htmlFor="p-name">Name</label><input type="text" id="p-name" name="name" defaultValue={me.name} /></div>
              {usernameLogin ? (
                <div className="field"><label htmlFor="me-username">Username</label><input id="me-username" type="text" value={me.username ?? ""} disabled /></div>
              ) : (
                <div className="field"><label htmlFor="me-email">Email</label><input id="me-email" type="email" value={me.email} disabled /></div>
              )}
              <div className="field"><label htmlFor="me-role">Role</label><input id="me-role" type="text" value={ROLES[me.role].label} disabled /></div>
              <div className="field"><label htmlFor="p-pw">New password</label><input id="p-pw" type="password" name="password" autoComplete="new-password" placeholder="leave blank to keep" /><span className="hint">At least 10 characters.</span></div>
              <div className="span2 row" style={{ justifyContent: "flex-end" }}><SubmitButton className="btn primary sm" pendingLabel="Saving…">Save</SubmitButton></div>
            </div>
          </form>
          <div className="card">
            <div className="card-h"><Icon n="lock" size={18} /><h3>Two-step verification</h3>{factor ? <Pill tone="ok" plain>On</Pill> : <Pill tone="warn" plain>Not set up</Pill>}</div>
            <div className="card-b stack" style={{ gap: 12 }}>
              {factor ? (
                <>
                  <div className="small"><b>Authenticator app</b> · on since {fmtDate(factor.created_at)}{usernameLogin ? "" : <> · backup email <span className="mono">{me.email}</span>{canEmail ? "" : " (not set up yet)"}</>} · {left} of 8 backup codes left</div>
                  <p className="small muted" style={{ margin: 0 }}>Required for everyone. Each sign-in needs your password and a code from Google Authenticator; if your phone is unavailable, {usernameLogin ? "" : "a code is emailed to your work address or "}a backup code works once. Trusted browsers skip the code for 30 days.</p>
                  <MfaButtons />
                </>
              ) : (
                <p className="small muted" style={{ margin: 0 }}>Two-step verification is required for everyone. You&apos;ll be asked to set it up with Google Authenticator the next time you sign in.</p>
              )}
              {me.role === "admin" && !emailEnabled() ? (
                <div className="banner warn"><Icon n="info" /><div className="small"><b>Emailed codes are off.</b> Nobody can get a sign-in code by email until a Resend account is connected (RESEND_API_KEY in Vercel, see SETUP.md). Authenticator and backup codes work.</div></div>
              ) : null}
              {signIns?.length ? (
                <>
                  <div className="eyebrow" style={{ marginTop: 4 }}>Recent sign-ins</div>
                  <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
                    {signIns.map((s, i) => <li key={i}>{fmtDateTime(s.at)} · {s.text}</li>)}
                  </ul>
                </>
              ) : null}
            </div>
          </div>
          <form action={saveNotifications} className="card">
            <div className="card-h"><Icon n="slack" size={18} /><h3>Notifications</h3>{bot ? (mine?.slack_user_id ? <Pill tone="ok" plain>Slack linked</Pill> : null) : <Pill tone="muted" plain>Slack not connected yet</Pill>}</div>
            <div className="card-b stack" style={{ gap: 14 }}>
              <p className="small muted" style={{ margin: 0 }}>Everything always shows in your inbox here. Slack messages come privately from the CRM bot, with a link to the account. They never include client passwords or payment amounts.</p>
              <Switch name="slack" defaultChecked={prefs.slack !== false} label="Send my notifications to Slack" hint="Turn off to get nothing on Slack (except password requests, below)" />
              {NOTIFY_GROUPS.map((g) => (
                <Switch key={g.key} name={g.key} defaultChecked={prefs[g.key] !== false} label={g.label} hint={g.hint} />
              ))}
              <div className="field">
                <label htmlFor="n-hour">Daily reminders at</label>
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <select id="n-hour" name="remind_hour" defaultValue={String(remindAt.hour)} aria-label="Hour">
                    {REMIND_HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                  </select>
                  <select name="remind_zone" defaultValue={remindAt.zone} aria-label="Time zone">
                    {ZONES.map((z) => <option key={z} value={z}>{ZONE_LABEL[z]}</option>)}
                  </select>
                </div>
                <span className="hint">Monday to Friday, one message with everything you need to do that day (reports to upload, late reports, access still waiting on the client). Nothing to do means no message.</span>
              </div>
              <p className="small muted" style={{ margin: 0 }}>Password requests can&apos;t be switched off: admins always hear when Customer Success asks for a client&apos;s passwords, and the person who asked always hears the answer, in Slack when you&apos;re on it and here in the bell.</p>
              <div className="row" style={{ justifyContent: "flex-end" }}><SubmitButton className="btn primary sm" pendingLabel="Saving…">Save</SubmitButton></div>
            </div>
          </form>
          <div className="card">
            <div className="card-h"><Icon n="lock" size={18} /><h3>Client logins</h3></div>
            <div className="card-b stack" style={{ gap: 12 }}>
              <p className="small muted">Client logins are stored encrypted and can only be opened from a session that passed two-step verification. The encryption key is not in the database. Admins, the client&apos;s team lead and its assigned backend people can open them. Customer Success sees the client&apos;s logins, and opens passwords and notes after an admin approves a request, for one hour. Sales sees none. Every open, reveal and copy is written to the client&apos;s log. Copied passwords clear from your clipboard after 30 seconds, and a revealed password hides again after 20 seconds.</p>
            </div>
          </div>
          {me.role === "admin" ? (
            <OtherOpeners
              openers={openers.flatMap((o) => (o.person ? [{ id: o.user_id, name: o.person.name, role: o.person.role }] : []))}
              candidates={((staff ?? []) as { id: string; name: string; role: string }[])}
            />
          ) : null}
          {p.billing ? (
            <div className="card">
              <div className="card-h"><h3>Privacy</h3></div>
              <div className="card-b stack" style={{ gap: 14 }}>
                <MoneySwitch />
                <div className="row"><span className="small muted">Example:</span><Money value={2400} /><span className="small muted">/mo</span></div>
              </div>
            </div>
          ) : null}
        </div>
        <div className="stack">
          {me.role === "admin" ? (
            <form action={saveSlack} className="card">
              <div className="card-h"><Icon n="slack" size={18} /><h3>Slack</h3>{bot ? <Pill tone="ok" plain>Bot connected</Pill> : <Pill tone="muted" plain>Bot not connected</Pill>}</div>
              <div className="card-b stack" style={{ gap: 14 }}>
                <div className="field">
                  <label>Private messages (CRM bot)</label>
                  <input type="text" aria-label="Slack bot token" value={bot ? "Set in Vercel · SLACK_BOT_TOKEN ••••••••" : "Not set"} disabled />
                  <span className="hint">Each person gets their own notifications as a private Slack message. People are matched by their email; fix a mismatch on Team → pencil → Slack member ID. See SETUP.md to connect.</span>
                </div>
                <div className="eyebrow">Shared channel “crm”</div>
                <div className="field">
                  <label htmlFor="s-chan">Channel id</label>
                  <input type="text" id="s-chan" name="channel_id" defaultValue={cv.channel_id} placeholder="C0123456789" autoComplete="off" spellCheck={false} />
                  <span className="hint">Create the channel in Slack, invite the CRM board app to it, then paste its id here (channel name → About → Channel ID). Until it is set, nothing is posted. Posts never include passwords, usernames, amounts, billing, note text or private notes.</span>
                </div>
                {cv.channel_id ? <Pill tone={bot ? "ok" : "warn"} plain>{bot ? "Posting to the channel" : "Channel set, but the bot is not connected"}</Pill> : <Pill tone="muted" plain>Channel not set: nothing is posted</Pill>}
                <fieldset className="stack" style={{ gap: 10, border: 0, padding: 0, margin: 0 }}>
                  <legend className="small muted" style={{ marginBottom: 6 }}>What the channel hears</legend>
                  {CHANNEL_KINDS.map((k) => (
                    <Switch key={k.key} name={`k_${k.key}`} defaultChecked={kindOn(cv, k.key)} label={k.label} />
                  ))}
                </fieldset>
                <div className="eyebrow">Old company webhook</div>
                <div className="field">
                  <label>Incoming webhook</label>
                  <input type="text" aria-label="Slack webhook" value={hook ? "Set in Vercel · SLACK_WEBHOOK_URL ••••••••" : "Not set (off)"} disabled />
                </div>
                <Switch name="enabled" defaultChecked={sv.enabled ?? true} label="Post new accounts to the webhook" hint="Only “new account created”, and only while the shared channel above is not posting new accounts, so nothing is posted twice" />
                <div className="row" style={{ justifyContent: "flex-end" }}><SubmitButton className="btn primary sm" pendingLabel="Saving…">Save</SubmitButton></div>
              </div>
            </form>
          ) : (
            <div className="card"><div className="card-h"><h3>Workspace</h3></div><div className="card-b muted">Slack and team settings are managed by admins.</div></div>
          )}
          <div className="card">
            <div className="card-h"><h3>Branding</h3><span className="muted small">White-label</span></div>
            <div className="card-b stack" style={{ gap: 10 }}>
              <div className="row"><span className="swatch"><span style={{ width: 40, height: 32, borderRadius: 4, background: "var(--accent)", border: "1px solid var(--line-strong)" }} /><span className="mono">#ff5f1f accent</span></span><span className="swatch"><span style={{ width: 40, height: 32, borderRadius: 4, background: "var(--ink)", border: "1px solid var(--line-strong)" }} /><span className="mono">#131313 sidebar</span></span></div>
              <span className="hint">Colours, logo and company name are brand tokens in the code. Ask for a change and it ships with the next deploy.</span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
