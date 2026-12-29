// Editing notes: who an edit tells (only people newly tagged, never anyone already told about the note), with the
// same rule for the edit box and the server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toldBefore, newlyTagged, planEditNotices, readTags, type TagPerson } from "../src/lib/mentions-core.ts";

const P = (id: string, name: string, role: string, extra: Partial<TagPerson> = {}): TagPerson => ({ id, name, role, username: null, active: true, canSee: true, ...extra });
const me = P("me", "Cara Owner", "cs");
const be = P("be", "Bilal Backend", "backend");
const lead = P("lead", "Lina Lead", "lead");
const ann = P("ann", "Ann Admin", "admin");
const zed = P("zed", "Zed Other", "cs", { canSee: false });
const old = P("old", "Olga Gone", "cs", { active: false });
const people = [me, be, lead, ann, zed, old];
const plan = (body: string, told: Set<string>, extra: { kind?: "note" | "request"; isPrivate?: boolean } = {}) =>
  planEditNotices({ me, accountId: "acc", business: "Bluebird", kind: extra.kind ?? "note", isPrivate: extra.isPrivate ?? false, tags: readTags(body, people, me.id), told });

test("a new tag is told; an unchanged tag is not", () => {
  const told = toldBefore({ authorId: me.id, kind: "note", assignee: null, lead: null, earlier: ["Hi @Ann Admin"], people });
  assert.deepEqual(plan("Hi @Ann Admin", told), []);
  const n = plan("Hi @Ann Admin and @Lina Lead", told);
  assert.deepEqual(n.map((x) => x.user_id), ["lead"]);
  assert.equal(n[0].type, "mention");
  assert.match(n[0].text, /Cara Owner mentioned you in a note on Bluebird \(edited\)/);
  assert.doesNotMatch(n[0].text, /Hi/, "never the text");
});

test("a tag removed and later put back tells nobody", () => {
  // posted with @Ann, edited to drop her (version 1 holds the posted text), now put back
  const told = toldBefore({ authorId: me.id, kind: "note", assignee: null, lead: null, earlier: ["Hi @Ann Admin", "Hi"], people });
  assert.deepEqual(plan("Hi @Ann Admin again", told), []);
});

test("a request's assignee, and the team lead under the backend rule, are already told", () => {
  const told = toldBefore({ authorId: me.id, kind: "request", assignee: be, lead, earlier: ["Please fix the form"], people });
  assert.deepEqual(plan("Please fix the form @Bilal Backend @Lina Lead", told, { kind: "request" }), []);
  // the lead is not counted when the assignee is not a backend person
  const told2 = toldBefore({ authorId: me.id, kind: "request", assignee: ann, lead, earlier: ["x"], people });
  assert.deepEqual(plan("x @Lina Lead", told2, { kind: "request" }).map((n) => n.user_id), ["lead"]);
  assert.match(plan("x @Lina Lead", told2, { kind: "request" })[0].text, /in a request/);
});

test("yourself, the deactivated and people who cannot open the client are never told", () => {
  const told = toldBefore({ authorId: me.id, kind: "note", assignee: null, lead: null, earlier: ["x"], people });
  assert.deepEqual(plan("x @Cara Owner @Zed Other @Olga Gone", told), []);
});

test("private notes tell nobody", () => {
  const told = toldBefore({ authorId: me.id, kind: "note", assignee: null, lead: null, earlier: ["x"], people });
  assert.deepEqual(plan("x @Ann Admin", told, { isPrivate: true }), []);
});

test("newlyTagged is the shared rule behind the box's Will notify line", () => {
  const told = toldBefore({ authorId: me.id, kind: "note", assignee: null, lead: null, earlier: ["@Ann Admin"], people });
  assert.deepEqual(newlyTagged(readTags("@Ann Admin @Lina Lead @Lina Lead", people, me.id), told), ["lead"]);
});
