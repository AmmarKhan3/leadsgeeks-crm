import { test } from "node:test";
import assert from "node:assert/strict";
import { isBeforeTwoStep, isCronPath, isPublicPath } from "../src/lib/public-paths.ts";

// the middleware reads the path only (request.nextUrl.pathname): "/login?next=/logins" reaches it as "/login"
const pathOf = (url: string) => new URL(url, "https://crm.example.test").pathname;

test("the sign-in page and anything under it stay public", () => {
  for (const u of ["/login", "/login?next=%2Flogins", "/login?error=link_invalid", "/login?sent=1", "/login/", "/login/anything"]) {
    assert.equal(isPublicPath(pathOf(u)), true, u);
  }
});

test("the Logins pages are not public", () => {
  for (const u of ["/logins", "/logins/", "/logins/upload", "/logins?tab=missing", "/logins?tab=requests", "/logins?q=x", "/loginsupload", "/login-x", "/login.json"]) {
    assert.equal(isPublicPath(pathOf(u)), false, u);
  }
});

test("email links and the new-password page stay public", () => {
  for (const u of ["/auth/callback?code=abc", "/auth/confirm?token_hash=x&type=recovery", "/auth/recover", "/reset-password", "/reset-password/"]) {
    assert.equal(isPublicPath(pathOf(u)), true, u);
  }
  for (const u of ["/authors", "/auth-x", "/reset-passwords", "/reset-password-x"]) assert.equal(isPublicPath(pathOf(u)), false, u);
});

test("the scheduled jobs stay outside the sign-in check", () => {
  assert.equal(isCronPath("/api/cron/reminders"), true);
  assert.equal(isCronPath("/api/cron/overdue-payments"), true);
  assert.equal(isCronPath("/api/cron"), false);
  assert.equal(isCronPath("/api/cronjob"), false);
});

test("only the two-step screens and the deactivated notice skip the two-step check", () => {
  for (const u of ["/mfa", "/mfa?next=%2Flogins", "/mfa/setup", "/mfa/setup?next=/settings", "/deactivated"]) assert.equal(isBeforeTwoStep(pathOf(u)), true, u);
  for (const u of ["/mfax", "/mfa-setup", "/deactivated/x", "/deactivatedx", "/logins", "/dashboard"]) assert.equal(isBeforeTwoStep(pathOf(u)), false, u);
});

test("no app page is treated as public", () => {
  for (const u of ["/", "/dashboard", "/accounts", "/import", "/notifications", "/reminders", "/report-days", "/requests", "/settings", "/team", "/logins"]) {
    assert.equal(isPublicPath(u) || isBeforeTwoStep(u) || isCronPath(u), false, u);
  }
});
