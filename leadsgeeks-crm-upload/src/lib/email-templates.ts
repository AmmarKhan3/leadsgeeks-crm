// Pure builders for the emails the app sends itself (through Resend). No imports, so tests/ can run them directly.
// Brand: ink #131313, accent #FF5F1F. Supabase's own emails (invite, reset, email change) are in supabase/templates.

export const ROLE_WORDS: Record<string, { title: string; can: string[] }> = {
  admin: {
    title: "Admin",
    can: [
      "See every account, its billing and its reports",
      "Approve or reject new accounts",
      "Assign the CS owner, team lead, backend team and sales rep",
      "Add and manage team members, and import clients",
      "Open stored client logins (every open is logged)",
    ],
  },
  lead: {
    title: "Team Lead",
    can: [
      "See every account and its reports (billing stays hidden)",
      "Create accounts (an admin approves them)",
      "Assign the CS owner and the backend team",
      "Edit account details and the access checklist, and add notes",
    ],
  },
  cs: {
    title: "Customer Success",
    can: [
      "Look after the accounts you own, including billing and payments",
      "Create new accounts (an admin approves them)",
      "Track client access on the checklist and open the client logins for your accounts",
      "Add notes and send requests to the backend team",
    ],
  },
  backend: {
    title: "Backend",
    can: [
      "Work on the accounts you're assigned to",
      "Update the access checklist and open the client logins for those accounts",
      "Upload each month's report",
      "Add notes and answer requests",
    ],
  },
  sales: {
    title: "Sales",
    can: ["See the accounts you're linked to", "Read their monthly reports"],
  },
};

const h = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The branded frame every CRM email uses: dark header bar with the name, white card, small footer. */
export function emailFrame(title: string, bodyHtml: string): string {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f4f4f2;font-family:Helvetica,Arial,sans-serif;color:#131313">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f2;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td style="background:#131313;padding:18px 28px;color:#f8f9fa;font-size:18px;font-weight:bold;letter-spacing:.2px">Leads<span style="color:#FF5F1F">Geeks</span> <span style="font-weight:normal;color:#b9b9b9;font-size:14px">CRM</span></td></tr>
<tr><td style="height:4px;background:#FF5F1F;line-height:4px;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#131313">${h(title)}</h1>
${bodyHtml}
</td></tr>
<tr><td style="padding:16px 28px;background:#fafafa;color:#777;font-size:12px;line-height:1.5">LeadsGeeks internal CRM · <a href="https://crm.leadsgeeks.ai" style="color:#777">crm.leadsgeeks.ai</a></td></tr>
</table></td></tr></table></body></html>`;
}

export const emailButton = (href: string, label: string) =>
  `<p style="margin:24px 0"><a href="${h(href)}" style="display:inline-block;background:#FF5F1F;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:6px">${h(label)}</a></p>`;

const P = 'style="margin:0 0 14px;font-size:15px;line-height:1.55"';

export function welcomeEmail(p: { name: string; role: string; appUrl: string; admins: string[] }) {
  const first = p.name.trim().split(/\s+/)[0] || "there";
  const role = ROLE_WORDS[p.role] ?? { title: p.role, can: [] };
  const url = p.appUrl.replace(/\/+$/, "");
  const help = p.admins.length ? p.admins.join(", ") : "an admin";
  const html = emailFrame(
    "Welcome to LeadsGeeks CRM",
    `<p ${P}>Hi ${h(first)}, you're all set: your password and two-step verification are in place.</p>
<p ${P}>Your role is <b>${h(role.title)}</b>. You can:</p>
<ul style="margin:0 0 14px;padding-left:20px;font-size:15px;line-height:1.6">${role.can.map((c) => `<li>${h(c)}</li>`).join("")}</ul>
<p ${P}>The CRM lives at <a href="${h(url)}" style="color:#FF5F1F">${h(url.replace(/^https?:\/\//, ""))}</a>. Bookmark it.</p>
${emailButton(url, "Open the CRM")}
<p ${P}><b>Keep your 8 backup codes safe</b> (in a password manager). They get you in if your phone is lost or reset. Each works once; you can make new ones under Settings.</p>
<p ${P}>Notifications (tags, requests, assignments, approvals, reports) show in the CRM's inbox and as private Slack messages from the CRM bot. Change which ones you get under Settings.</p>
<p ${P}>Questions or locked out? Ask ${h(help)}.</p>`,
  );
  const text = [
    `Hi ${first}, welcome to LeadsGeeks CRM. Your password and two-step verification are in place.`,
    ``,
    `Your role: ${role.title}. You can:`,
    ...role.can.map((c) => `- ${c}`),
    ``,
    `The CRM: ${url}`,
    ``,
    `Keep your 8 backup codes safe (in a password manager). They get you in if your phone is lost. Each works once; make new ones under Settings.`,
    ``,
    `Notifications show in the CRM's inbox and as private Slack messages from the CRM bot. Choose which under Settings.`,
    ``,
    `Questions or locked out? Ask ${help}.`,
  ].join("\n");
  return { subject: "Welcome to LeadsGeeks CRM", html, text };
}
