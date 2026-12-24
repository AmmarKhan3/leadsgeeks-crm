// Shared lists for the LeadsGeeks CRM. Mirrors the approved prototype.

export const ROLES = {
  admin: { label: "Admin", short: "Admin" },
  lead: { label: "Team Lead", short: "Lead" },
  cs: { label: "Customer Success", short: "CS" },
  backend: { label: "Backend", short: "Backend" },
  sales: { label: "Sales", short: "Sales" },
} as const;
export type Role = keyof typeof ROLES;

export const INDUSTRY_GROUPS = [
  {
    label: "Home services",
    items: [
      "HVAC", "Plumbing & drain services", "Electrical contractors", "Handyman & small home repair",
      "Residential & commercial painting", "Carpet, upholstery & floor cleaning", "Junk removal", "Locksmith",
      "Garage door services", "Chimney & fireplace services", "Home & residential cleaning", "Pest control",
      "Flooring installation",
    ],
  },
  {
    label: "Outdoor & exterior",
    items: [
      "Landscaping & lawn care", "Roofing", "Tree service & arborists", "Pressure washing, window & exterior cleaning",
      "Gutter services", "Fencing & decking", "Holiday & Christmas lighting", "Pool service & repair",
    ],
  },
  {
    label: "Auto & transportation",
    items: [
      "Towing & roadside assistance", "Local moving", "Auto detailing & car wash", "Auto repair & body shops",
      "Auto glass repair & replacement", "Window tint, vehicle wrap & auto graphics",
      "Limousine, chauffeur & local transportation", "RV repair & service",
    ],
  },
  {
    label: "Commercial & construction",
    items: ["Specialty general contractors & remodelers", "Commercial janitorial & recurring cleaning", "Concrete & paving"],
  },
  { label: "Other", items: ["Other (specify)"] },
];
export const INDUSTRIES = INDUSTRY_GROUPS.flatMap((g) => g.items);

// state/province lists live with the rest of the address rules
export { US_STATES, CA_PROVINCES } from "./address.ts";

export const SERVICES = [
  "Local SEO", "GBP", "AI Search (GEO)", "LSA", "Google Ads", "Meta Ads", "Website", "GHL Automation", "n8n Automation", "AI Chat bot",
  "AI Receptionist", "Reputation",
];
// The stored service value stays "AI Chat bot" (imports, filters and checklist needs match it exactly); people see "AI chatbot".
export const CHATBOT_SERVICE = "AI Chat bot";
const SERVICE_LABELS: Record<string, string> = { [CHATBOT_SERVICE]: "AI chatbot" };
export const serviceLabel = (s: string) => SERVICE_LABELS[s] ?? s;
/** A typed service name as stored: "AI chatbot" in any case is the stored "AI Chat bot"; anything else is kept as typed. */
export const normalizeService = (s: string) => SERVICES.find((x) => x.toLowerCase() === s.toLowerCase() || serviceLabel(x).toLowerCase() === s.toLowerCase()) ?? s;

// "LeadsGeeks CMS" is our own headless CMS for AI-generated client sites
export const CMS_PLATFORM = "LeadsGeeks CMS";
export const PLATFORMS = [
  CMS_PLATFORM, "WordPress", "GoHighLevel", "Wix", "Squarespace", "Shopify", "Webflow", "Duda", "GoDaddy Website Builder", "Weebly",
  "Custom / HTML", "No website yet", "Other",
];

export const SITE_OWNERS = [
  ["us", "LeadsGeeks"],
  ["client", "Client"],
  ["agency", "Other"],
] as const;
export type SiteOwner = (typeof SITE_OWNERS)[number][0];

export const STATUSES = ["Signed", "Onboarding", "Active", "On hold", "Past due", "Churned"] as const;
export type AccountStatus = (typeof STATUSES)[number];
export const STATUS_HELP: Record<AccountStatus, string> = {
  Signed: "Sale closed, kickoff pending",
  Onboarding: "Collecting access, first setup",
  Active: "Running, billed monthly",
  "On hold": "Paused by client, not billed",
  "Past due": "Active, payment overdue",
  Churned: "Cancelled",
};
export const STATUS_TONE: Record<AccountStatus, string> = {
  Signed: "muted", Onboarding: "info", Active: "ok", "On hold": "warn", "Past due": "bad", Churned: "bad",
};
export const BILLABLE_STATUSES: AccountStatus[] = ["Active", "Past due"];

export const BILLING_METHODS = ["Card", "ACH", "Stripe", "PayPal", "Invoice", "GHL Payments"];
export const BACKEND_SPECIALTIES = ["SEO", "GBP", "Ads", "Website", "GHL"] as const;
export type Specialty = (typeof BACKEND_SPECIALTIES)[number];

