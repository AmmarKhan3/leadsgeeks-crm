// Regression test, in a real browser, for the New account wizard: Continue must only ever move one step, and the
// account is created only by "Create account" on step 3 (bug: Continue on step 2 created the account at once).
// Bundles the real form with esbuild and drives it with Playwright. Skips when Playwright is not installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Playwright is not a project dependency (it is preinstalled where these tests run), so only the bits used are typed here.
type Locator = { click(): Promise<void>; dblclick(): Promise<void>; isVisible(): Promise<boolean>; isEnabled(): Promise<boolean>; first(): Locator };
type Route = { fulfill(r: { contentType: string; body: string }): Promise<void> };
type Page = {
  route(url: string, handler: (r: Route) => unknown): Promise<void>;
  goto(url: string): Promise<unknown>;
  fill(sel: string, v: string): Promise<void>;
  press(sel: string, key: string): Promise<void>;
  selectOption(sel: string, v: string | { index: number }): Promise<unknown>;
  locator(sel: string, o?: { hasText: string }): Locator;
  getByRole(role: string, o: { name: string }): Locator;
  evaluate<T>(fn: () => T): Promise<T>;
  waitForFunction(fn: () => unknown): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  close(): Promise<void>;
};
type BrowserType = { launch(): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }> };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
type Call = { name: string; fields: Record<string, string> };
declare global {
  interface Window {
    __calls: Call[];
  }
}
let chromium: BrowserType | null = null;
try {
  chromium = (require("playwright") as { chromium: BrowserType }).chromium;
} catch {
  chromium = null;
}

