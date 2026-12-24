import assert from "node:assert/strict";
import test from "node:test";
import { auditDescription } from "../server/admin/auditDescription.ts";

const describe = (action: string, actorName = "Sample Trader") => auditDescription({ actorName, action });

test("skipping or starting a password change never implies a completed change", () => {
  assert.equal(describe("dismiss-password-prompt"), "Sample Trader skipped the password change reminder.");
  assert.equal(describe("begin-password-change"), "Sample Trader started changing their password.");
  assert.equal(describe("failed-change-password"), "Sample Trader could not change their password.");
  assert.equal(describe("change-password"), "Sample Trader changed their password.");
  assert.equal(describe("reset-password"), "Sample Trader reset a password.");
});

test("audit wording preserves the distinction between requests, outcomes and retries", () => {
  assert.equal(describe("whatsapp-dispatcher-disconnected"), "Sample Trader disconnected the WhatsApp dispatcher.");
  assert.match(describe("profile-change-requested"), /requested a change/);
  assert.match(describe("profile-change-declined"), /declined a request/);
  assert.match(describe("profile-change-approved"), /approved a change/);
  assert.match(describe("commercial-enquiry-retry-delivery"), /requested another attempt/);
  assert.match(describe("commercial-enquiry-confirm-not-sent"), /was not sent/);
  assert.match(describe("fixture-register-reinstate"), /reinstated a cancelled fixture/);
});

test("legacy actions and unknown future events remain readable without guessing an outcome", () => {
  assert.equal(describe("feedback.triaged"), describe("feedback-triaged"));
  assert.equal(describe("feedback_triaged"), "Sample Trader reviewed feedback.");
  assert.equal(describe("email_synthetic_pilot_started", ""), "System started a test of email intake.");
  assert.equal(describe("future.autoSync_started", ""), "System — future auto Sync started");
  assert.equal(describe("constructor"), "Sample Trader — constructor");
});