// ---------- access checklist ----------
export const CHECK_STATUS = {
  have: { label: "Have it", tone: "ok", help: "We have working access" },
  requested: { label: "Requested", tone: "warn", help: "Asked the client, waiting on them" },
  pending: { label: "Pending", tone: "info", help: "Not requested from the client yet" },
  denied: { label: "Denied", tone: "bad", help: "Client refused to share it" },
  removed: { label: "Removed", tone: "muted", help: "We had it, access was taken away" },
  none: { label: "Not needed", tone: "muted", help: "Not relevant for this client" },
} as const;
export type CheckStatus = keyof typeof CHECK_STATUS;
export const CHECK_ORDER: CheckStatus[] = ["have", "requested", "pending", "denied", "removed", "none"];

// items we set up ourselves rather than access we collect
export const SETUP_KEYS = ["ghl", "ghlauto", "n8n", "chatbot", "chatbotghl", "recept", "fwd", "cal", "cmssite", "cmsdomain"];
export const SETUP_HELP: Record<CheckStatus, string> = {
  have: "Set up and working",
  requested: "Client asked for it, not set up yet",
  pending: "Not started yet",
  denied: "Client does not want it",
  removed: "Was set up, since taken down",
  none: "Not relevant for this client",
};
export const checkLabel = (key: string, st: CheckStatus) =>
  key === "chatbot" ? CHATBOT_STATES[chatbotState(st)].label : SETUP_KEYS.includes(key) && st === "have" ? "Set up" : CHECK_STATUS[st].label;
export const checkHelp = (key: string, st: CheckStatus) =>
  key === "chatbot" ? CHATBOT_STATES[chatbotState(st)].help : SETUP_KEYS.includes(key) ? SETUP_HELP[st] : CHECK_STATUS[st].help;

// What counts toward access. Items we set up ourselves (SETUP_KEYS, the AI chatbot among them) are not access we
// collect from the client: they count only once set up ("have"); one not started or asked for by the client does not
// lower the access figures, and a "requested" one means the client asked for it, never that we wait on the client.
/** Whether an item counts in "x of y accesses", the access percentage and the per-card x/y. */
export const countsAsAccess = (key: string, st: CheckStatus) => st !== "none" && (!SETUP_KEYS.includes(key) || st === "have");
/** Whether an item is access we asked the client for and are waiting on (access gaps, reminders, "waiting on the client"). */
export const waitingOnClient = (key: string, st: CheckStatus) => st === "requested" && !SETUP_KEYS.includes(key);
/** Whether an item marked "have" should have a saved login ("Logins not saved"). The chatbot items are installations, not logins. */
export const needsLogin = (key: string) => key !== "chatbot" && key !== "chatbotghl";

// The AI chatbot row: a three-way status kept in the existing checklist item "chatbot", with no data rewrite.
export const CHATBOT_STATES = {
  implemented: { label: "Implemented", help: "Live on the client's website" },
  requested: { label: "Requested", help: "The client asked for it; not live yet" },
  not_yet: { label: "Not yet", help: "Not set up for this client" },
} as const;
export type ChatbotState = keyof typeof CHATBOT_STATES;
export const CHATBOT_ORDER: ChatbotState[] = ["implemented", "requested", "not_yet"];
/** have = Implemented, requested = Requested, everything else (none, pending, denied, removed, no row) = Not yet. */
export const chatbotState = (st: CheckStatus | null | undefined): ChatbotState => (st === "have" ? "implemented" : st === "requested" ? "requested" : "not_yet");
/** What a choice is saved as: "Not yet" is "pending" when the client has the AI chatbot service, otherwise "none". */
export const chatbotStore = (choice: ChatbotState, services: string[]): CheckStatus =>
  choice === "implemented" ? "have" : choice === "requested" ? "requested" : services.includes(CHATBOT_SERVICE) ? "pending" : "none";
export const isChatbotState = (v: unknown): v is ChatbotState => typeof v === "string" && Object.hasOwn(CHATBOT_STATES, v);

