// Stands in for the server actions the double-submit harness imports: records each call and answers slowly,
// like a real save over a slow connection.
const w = window as unknown as { __calls: { name: string; fields: Record<string, string> }[] };
w.__calls = [];
const rec = (name: string, fd: unknown) => {
  const fields: Record<string, string> = {};
  if (fd instanceof FormData) fd.forEach((v, k) => (fields[k] = String(v)));
  w.__calls.push({ name, fields });
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function addNote(_accountId: string, fd: FormData) { rec("addNote", fd); await wait(800); }
export async function confirmSetup(_prev: unknown, fd: FormData) {
  rec("confirmSetup", fd);
  await wait(600);
  const n = w.__calls.filter((c) => c.name === "confirmSetup").length;
  return n >= 2 ? { error: "Too many wrong codes.", retryAt: new Date(Date.now() + 7 * 60000).toISOString() } : { error: "That code didn't match. Codes change every 30 seconds: type the newest one. If it keeps failing, set your phone's clock to automatic." };
}
export async function verifySignIn() { return null; }
export async function emailMeACode() {}
export async function signOut() {}
export default function Link({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
  return <a href={href} {...rest}>{children}</a>;
}