async function bundle(): Promise<string> {
  const esbuild = await import("esbuild");
  const stub = path.join(root, "tests/wizard/stub-actions.tsx");
  const out = await esbuild.build({
    entryPoints: [path.join(root, "tests/wizard/harness.tsx")],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
    logLevel: "silent",
    plugins: [
      {
        name: "stubs",
        setup(b) {
          // server actions, the Supabase browser client and next/link are replaced; "@/..." maps to src/
          b.onResolve({ filter: /(^|\/)actions$|^@\/lib\/supabase\/client$|^next\/link$/ }, () => ({ path: stub }));
          b.onResolve({ filter: /^@\// }, async (a) => b.resolve("./" + a.path.slice(2), { resolveDir: path.join(root, "src"), kind: a.kind }));
          b.onResolve({ filter: /^server-only$/ }, () => ({ path: stub }));
        },
      },
    ],
  });
  return out.outputFiles[0]!.text;
}

const ROLES = ["admin", "lead", "cs"] as const;

test("New account wizard: Continue never creates the account; only Create account on step 3 does", { skip: !chromium && "Playwright not installed" }, async () => {
  const js = await bundle();
  const browser = await chromium!.launch();
  try {
    for (const role of ROLES) {
      const page = await browser.newPage();
      await page.route("http://wizard.test/**", (r: Route) =>
        r.fulfill({ contentType: "text/html", body: `<!doctype html><div id="root"></div><script>${js.replace(/<\/script/g, "<\\/script")}</script>` }),
      );
      const fresh = async () => {
        await page.goto(`http://wizard.test/?role=${role}`);
        await page.fill("#w-business", "Test Roofing");
        await page.selectOption("#w-industry", { index: 1 });
        await page.fill("#w-city", "Austin");
        await page.selectOption("#w-state", { index: 1 });
        await page.fill("#w-contact_name", "Pat Owner");
      };
      const calls = () => page.evaluate(() => window.__calls.filter((c) => c.name === "createAccount").length);
      const continueBtn = page.getByRole("button", { name: "Continue" });
      const step3Visible = () => page.locator("#w-lead").isVisible();

      // 0. Continue with a required field empty stays on step 1
      await fresh();
      await page.fill("#w-city", "");
      await continueBtn.click();
      assert.ok(await page.locator("#w-business").isVisible(), `${role}: Continue skipped an empty required field`);

      // 1. Continue, Continue: lands on step 3 with nothing created
      await fresh();
      await continueBtn.click();
      await continueBtn.click();
      await page.waitForTimeout(300);
      assert.equal(await calls(), 0, `${role}: Continue on step 2 created the account`);
      assert.ok(await step3Visible(), `${role}: step 3 not shown`);
      assert.ok(await page.getByRole("button", { name: "Create account" }).isEnabled(), `${role}: Create account is busy`);

      // 2. Enter in a field on step 1 and on step 2 creates nothing
      await fresh();
      await page.press("#w-business", "Enter");
      await continueBtn.click();
      assert.equal(await calls(), 0, `${role}: Enter on step 1 created the account`);
      await page.locator("button.ckbtn", { hasText: "Other" }).click();
      await page.fill('input[name="service_other"]', "Yelp Ads");
      await page.press('input[name="service_other"]', "Enter");
      await page.waitForTimeout(300);
      assert.equal(await calls(), 0, `${role}: Enter on step 2 created the account`);
      assert.ok(!(await step3Visible()), `${role}: Enter on step 2 jumped to step 3`);

      // 3. double-click on Continue at step 2 does not create it
      await fresh();
      await continueBtn.click();
      await continueBtn.dblclick();
      await page.waitForTimeout(300);
      assert.equal(await calls(), 0, `${role}: double-click on Continue created the account`);

      // 4. Create account on step 3 creates it exactly once (cs must pick a team lead first)
      await page.waitForTimeout(700);
      if (role === "cs") {
        await page.getByRole("button", { name: "Create account" }).click();
        await page.waitForTimeout(300);
        assert.equal(await calls(), 0, "cs: created without the required team lead");
        await page.selectOption("#w-lead", "u-lead");
      }
      await page.getByRole("button", { name: "Create account" }).click();
      await page.waitForFunction(() => window.__calls.some((c) => c.name === "createAccount"));
      await page.waitForTimeout(300);
      assert.equal(await calls(), 1, `${role}: Create account did not create exactly one account`);
      const sent = await page.evaluate(() => window.__calls.find((c) => c.name === "createAccount")!.fields);
      assert.equal(sent.business, "Test Roofing");
      assert.equal(sent.contact_name, "Pat Owner");
      if (role !== "admin") assert.equal(sent.needs_approval, "1");
      if (role !== "admin") assert.equal(sent.lead_id, "u-lead");
      await page.close();
    }

    // Canada: the country choice swaps the state list for provinces and ZIP for postal code, and is sent with the account
    const page = await browser.newPage();
    await page.route("http://wizard.test/**", (r: Route) =>
      r.fulfill({ contentType: "text/html", body: `<!doctype html><div id="root"></div><script>${js.replace(/<\/script/g, "<\\/script")}</script>` }),
    );
    await page.goto("http://wizard.test/?role=admin");
    await page.fill("#w-business", "Aurora Plumbing");
    await page.selectOption("#w-industry", { index: 1 });
    await page.fill("#w-city", "Aurora");
    await page.selectOption("#w-state", "CO");
    await page.selectOption("#w-country", "CA");
    assert.equal(await page.evaluate(() => (document.getElementById("w-state") as HTMLSelectElement).value), "", "state not cleared when the country changed");
    assert.equal(await page.evaluate(() => document.querySelector('label[for="w-zip"]')?.textContent), "Postal code");
    assert.equal(await page.evaluate(() => document.querySelector('label[for="w-state"]')?.textContent), "Province");
    assert.equal(await page.evaluate(() => [...(document.getElementById("w-state") as HTMLSelectElement).options].some((o) => o.value === "CO")), false);
    await page.selectOption("#w-state", "ON");
    await page.fill("#w-contact_name", "Pat Owner");
    await page.fill("#w-zip", "80203");
    await page.getByRole("button", { name: "Continue" }).click();
    assert.ok(await page.locator("#w-business").isVisible(), "a US ZIP was accepted as a Canadian postal code");
    await page.fill("#w-zip", "l4g 1a1");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForTimeout(700);
    await page.getByRole("button", { name: "Create account" }).click();
    await page.waitForFunction(() => window.__calls.some((c) => c.name === "createAccount"));
    const sent = await page.evaluate(() => window.__calls.find((c) => c.name === "createAccount")!.fields);
    assert.equal(sent.country, "CA");
    assert.equal(sent.state, "ON");
    assert.equal(sent.zip, "l4g 1a1"); // the server stores it as L4G 1A1 (tests/address.test.ts)
    await page.close();
  } finally {
    await browser.close();
  }
});