export const CHECKLIST_GROUPS = [
  { key: "web", label: "Website & hosting", items: [
    { key: "cms", label: "Website / CMS login" },
    { key: "hosting", label: "Hosting panel" },
    { key: "domain", label: "Domain registrar / DNS" },
  ] },
  { key: "google", label: "Google", items: [
    { key: "gbp", label: "Google Business Profile" },
    { key: "ga", label: "Google Analytics" },
    { key: "gsc", label: "Search Console" },
  ] },
  { key: "social", label: "Social & ads", items: [
    { key: "fb", label: "Facebook / Instagram" },
    { key: "linkedin", label: "LinkedIn" },
    { key: "yelp", label: "Yelp" },
    { key: "gads", label: "Google Ads" },
    { key: "mads", label: "Meta Ads" },
    { key: "lsa", label: "Local Services Ads" },
  ] },
  { key: "automation", label: "AI automation", items: [
    { key: "chatbot", label: "AI chatbot" },
    { key: "ghl", label: "GHL sub-account created" },
    { key: "ghlauto", label: "GHL automations installed" },
    { key: "n8n", label: "n8n workflows installed" },
    { key: "chatbotghl", label: "Chatbot callbacks sent to GHL" },
  ] },
  { key: "recept", label: "AI receptionist", items: [
    { key: "recept", label: "Receptionist live on Retell" },
    { key: "fwd", label: "Client phone forwarding set up" },
    { key: "cal", label: "Calendar connected for bookings" },
  ] },
  { key: "cms", label: "LeadsGeeks CMS site", items: [
    { key: "cmssite", label: "Site published" },
    { key: "cmsdomain", label: "Domain pointed to site" },
  ] },
];
export const CHECKLIST_ITEMS = CHECKLIST_GROUPS.flatMap((g) => g.items.map((i) => ({ ...i, group: g.key })));
export const itemLabel = (key: string) => CHECKLIST_ITEMS.find((i) => i.key === key)?.label ?? key;

// which items a service needs ("*" = every account, "*site" = any account with a website,
// "*cms" = the site runs on the LeadsGeeks CMS)
export const ACCESS_NEEDS: Record<string, string[]> = {
  cms: ["*site"], hosting: ["*site"], domain: ["*site"], gbp: ["*"],
  ga: ["Local SEO", "AI Search (GEO)", "Website"], gsc: ["Local SEO", "AI Search (GEO)"],
  fb: ["Local SEO", "Reputation", "Meta Ads"], linkedin: [], yelp: ["Reputation", "Local SEO"],
  gads: ["Google Ads"], mads: ["Meta Ads"], lsa: ["LSA"],
  ghl: ["GHL Automation", "AI Chat bot"], ghlauto: ["GHL Automation"], n8n: ["n8n Automation"],
  chatbot: ["AI Chat bot"], chatbotghl: ["AI Chat bot"],
  recept: ["AI Receptionist"], fwd: ["AI Receptionist"], cal: ["AI Receptionist"],
  cmssite: ["*cms"], cmsdomain: ["*cms"],
};
export function neededItems(services: string[], platform: string) {
  const hasSite = platform !== "No website yet";
  const onCms = platform === CMS_PLATFORM;
  return CHECKLIST_ITEMS.filter((i) => {
    const n = ACCESS_NEEDS[i.key] ?? [];
    return n.includes("*") || (n.includes("*site") && hasSite) || (n.includes("*cms") && onCms) || n.some((s) => services.includes(s));
  });
}
export const isNeeded = (key: string, services: string[], platform: string) => neededItems(services, platform).some((i) => i.key === key);

// typical login page per item ({site} = the client's domain)
export const LOGIN_URLS: Record<string, string> = {
  cms: "https://{site}/wp-admin", hosting: "https://my.siteground.com/login", domain: "https://www.godaddy.com/sign-in",
  gbp: "https://business.google.com", ga: "https://analytics.google.com", gsc: "https://search.google.com/search-console",
  fb: "https://business.facebook.com", linkedin: "https://www.linkedin.com/login", yelp: "https://biz.yelp.com/login",
  gads: "https://ads.google.com", mads: "https://business.facebook.com/adsmanager", lsa: "https://ads.google.com/localservices",
  ghl: "https://app.gohighlevel.com", n8n: "https://app.n8n.cloud", recept: "https://dashboard.retellai.com", cmssite: "https://cms.leadsgeeks.ai",
};

export const CHANGE_AREAS = ["Details", "Contacts", "Status", "Access", "Logins", "Team", "Approval", "Reports", "Account"] as const;

/**
 * The access figures for one client's checklist rows, by the rules above: in hand of counted, waiting on the client,
 * not asked yet (pending access), denied, removed. Used by the checklist, the tab badge, the accounts list and the
 * Dashboard so they always agree.
 */
export function accessRollup(rows: { item_key: string; status: CheckStatus | string }[]) {
  const r = { have: 0, total: 0, requested: 0, pending: 0, denied: 0, removed: 0 };
  for (const { item_key: k, status } of rows) {
    const st = status as CheckStatus;
    if (!countsAsAccess(k, st)) continue;
    r.total++;
    if (st === "have") r.have++;
    else if (st === "requested") r.requested++;
    else if (st === "pending") r.pending++;
    else if (st === "denied") r.denied++;
    else if (st === "removed") r.removed++;
  }
  return r;
}
