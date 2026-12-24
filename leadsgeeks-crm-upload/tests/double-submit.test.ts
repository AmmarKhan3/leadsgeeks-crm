// Regression tests, in a real browser, for double submits: a note saved 5 times in 5 seconds by repeated clicks,
// and two-step setup codes that failed because of spaces or a cut-short paste. Bundles the real components with
// esbuild and drives them with Playwright. Skips when Playwright is not installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

type Locator = { click(): Promise<void>; dblclick(): Promise<void>; isEnabled(): Promise<boolean>; textContent(): Promise<string | null>; inputValue(): Promise<string>; count(): Promise<number> };
type Route = { fulfill(r: { contentType: string; body: string }): Promise<void> };
type Page = {
  route(url: string, handler: (r: Route) => unknown): Promise<void>;
  goto(url: string): Promise<unknown>;
  fill(sel: string, v: string): Promise<void>;
  type(sel: string, v: string): Promise<void>;
  press(sel: string, key: string): Promise<void>;
  locator(sel: string, o?: { hasText: string }): Locator;
  getByRole(role: string, o: { name: string }): Locator;
  evaluate<T>(fn: () => T): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
};
type BrowserType = { launch(): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }> };
type Call = { name: string; fields: Record<string, string> };
declare global {
  interface Window {
    __calls: Call[];
  }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
let chromium: BrowserType | null = null;
try {
  chromium = (require("playwright") as { chromium: BrowserType }).chromium;
} catch {
  chromium = null;
}

async function bundle(): Promise<string> {
  const esbuild = await import("esbuild");
  const stub = path.join(root, "tests/guards/stub.tsx");
  const out = await esbuild.build({
    entryPoints: [path.join(root, "tests/guards/harness.tsx")],
    bundle: true, write: false, format: "iife", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"development"' },
    plugins: [{
      name: "stubs",
      setup(b) {
        b.onResolve({ filter: /(^|\/)actions$|^next\/link$|^server-only$/ }, () => ({ path: stub }));
        b.onResolve({ filter: /^@\// }, async (a) => b.resolve("./" + a.path.slice(2), { resolveDir: path.join(root, "src"), kind: a.kind }));
      },
    }],
  });
  return out.outputFiles[0]!.text;
}

const skip = !chromium && "Playwright not installed";

test("double submits: a note is sent once however often Post is clicked, and two-step codes ignore spaces", { skip }, async () => {
  const js = await bundle();
  const browser = await chromium!.launch();
  try {
    const page = await browser.newPage();
    await page.route("http://guards.test/**", (r: Route) =>
      r.fulfill({ contentType: "text/html", body: `<!doctype html><div id="root"></div><script>${js.replace(/<\/script/g, "<\\/script")}</script>` }),
    );
    const calls = (name: string) => page.evaluate(() => window.__calls).then((c) => c.filter((x) => x.name === name));

    // notes: click, click, double-click and Enter in a field while the first save is still running
    await page.goto("http://guards.test/?view=note");
    await page.fill("#body", "Website Feedback Collection, Pending");
    const post = page.locator("button.btn");
    await post.click();
    assert.equal(await post.isEnabled(), false, "Post stays clickable while saving");
    assert.equal(await post.textContent(), "Posting…");
    await post.click().catch(() => {});
    await post.dblclick().catch(() => {});
    await page.press("#due", "Enter");
    await page.waitForTimeout(1200);
    assert.equal((await calls("addNote")).length, 1, "the note was sent more than once");
    assert.equal(await post.isEnabled(), true, "Post did not come back after saving");
    assert.equal(await page.locator("#body").inputValue(), "", "the box was not cleared after saving");

    // two-step setup: spaces and a long paste still give the 6 digits; one submit per click burst
    await page.goto("http://guards.test/?view=setup");
    await page.type("#mfa-code", "123 456");
    assert.equal(await page.locator("#mfa-code").inputValue(), "123456");
    await page.fill("#mfa-code", "");
    await page.fill("#mfa-code", "12 34 56 78");
    await page.evaluate(() => document.getElementById("mfa-code")!.dispatchEvent(new Event("input", { bubbles: true })));
    assert.equal(await page.locator("#mfa-code").inputValue(), "123456");
    assert.equal(await page.getByRole("button", { name: "Copy key" }).count(), 1, "no Copy key button");
    const turnOn = page.getByRole("button", { name: "Turn on two-step verification" });
    await turnOn.dblclick();
    await page.waitForTimeout(900);
    const sent = await calls("confirmSetup");
    assert.equal(sent.length, 1, "setup code sent more than once");
    assert.equal(sent[0]!.fields.code, "123456");
    assert.equal(sent[0]!.fields.factorId, "f-1");
    const banner = await page.locator(".banner.bad").textContent();
    assert.match(banner ?? "", /Codes change every 30 seconds: type the newest one\. If it keeps failing, set your phone's clock to automatic\./);

    // locked out: the message says when to try again
    await page.fill("#mfa-code", "654321");
    await page.getByRole("button", { name: "Turn on two-step verification" }).click();
    await page.waitForTimeout(900);
    assert.match((await page.locator(".banner.bad").textContent()) ?? "", /Too many wrong codes\. Try again after \d{1,2}:\d{2}/);
  } finally {
    await browser.close();
  }
});
