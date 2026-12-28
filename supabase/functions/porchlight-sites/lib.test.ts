import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { keyAllowed, emailPayload, accountParams, chargeParams, setupParams, refundFor, refundParams, existingPayment, signatureOk, intentMatches } from "./lib.ts";

const row = { id: "r1", service_name: "Dog walk", price_cents: 3000, fee_cents: 300, total_cents: 3300, client_email: "c@x.com", pay_token: "tok", start_at: "2027-01-10T15:00:00Z", status: "accepted", client_name: "Cal", client_phone: "1" };

test("only test keys unless live is switched on", () => {
  assert.equal(keyAllowed("sk_test_1", undefined), true);
  assert.equal(keyAllowed("sk_live_1", undefined), false);
  assert.equal(keyAllowed("sk_live_1", "yes"), true);
  assert.equal(keyAllowed(undefined, "yes"), false);
});
test("sitter pays processing fees", () => {
  assert.equal(accountParams("a@b.com").get("controller[fees][payer]"), "account");
});
test("saving a method charges nothing and offers card and Cash App", () => {
  const p = setupParams(row, "cus_1", "https://x/jane");
  assert.equal(p.get("mode"), "setup");
  assert.equal(p.get("amount"), null);
  assert.equal(p.get("payment_method_types[1]"), "cashapp");
});
test("charge is the stored total; fee goes to Porchlight", () => {
  const p = chargeParams(row, "cus_1", "pm_1", "card", "Jane");
  assert.equal(p.get("payment_method_types[1]"), null);
  assert.equal(p.get("amount"), "3300");
  assert.equal(p.get("application_fee_amount"), "300");
  assert.equal(p.get("off_session"), "true");
});
test("refund rules", () => {
  const at = Date.parse(row.start_at), h = 3600e3;
  assert.deepEqual(refundFor(row, "sitter", at - h), { cents: 3300, returnFee: true });
  assert.deepEqual(refundFor(row, "client", at - 48 * h), { cents: 3000, returnFee: false });
  assert.deepEqual(refundFor(row, "client", at - 47 * h), { cents: 0, returnFee: false });
  assert.equal(refundFor(row, "client", at), null);
  assert.equal(refundParams("pi_1", { cents: 3300, returnFee: true }).get("refund_application_fee"), "true");
});
test("webhook signature", async () => {
  const raw = "{}", t = 1000;
  const v1 = createHmac("sha256", "whsec").update(`${t}.${raw}`).digest("hex");
  assert.equal(await signatureOk(`t=${t},v1=bad,v1=${v1}`, raw, "whsec", t), true);
  assert.equal(await signatureOk(`t=${t},v1=${v1}`, raw + " ", "whsec", t), false);
  assert.equal(await signatureOk(`t=${t},v1=${v1}`, raw, "whsec", t + 600), false);
});
test("payment must succeed for the exact amount", () => {
  const pi = { status: "succeeded", currency: "usd", amount_received: 3300 };
  assert.equal(intentMatches(pi, row), true);
  assert.equal(intentMatches({ ...pi, status: "processing" }, row), false);
  assert.equal(intentMatches(pi, { total_cents: 3400 }), false);
});
test("email is plain text with a one-line subject", () => {
  const p = emailPayload({ to_email: "a@b.com", reply_to: null, subject: "Hi\r\nBcc: x", body: "b" });
  assert.equal(p.subject, "Hi Bcc: x");
  assert.deepEqual(p.to, ["a@b.com"]);
  assert.equal(p.reply_to, undefined);
});
test("finds an earlier payment for the same visit only", () => {
  const list = [{ status: "requires_payment_method", metadata: { site_request: "r1" } }, { status: "succeeded", metadata: { site_request: "r2" } }];
  assert.equal(existingPayment(list, "r1"), null);
  assert.equal(existingPayment(list, "r2"), list[1]);
});
