// Stands in for every server action the wizard imports: records the call instead of creating anything.
const w = window as unknown as { __calls: { name: string; fields: Record<string, string> }[] };
w.__calls = [];
const record = (name: string) => async (fd?: unknown) => {
  const fields: Record<string, string> = {};
  if (fd instanceof FormData) fd.forEach((v, k) => (fields[k] = String(v)));
  w.__calls.push({ name, fields });
};
export const createAccount = record("createAccount");
export const reportUrl = record("reportUrl"), saveTeam = record("saveTeam"), saveBilling = record("saveBilling"), markPaid = record("markPaid");
export const addUpsell = record("addUpsell"), startReportUpload = record("startReportUpload"), finishReportUpload = record("finishReportUpload");
export const cancelReportUpload = record("cancelReportUpload"), deleteReport = record("deleteReport"), setReportDates = record("setReportDates");
export const createClient = () => ({});
export default function Link({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
  return <a href={href} {...rest}>{children}</a>;
}
