// Pure helpers for sitter-site payments (no Deno or network), tested with: node --test lib.test.ts
export function keyAllowed(key: string | undefined, live: string | undefined): boolean {
  if (!key) return false;
  if (/^(sk|rk)_test_/.test(key)) return true;
  return live === "yes" && /^(sk|rk)_live_/.test(key);
}

// Sitter is charged Stripe's processing fees, Stripe carries losses and collects requirements.
export function accountParams(email: string): URLSearchParams {
  return new URLSearchParams({
    country: "US", email,
    "controller[fees][payer]": "account",
    "controller[losses][payments]": "stripe",
    "controller[requirement_collection]": "stripe",
    "controller[stripe_dashboard][type]": "full",
    "capabilities[card_payments][requested]": "true",
    "capabilities[transfers][requested]": "true",
    "capabilities[cashapp_payments][requested]": "true",
  });
}

export function emailPayload(m: { to_email: string; reply_to?: string | null; subject: string; body: string }, from?: string) {
  return {
    from: from || "Porchlight <hello@mail.porchlightpetcare.com>", to: [m.to_email],
    reply_to: m.reply_to || undefined, subject: m.subject.replace(/[\r\n]+/g, " "), text: m.body,
  };
}

export type PayRow = {
  id: string; service_name: string; price_cents: number; fee_cents: number; total_cents: number; start_at: string;
  status: string; client_name: string; client_email: string; client_phone: string; pay_token: string;
};

// Checkout in setup mode: saves a card (credit or debit) or Cash App on the sitter's account. Nothing is charged.
export function setupParams(r: PayRow, customer: string, pageUrl: string, methods = ["card", "cashapp"]): URLSearchParams {
  const p = new URLSearchParams({
    mode: "setup", customer,
    success_url: `${pageUrl}?pay=${r.pay_token}&saved={CHECKOUT_SESSION_ID}`, cancel_url: `${pageUrl}?pay=${r.pay_token}`,
    "metadata[site_request]": r.id,
  });
  methods.forEach((m, i) => p.set(`payment_method_types[${i}]`, m));
  return p;
}

// Direct charge on the sitter's account (Stripe-Account header), run when the sitter accepts. Our fee is the application fee.
export function chargeParams(r: PayRow, customer: string, method: string, type: string, business: string): URLSearchParams {
  const p = new URLSearchParams({
    amount: String(r.total_cents), currency: "usd", customer, payment_method: method, off_session: "true", confirm: "true",
    description: `${r.service_name} (${business})`, receipt_email: r.client_email,
    "payment_method_types[0]": type, // only the saved method's type, so a card charge never depends on Cash App being on
    "metadata[site_request]": r.id,
  });
  if (r.fee_cents) p.set("application_fee_amount", String(r.fee_cents));
  return p;
}

// A charge already made or still settling for this visit, so it is never charged twice and always refunded.
export function existingPayment(list: any[], requestId: string) {
  return list.find((p) => p?.metadata?.site_request === requestId && (p.status === "succeeded" || p.status === "processing")) ?? null;
}

export const NOTICE_HOURS = 48;

// What comes back to the client when a charged visit is cancelled. Null: this person may not cancel now.
export function refundFor(r: { price_cents: number; total_cents: number; start_at: string }, by: "client" | "sitter", now = Date.now()) {
  if (by === "sitter") return { cents: r.total_cents, returnFee: true };
  const left = Date.parse(r.start_at) - now;
  if (left <= 0) return null;
  return { cents: left >= NOTICE_HOURS * 3600e3 ? r.price_cents : 0, returnFee: false };
}

export function refundParams(intent: string, refund: { cents: number; returnFee: boolean }): URLSearchParams {
  return new URLSearchParams({ payment_intent: intent, amount: String(refund.cents), refund_application_fee: String(refund.returnFee) });
}

export async function signatureOk(header: string, raw: string, secret: string, nowSec = Date.now() / 1000): Promise<boolean> {
  const pairs = header.split(",").map((x) => x.split("="));
  const t = pairs.find((x) => x[0] === "t")?.[1];
  if (!t || Math.abs(nowSec - Number(t)) > 300) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${raw}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return pairs.some((x) => x[0] === "v1" && x[1] === mac);
}

// A payment only counts if it came from that sitter's account, for that exact amount, and actually succeeded.
export function intentMatches(pi: any, row: { total_cents: number }): boolean {
  return pi?.status === "succeeded" && pi?.currency === "usd" && pi?.amount_received === row.total_cents;
}
