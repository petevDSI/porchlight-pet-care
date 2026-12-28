import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { keyAllowed, emailPayload, accountParams, checkoutParams, signatureOk, paymentMatches } from "./lib.ts";

const row = { id: "r1", service_name: "Dog walk", price_cents: 3000, fee_cents: 300, total_cents: 3300, client_email: "c@x.com", pay_token: "tok" };

test("only test keys unless live is switched on", () => {
  assert.equal(keyAllowed("sk_test_1", undefined), true);
  assert.equal(keyAllowed("sk_live_1", undefined), false);
  assert.equal(keyAllowed("sk_live_1", "yes"), true);
  assert.equal(keyAllowed(undefined, "yes"), false);
});
test("sitter pays processing fees", () => {
  assert.equal(accountParams("a@b.com").get("controller[fees][payer]"), "account");
});
test("client pays price plus fee; fee goes to Porchlight", () => {
  const p = checkoutParams(row, "Jane", "https://x/jane");
  assert.equal(p.get("line_items[0][price_data][unit_amount]"), "3000");
  assert.equal(p.get("line_items[1][price_data][unit_amount]"), "300");
  assert.equal(p.get("payment_intent_data[application_fee_amount]"), "300");
});
test("webhook signature", async () => {
  const raw = "{}", t = 1000;
  const v1 = createHmac("sha256", "whsec").update(`${t}.${raw}`).digest("hex");
  assert.equal(await signatureOk(`t=${t},v1=bad,v1=${v1}`, raw, "whsec", t), true);
  assert.equal(await signatureOk(`t=${t},v1=${v1}`, raw + " ", "whsec", t), false);
  assert.equal(await signatureOk(`t=${t},v1=${v1}`, raw, "whsec", t + 600), false);
});
test("payment must match account and amount", () => {
  const ev = { account: "acct_1", data: { object: { payment_status: "paid", currency: "usd", amount_total: 3300 } } };
  assert.equal(paymentMatches(ev, row, "acct_1"), true);
  assert.equal(paymentMatches(ev, row, "acct_2"), false);
  assert.equal(paymentMatches(ev, { total_cents: 3400 }, "acct_1"), false);
});
test("email is plain text with a one-line subject", () => {
  const p = emailPayload({ to_email: "a@b.com", reply_to: null, subject: "Hi\r\nBcc: x", body: "b" });
  assert.equal(p.subject, "Hi Bcc: x");
  assert.deepEqual(p.to, ["a@b.com"]);
  assert.equal(p.reply_to, undefined);
});
