// Dashboard "Needs attention": the count for each kind is the list it opens, and billing never reaches others.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ATTENTION_KINDS, BILLING_KINDS, attentionRows, filterKind, isAttentionKind, kindAllowed, matches, type AttentionAccount, type AttentionExtras, type AttentionViewer } from "../src/lib/attention-core.ts";

const acct = (id: string, o: Partial<AttentionAccount> = {}): AttentionAccount => ({ id, status: "Active", approval: "approved", lead_id: "lead1", phone: "555", email: "a@b.c", website: "x.example", backend: [{}], ...o });
const ex = (o: Partial<AttentionExtras> = {}): AttentionExtras => ({ access: { requested: 0 }, missingReport: false, pay: { state: "na" }, ...o });
const viewer = (o: Partial<AttentionViewer> = {}): AttentionViewer => ({ id: "me", billing: false, reassign: false, manageUsers: false, loginsMissing: new Set(), ...o });

const rows = [
  acct("late"), acct("over"), acct("due"), acct("gap"), acct("onb", { status: "Onboarding" }), acct("pend", { approval: "pending" }),
  acct("rej", { approval: "rejected", website: null }), acct("nobe", { backend: [] }), acct("nobe-other", { backend: [], lead_id: "lead2" }),
  acct("noweb", { website: " " }), acct("nophone", { phone: null }), acct("churn", { status: "Churned", website: null, phone: null }), acct("login"),
];
const extras = new Map<string, AttentionExtras>([
  ["late", ex({ missingReport: true })], ["over", ex({ pay: { state: "overdue", days: 3 } })], ["due", ex({ pay: { state: "due", days: 7 } })],
  ["gap", ex({ access: { requested: 2 } })], ["pend", ex({ missingReport: true, access: { requested: 1 } })],
]);

test("each kind picks exactly its clients", () => {
  const v = viewer({ billing: true, loginsMissing: new Set(["login"]) });
  const ids = (k: Parameters<typeof filterKind>[0]) => filterKind(k, rows, extras, v).map((a) => a.id);
  assert.deepEqual(ids("reports_late"), ["late"]); // the pending one is not live, so it does not count
  assert.deepEqual(ids("payments_overdue"), ["over"]);
  assert.deepEqual(ids("payments_due_week"), ["due"]);
  assert.deepEqual(ids("access_requested"), ["gap"]);
  assert.deepEqual(ids("onboarding"), ["onb"]);
  assert.deepEqual(ids("awaiting_approval"), ["pend"]);
  assert.deepEqual(ids("rejected"), ["rej"]);
  assert.deepEqual(ids("no_backend"), ["nobe", "nobe-other"]);
  assert.deepEqual(ids("no_website"), ["noweb"]); // rejected and churned clients are left out
  assert.deepEqual(ids("contact_incomplete"), ["nophone"]);
  assert.deepEqual(ids("logins_missing"), ["login"]);
  assert.deepEqual(ids("requests_for_me"), []);
});

test("a team lead sees only the accounts handed to them without a backend team; admins see all", () => {
  assert.deepEqual(filterKind("no_backend", rows, extras, viewer({ id: "lead1", reassign: true })).map((a) => a.id), ["nobe"]);
  assert.deepEqual(filterKind("no_backend", rows, extras, viewer({ id: "adm", reassign: true, manageUsers: true })).map((a) => a.id), ["nobe", "nobe-other"]);
});

test("the dashboard count equals the rows of the list it opens, for every kind", () => {
  for (const v of [viewer(), viewer({ billing: true }), viewer({ id: "lead1", reassign: true }), viewer({ reassign: true, manageUsers: true, billing: true, loginsMissing: new Set(["login", "late"]) })]) {
    const shown = attentionRows(rows, extras, v, 4, "November 2026");
    for (const r of shown) {
      if (r.kind === "requests_for_me") { assert.equal(r.count, 4); assert.equal(r.href, "/requests"); continue; }
      assert.equal(r.count, filterKind(r.kind, rows, extras, v).length, r.kind);
      assert.equal(r.href, `/accounts?need=${r.kind}`);
    }
  }
});

test("billing kinds never reach people without billing, even typed into the address", () => {
  const v = viewer();
  for (const k of BILLING_KINDS) {
    assert.equal(kindAllowed(k, v), false);
    assert.equal(rows.some((a) => matches(k, a, extras.get(a.id), v)), false);
  }
  assert.equal(attentionRows(rows, extras, v, 0, "").some((r) => BILLING_KINDS.includes(r.kind)), false);
  assert.equal(isAttentionKind("payments_overdue"), true);
  assert.equal(isAttentionKind("anything"), false);
});

test("late reports come first, only late reports and overdue payments are red, empty kinds are left out", () => {
  const shown = attentionRows(rows, extras, viewer({ billing: true }), 0, "");
  assert.equal(shown[0].kind, "reports_late");
  assert.deepEqual(shown.filter((r) => r.tone === "bad").map((r) => r.kind), ["reports_late", "payments_overdue"]);
  assert.equal(shown.some((r) => r.kind === "requests_for_me" || r.kind === "logins_missing"), false);
  assert.deepEqual(attentionRows([acct("ok")], new Map(), viewer({ billing: true }), 0, ""), []);
  assert.equal(ATTENTION_KINDS.length, 12);
});
