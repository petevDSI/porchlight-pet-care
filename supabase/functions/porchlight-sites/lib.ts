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
  });
}

export function emailPayload(m: { to_email: string; reply_to?: string | null; subject: string; body: string }, from?: string) {
  return {
    from: from || "Porchlight <hello@mail.porchlightpetcare.com>", to: [m.to_email],
    reply_to: m.reply_to || undefined, subject: m.subject.replace(/[\r\n]+/g, " "), text: m.body,
  };
}

export type PayRow = { id: string; service_name: string; price_cents: number; fee_cents: number; total_cents: number; client_email: string; pay_token: string };

// Direct charge: created on the sitter's account (Stripe-Account header); our fee is the application fee.
export function checkoutParams(r: PayRow, business: string, pageUrl: string): URLSearchParams {
  const p = new URLSearchParams({
    mode: "payment", customer_email: r.client_email,
    success_url: `${pageUrl}?pay=${r.pay_token}&done=1`, cancel_url: `${pageUrl}?pay=${r.pay_token}`,
    "payment_method_types[0]": "card",
    "payment_intent_data[application_fee_amount]": String(r.fee_cents),
    "metadata[site_request]": r.id,
  });
  [[`${r.service_name} (${business})`, r.price_cents], ["Porchlight booking fee", r.fee_cents]].forEach(([name, cents], i) => {
    if (!cents) return;
    p.set(`line_items[${i}][price_data][currency]`, "usd");
    p.set(`line_items[${i}][price_data][product_data][name]`, String(name));
    p.set(`line_items[${i}][price_data][unit_amount]`, String(cents));
    p.set(`line_items[${i}][quantity]`, "1");
  });
  return p;
}

export async function signatureOk(header: string, raw: string, secret: string, nowSec = Date.now() / 1000): Promise<boolean> {
  const pairs = header.split(",").map((x) => x.split("="));
  const t = pairs.find((x) => x[0] === "t")?.[1];
  if (!t || Math.abs(nowSec - Number(t)) > 300) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${raw}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return pairs.some((x) => x[0] === "v1" && x[1] === mac);
}

// A payment only counts if it came from that sitter's account, for that exact amount, and was actually paid.
export function paymentMatches(ev: any, row: { total_cents: number }, accountId: string | null): boolean {
  const s = ev?.data?.object;
  return !!accountId && ev?.account === accountId && s?.payment_status === "paid" && s?.currency === "usd" && s?.amount_total === row.total_cents;
}
