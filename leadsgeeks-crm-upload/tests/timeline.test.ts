// The client Timeline (part 3E): every source once, newest first, private notes and billing never, paging.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTimeline, pageOf, groupByDay, areasFor, type Sources } from "../src/lib/timeline-core.ts";

const P = (name: string, role = "cs") => ({ name, role });
const src: Sources = {
  changes: [
    { id: 1, at: "2027-01-05T10:00:00Z", area: "Status", text: "Status changed", from_value: "Onboarding", to_value: "Active", by_p: P("Sara") },
    { id: 2, at: "2027-01-06T09:00:00Z", area: "Reports", text: "Report uploaded", from_value: "", to_value: "2026-12", by_p: P("Bilal", "backend") },
    { id: 3, at: "2027-01-06T09:00:00Z", area: "Details", text: "Phone changed", from_value: "1", to_value: "2", by_p: P("Sara") },
    { id: 4, at: "2027-01-07T09:00:00Z", area: "Logins", text: "Login added: WP", from_value: "", to_value: "Website", by_p: P("Bilal", "backend") },
    { id: 5, at: "2027-01-01T09:00:00Z", area: "Approval", text: "Approved", from_value: "", to_value: "", by_p: P("Ammar", "admin") },
  ],
  reports: [
    { id: "1", month: "2026-12-01", file_name: "dec.pdf", uploaded_at: "2027-01-06T09:00:01Z", uploader: P("Bilal", "backend") }, // also in change log
    { id: "0", month: "2025-06-01", file_name: "old.pdf", uploaded_at: "2025-07-03T09:00:00Z", uploader: P("Bilal", "backend") }, // before the log
  ],
  loggedReportMonths: new Set(["2026-12"]),
  notes: [
    { id: "n1", kind: "note", body: "Client prefers email", status: "open", is_private: false, created_at: "2027-01-04T12:00:00Z", done_at: null, author_p: P("Sara"), assignee_p: null },
    { id: "n2", kind: "note", body: "PRIVATE thoughts", status: "open", is_private: true, created_at: "2027-01-04T13:00:00Z", done_at: null, author_p: P("Sara"), assignee_p: null },
    { id: "n3", kind: "request", body: "Please fix the form", status: "done", is_private: false, created_at: "2027-01-03T12:00:00Z", done_at: "2027-01-04T08:00:00Z", author_p: P("Sara"), assignee_p: P("Bilal", "backend") },
  ],
  reveals: [{ id: 9, at: "2027-01-08T09:00:00Z", action: "revealed the password", item_key: null, login_id: "L1", user_p: P("Ammar", "admin") }],
  requests: [{ id: "q1", status: "ended", requested_at: "2027-01-08T08:00:00Z", decided_at: "2027-01-08T08:05:00Z", ended_at: "2027-01-08T08:30:00Z", ended_reason: "done", requester: P("Sara"), decider: P("Ammar", "admin") }],
  approval: { approval: "approved", approval_decided_at: "2027-01-01T09:00:00Z", decider: P("Ammar", "admin") },
  approvalLogged: true,
  loginName: () => "WP admin",
};

test("each event once, newest first; report uploads not doubled; old uploads kept", () => {
  const t = buildTimeline(src);
  const keys = t.map((i) => i.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(!keys.includes("r1"), "report upload also in the change log shows once");
  assert.ok(keys.includes("r0"), "an upload from before the change log still shows");
  assert.ok(!keys.includes("approval"), "approval recorded in the change log shows once");
  assert.equal(t.filter((i) => i.text === "Approved").length, 1);
  for (let i = 1; i < t.length; i++) assert.ok(t[i - 1]!.at >= t[i]!.at);
  // old and new values kept, as the change log tab showed them
  const status = t.find((i) => i.key === "c1")!;
  assert.deepEqual([status.from, status.to], ["Onboarding", "Active"]);
  // password request: asked, approved, ended, and never its reason
  assert.deepEqual(t.filter((i) => i.key.startsWith("q")).map((i) => i.text), ["Password access ended", "Password request approved", "Asked for the passwords"]);
  assert.equal(t.find((i) => i.key === "v9")!.to, "WP admin");
});

test("approval shows from the client row only when the change log has none", () => {
  const t = buildTimeline({ ...src, changes: [], approvalLogged: false });
  assert.equal(t.filter((i) => i.text === "Approved").length, 1);
});

test("private notes never appear, for anyone; no billing source exists", () => {
  const t = buildTimeline(src);
  const all = JSON.stringify(t);
  assert.ok(!all.includes("PRIVATE"));
  assert.ok(!/\$\d|mrr|amount|payment/i.test(all));
  assert.deepEqual(t.filter((i) => i.group === "notes").map((i) => i.text), ["Note added", "Request marked done", "Request sent to Bilal"]);
});

test("filters", () => {
  const t = buildTimeline(src);
  assert.deepEqual(pageOf(t, "team", null, 50).items, []);
  assert.deepEqual(pageOf(t, "reports", null, 50).items.map((i) => i.key), ["c2", "r0"]);
  assert.ok(pageOf(t, "access", null, 50).items.every((i) => i.group === "access"));
  assert.deepEqual(areasFor("account"), ["Details", "Contacts", "Status", "Approval", "Account"]);
  assert.equal(areasFor("all"), null);
});

test("paging: no gaps or repeats when several events share a time", () => {
  const many = buildTimeline({ changes: Array.from({ length: 7 }, (_, i) => ({ id: i, at: i < 5 ? "2027-01-02T00:00:00Z" : `2027-01-0${i - 4}T00:00:00Z`, area: "Details", text: `x${i}`, from_value: "", to_value: "", by_p: null })) });
  const seen: string[] = [];
  let cursor = null as ReturnType<typeof pageOf>["next"];
  for (let n = 0; n < 10; n++) {
    const p = pageOf(many, "all", cursor, 2);
    seen.push(...p.items.map((i) => i.key));
    cursor = p.next;
    if (!cursor) break;
  }
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen).size, 7);
});

test("grouped by day", () => {
  const g = groupByDay(buildTimeline(src), (iso) => iso.slice(0, 10));
  assert.equal(g[0]!.day, "2027-01-08");
  assert.ok(g.every((d) => d.items.every((i) => i.at.startsWith(d.day))));
});
