// The AI chatbot status and the access counts for items we set up ourselves.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHATBOT_SERVICE, CHECKLIST_GROUPS, accessRollup, chatbotState, chatbotStore, checkLabel, countsAsAccess, isChatbotState,
  needsLogin, normalizeService, serviceLabel, waitingOnClient, type CheckStatus,
} from "../src/lib/constants.ts";

test("stored values read as three states, with no rewrite", () => {
  assert.equal(chatbotState("have"), "implemented");
  assert.equal(chatbotState("requested"), "requested");
  for (const st of ["none", "pending", "denied", "removed", undefined, null] as const) assert.equal(chatbotState(st as CheckStatus), "not_yet");
  assert.equal(checkLabel("chatbot", "pending"), "Not yet");
  assert.equal(checkLabel("chatbot", "have"), "Implemented");
  assert.equal(checkLabel("ghl", "have"), "Set up"); // other items unchanged
  assert.equal(checkLabel("gbp", "requested"), "Requested");
});

test("choosing saves: Not yet is pending with the service, none without", () => {
  assert.equal(chatbotStore("implemented", []), "have");
  assert.equal(chatbotStore("requested", []), "requested");
  assert.equal(chatbotStore("not_yet", [CHATBOT_SERVICE]), "pending");
  assert.equal(chatbotStore("not_yet", ["Local SEO"]), "none");
  assert.ok(isChatbotState("not_yet") && !isChatbotState("have") && !isChatbotState("toString"));
});

test("the card: AI automation, chatbot first, callbacks moved in, receptionist kept, no separate chatbot card", () => {
  const auto = CHECKLIST_GROUPS.find((g) => g.key === "automation")!;
  assert.equal(auto.label, "AI automation");
  assert.deepEqual(auto.items.map((i) => i.key), ["chatbot", "ghl", "ghlauto", "n8n", "chatbotghl"]);
  assert.equal(auto.items[0].label, "AI chatbot");
  assert.equal(auto.items[4].label, "Chatbot callbacks sent to GHL");
  assert.ok(!CHECKLIST_GROUPS.some((g) => g.key === "chatbot"));
  assert.ok(CHECKLIST_GROUPS.some((g) => g.label === "AI receptionist"));
});

test("Not yet and Requested never lower access figures; Requested is never waiting on the client", () => {
  const base = [
    { item_key: "gbp", status: "have" },
    { item_key: "cms", status: "requested" },
    { item_key: "ga", status: "pending" },
  ];
  const before = accessRollup(base);
  assert.deepEqual(before, { have: 1, total: 3, requested: 1, pending: 1, denied: 0, removed: 0 });
  for (const st of ["pending", "requested", "none", "denied", "removed"]) assert.deepEqual(accessRollup([...base, { item_key: "chatbot", status: st }]), before, st);
  assert.deepEqual(accessRollup([...base, { item_key: "chatbot", status: "have" }]), { ...before, have: 2, total: 4 });
  assert.ok(!waitingOnClient("chatbot", "requested"));
  assert.ok(waitingOnClient("gbp", "requested"));
});

test("other setup items follow the same rule (GHL, n8n, receptionist, CMS site)", () => {
  for (const k of ["ghl", "ghlauto", "n8n", "chatbotghl", "recept", "fwd", "cal", "cmssite", "cmsdomain"]) {
    assert.ok(!countsAsAccess(k, "pending") && !countsAsAccess(k, "requested") && countsAsAccess(k, "have"), k);
    assert.ok(!waitingOnClient(k, "requested"), k);
  }
  for (const k of ["cms", "hosting", "domain", "gbp", "ga", "gsc", "fb", "gads"]) assert.ok(countsAsAccess(k, "pending") && waitingOnClient(k, "requested"), k);
});

test("the chatbot items never count as a missing login", () => {
  assert.ok(!needsLogin("chatbot") && !needsLogin("chatbotghl"));
  assert.ok(needsLogin("ghl") && needsLogin("gbp"));
});

test("service name: shown as AI chatbot, stored unchanged, imports accept either", () => {
  assert.equal(serviceLabel(CHATBOT_SERVICE), "AI chatbot");
  assert.equal(serviceLabel("Local SEO"), "Local SEO");
  assert.equal(normalizeService("AI chatbot"), CHATBOT_SERVICE);
  assert.equal(normalizeService("ai chat bot"), CHATBOT_SERVICE);
  assert.equal(normalizeService("Something else"), "Something else");
});
