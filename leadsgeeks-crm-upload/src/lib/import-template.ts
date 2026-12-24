// The client import spreadsheet, defined once. The /import/template download and the importer both read
// these lists, so the template can never drift from the app.
import {
  BILLING_METHODS, CHECKLIST_GROUPS, INDUSTRIES, PLATFORMS, SERVICES, SETUP_KEYS, STATUSES, serviceLabel,
} from "@/lib/constants";
import { CA_PROVINCES, COUNTRIES, US_STATES } from "@/lib/address";

export const OWNER_CHOICES = ["LeadsGeeks", "Client", "Another agency"];
export const ACCESS_CHOICES = ["Have it", "Set up", "Requested", "Pending", "Denied", "Removed", "Not needed"];

// checklist item -> spreadsheet column header (older headers kept so filled-in sheets still import)
const ACCESS_HEADERS: Record<string, string> = {
  cms: "Access: Website / CMS login", hosting: "Access: Hosting panel", domain: "Access: Domain registrar / DNS",
  gbp: "Access: Google Business Profile", ga: "Access: Google Analytics", gsc: "Access: Search Console",
  fb: "Access: Facebook / Instagram", linkedin: "Access: LinkedIn", yelp: "Access: Yelp", gads: "Access: Google Ads",
  mads: "Access: Meta Ads", lsa: "Access: Local Services Ads", ghl: "Access: GHL sub-account created", chatbot: "Access: AI chat bot",
};
export const ACCESS_COLS: [string, string][] = CHECKLIST_GROUPS.flatMap((g) =>
  g.items.map((i): [string, string] => [ACCESS_HEADERS[i.key] ?? `Access: ${g.label} · ${i.label}`, i.key]),
);

export type TemplateColumn = { header: string; hint: string; example: string; list?: string[]; width?: number };

export function templateColumns(teamNames: string[] = []): TemplateColumn[] {
  const team = teamNames.length ? teamNames : undefined;
  return [
    { header: "Business name *", hint: "Exactly as the client trades", example: "EXAMPLE Summit Peak Roofing (delete this row)", width: 34 },
    { header: "Industry *", hint: "Pick from the list", example: "Roofing", list: INDUSTRIES, width: 30 },
    { header: "Status *", hint: "Pick from the list", example: "Active", list: [...STATUSES] },
    { header: "Business phone *", hint: "(555) 555-5555", example: "(303) 555-0142" },
    { header: "Business email", hint: "", example: "office@summitpeak.com", width: 26 },
    { header: "Website", hint: "https://…", example: "https://summitpeakroofing.com", width: 30 },
    { header: "Google Business Profile link", hint: "Maps or business.google.com link", example: "", width: 30 },
    { header: "Street address", hint: "", example: "113 Oak Ave", width: 22 },
    { header: "City *", hint: "", example: "Denver" },
    { header: "State *", hint: "State or province code (CO, ON, AB…)", example: "CO", list: [...US_STATES, ...CA_PROVINCES].map(([c]) => c) },
    { header: "ZIP *", hint: "US 12345 or Canada A1A 1A1", example: "80203" },
    { header: "Country", hint: "Blank = United States, or Canada", example: "United States", list: COUNTRIES.map(([, n]) => n) },
    { header: "Client since (date) *", hint: "YYYY-MM-DD", example: "2025-03-01" },
    { header: "Services (comma separated) *", hint: SERVICES.map(serviceLabel).join(", "), example: "Local SEO, GBP, Website", width: 40 },
    { header: "Platform *", hint: "Pick from the list", example: "WordPress", list: PLATFORMS, width: 22 },
    { header: "Website built by *", hint: "Pick from the list", example: "LeadsGeeks", list: OWNER_CHOICES },
    { header: "Website hosted by *", hint: "Pick from the list", example: "LeadsGeeks", list: OWNER_CHOICES },
    { header: "Domain held by *", hint: "Pick from the list", example: "Client", list: OWNER_CHOICES },
    { header: "Agency / registrar name (if third party)", hint: "Only when one of the three above is Another agency", example: "", width: 26 },
    { header: "CS owner *", hint: "Team member's name as on the Team page", example: "", list: team, width: 22 },
    { header: "Team lead *", hint: "Team member's name", example: "", list: team, width: 22 },
    { header: "Sales rep", hint: "Team member's name", example: "", list: team, width: 22 },
    ...["SEO", "GBP", "Ads", "Website", "GHL"].map((sp) => ({ header: `Backend: ${sp}${sp === "SEO" ? " *" : ""}`, hint: "Team member's name", example: "", list: team, width: 20 })),
    { header: "Primary contact name *", hint: "", example: "Mike Harland", width: 22 },
    { header: "Primary contact title", hint: "", example: "Owner" },
    { header: "Primary contact phone", hint: "", example: "(303) 555-0199" },
    { header: "Primary contact email", hint: "", example: "mike@summitpeak.com", width: 24 },
    { header: "Second contact (name, title, phone, email)", hint: "Comma separated", example: "", width: 34 },
    { header: "Monthly charge ($) *", hint: "Number only", example: "1800" },
    { header: "Billing day (1-28) *", hint: "Day of the month", example: "1" },
    { header: "Billing method *", hint: "Pick from the list", example: "Card", list: BILLING_METHODS },
    ...ACCESS_COLS.map(([h, key]) => ({
      header: h,
      hint: SETUP_KEYS.includes(key) ? "Set up / Pending / Not needed… (blank = worked out from services)" : "Have it / Requested / Pending… (blank = worked out from services)",
      example: "",
      list: ACCESS_CHOICES,
      width: 24,
    })),
    { header: "Notes for the import", hint: "Becomes a note on the account", example: "Delete this row before importing", width: 30 },
  ];
}
