import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getProfile, createClient } from "@/lib/supabase/server";
import { perms } from "@/lib/perms";
import { ROLES } from "@/lib/constants";
import { signOut } from "@/app/login/actions";
import { NavLink } from "@/components/nav-link";
import { MoneyToggle } from "@/components/money";
import { AppShell } from "@/components/shell";
import { appGate } from "@/lib/mfa";
import { loginName } from "@/lib/usernames";
import { hasLoginsPage } from "@/lib/vault-core";

async function markAllRead() {
  "use server";
  const me = await getProfile();
  const supabase = await createClient();
  if (me) await supabase.from("notifications").update({ read: true }).eq("user_id", me.id).eq("read", false);
  revalidatePath("/", "layout");
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // second line of defence behind the proxy: nothing renders until two-step verification has passed
  const [gate, profile] = await Promise.all([appGate(), getProfile()]);
  if (gate === "signed-out") redirect("/login");
  if (gate === "inactive") redirect("/deactivated");
  if (gate === "setup") redirect("/mfa/setup");
  if (gate === "verify") redirect("/mfa");
  const me = profile;
  if (!me) redirect("/deactivated");
  const p = perms(me.role);
  const supabase = await createClient();
  const [{ count: accountCount }, { data: notifs }, { count: waitingRequests }] = await Promise.all([
    supabase.from("accounts").select("id", { count: "exact", head: true }),
    supabase.from("notifications").select("id, type, text, account_id, read, at").eq("user_id", me.id).order("at", { ascending: false }).limit(12),
    me.role === "admin" ? supabase.from("login_requests").select("id", { count: "exact", head: true }).eq("status", "pending") : Promise.resolve({ count: null }),
  ]);
  const unread = (notifs ?? []).filter((n) => !n.read).length;

  const nav = (
    <>
      <NavLink href="/dashboard" icon="dashboard">Dashboard</NavLink>
      <NavLink href="/accounts" icon="accounts" count={accountCount ?? 0}>
        {p.seesAll ? "All accounts" : me.role === "sales" ? "Closed accounts" : "My accounts"}
      </NavLink>
      {p.create ? <NavLink href="/accounts/new" icon="plus">New account</NavLink> : null}
      {hasLoginsPage(me.role) ? (
        <NavLink href="/logins" icon="key" count={waitingRequests ? waitingRequests : undefined}>
          Logins
        </NavLink>
      ) : null}
      {p.reassign ? <NavLink href="/report-days" icon="calendar">Report days</NavLink> : null}
      {p.manageUsers ? (
        <>
          <div className="nav-label">Admin</div>
          <NavLink href="/team" icon="users">Team</NavLink>
          <NavLink href="/import" icon="upload">Import</NavLink>
          {me.role === "admin" ? <NavLink href="/notifications/send" icon="bell">Send notification</NavLink> : null}
          {me.role === "admin" ? <NavLink href="/reminders" icon="calendar">Reminders</NavLink> : null}
        </>
      ) : null}
      <div className="nav-label">You</div>
      <NavLink href="/settings" icon="settings">Settings</NavLink>
    </>
  );

  return (
    <AppShell
      nav={nav}
      me={{ name: me.name, email: loginName(me), role: me.role }}
      roleLabel={ROLES[me.role].label}
      signOut={signOut}
      search={{ placeholder: p.seesAll ? "Search all accounts" : "Search my accounts" }}
      topbarExtra={p.billing ? <MoneyToggle /> : null}
      notifications={notifs ?? []}
      unread={unread}
      markAllRead={markAllRead}
    >
      {children}
    </AppShell>
  );
}
