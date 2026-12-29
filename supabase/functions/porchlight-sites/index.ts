// Payments for sitter sites. Deploy with verify_jwt = false (Stripe webhooks carry no JWT; signed-in actions are checked here).
// Secrets: STRIPE_SITES_SECRET_KEY (test key), STRIPE_SITES_WEBHOOK_SECRET (Connect webhook, "events on connected accounts",
// checkout.session.completed, payment_intent.succeeded, payment_intent.payment_failed), SITE_URL. Email: RESEND_API_KEY, optional MAIL_FROM. Live keys are refused unless STRIPE_SITES_LIVE=yes.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { accountParams, chargeParams, existingPayment, emailPayload, intentMatches, keyAllowed, refundFor, refundParams, setupParams, signatureOk, type PayRow } from "./lib.ts";

const SITE = Deno.env.get("SITE_URL") ?? "https://porchlightpetcare.com";
const KEY = Deno.env.get("STRIPE_SITES_SECRET_KEY");
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const svc = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function stripe(path: string, params?: URLSearchParams, account?: string, idem?: string) {
  const headers: Record<string, string> = { Authorization: "Bearer " + KEY };
  if (params) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (account) headers["Stripe-Account"] = account;
  if (idem) headers["Idempotency-Key"] = idem;
  const r = await fetch("https://api.stripe.com/v1/" + path, { method: params ? "POST" : "GET", headers, body: params });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message ?? "Stripe error");
  return j;
}

// Sends whatever the database has queued. Anyone may call it: it only sends mail the database wrote, once.
async function flush(db: ReturnType<typeof svc>) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return { sent: 0, email: "off" };
  const { data, error } = await db.rpc("porchlight_site_email_claim");
  if (error) throw new Error(error.message);
  let sent = 0;
  for (const m of data ?? []) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", "Idempotency-Key": "site-email-" + m.id },
      body: JSON.stringify(emailPayload(m, Deno.env.get("MAIL_FROM"))),
    });
    if (r.ok) { sent++; await db.from("porchlight_site_emails").update({ sent_at: new Date().toISOString() }).eq("id", m.id); }
    else console.error("email", m.id, r.status);
    await new Promise((ok) => setTimeout(ok, 600)); // Resend allows about 2 per second
  }
  return { sent, email: "on" };
}

// The signed-in sitter's own site, resolved through their login.
async function mySite(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const user = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: id } = await user.rpc("porchlight_my_site_id");
  if (!id) return null;
  const { data } = await svc().from("porchlight_sites").select("*").eq("id", id).single();
  return data;
}

const DECLINED = "The payment did not go through.";
const load = async (db: ReturnType<typeof svc>, column: "id" | "pay_token", value: string) => {
  const { data, error } = await db.from("porchlight_site_requests")
    .select("*,porchlight_sites(slug,business_name,owner_email,charges_enabled,status)").eq(column, value).maybeSingle();
  if (error) throw new Error(error.message);
  return data as any;
};

async function findPayment(r: any) {
  if (!r.stripe_customer_id) return null;
  const list = await stripe(`payment_intents?customer=${r.stripe_customer_id}&limit=100`, undefined, r.stripe_account_id);
  return existingPayment(list.data, r.id);
}

// One money action per request at a time.
async function claim(db: ReturnType<typeof svc>, r: any) {
  const stale = new Date(Date.now() - 2 * 60e3).toISOString();
  const { data, error } = await db.from("porchlight_site_requests").update({ busy_at: new Date().toISOString() })
    .eq("id", r.id).eq("status", r.status).or(`busy_at.is.null,busy_at.lt.${stale}`).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("This visit is being updated. Try again in a minute.");
}
async function save(db: ReturnType<typeof svc>, id: string, values: Record<string, unknown>) {
  const { error } = await db.from("porchlight_site_requests").update(values).eq("id", id);
  if (error) throw new Error(error.message);
}

async function markPaid(db: ReturnType<typeof svc>, r: any, intent: string) {
  const { error } = await db.from("porchlight_site_requests")
    .update({ status: "paid", paid_at: new Date().toISOString(), stripe_payment_intent_id: intent, charge_error: null, busy_at: null })
    .eq("id", r.id).eq("status", "accepted");
  if (error) throw new Error(error.message);
}

// Charges an accepted visit with the saved method. Returns whether it is now paid.
async function charge(db: ReturnType<typeof svc>, r: any): Promise<boolean> {
  if (r.status !== "accepted") return r.status === "paid";
  const s = r.porchlight_sites;
  if (r.charge_after && Date.parse(r.charge_after) > Date.now()) return false; // repeating visit, not due yet
  if (!r.stripe_payment_method_id) { await save(db, r.id, { charge_error: "No payment method is saved." }); return false; }
  if (!s?.charges_enabled || s.status !== "active") throw new Error("Card payments are not ready for this page.");
  await claim(db, r);
  try {
    const old = await findPayment(r);
    if (old) {
      if (!intentMatches(old, r)) return false; // still settling
      await markPaid(db, r, old.id);
      return true;
    }
    const method = await stripe("payment_methods/" + r.stripe_payment_method_id, undefined, r.stripe_account_id);
    const pi = await stripe("payment_intents", chargeParams(r as PayRow, r.stripe_customer_id, method.id, method.type, s.business_name), r.stripe_account_id);
    if (intentMatches(pi, r)) { await markPaid(db, r, pi.id); return true; }
    await save(db, r.id, { stripe_payment_intent_id: pi.id, charge_error: pi.status === "processing" ? null : DECLINED });
    return false;
  } catch (e) {
    console.error("charge", r.id, (e as Error).message);
    await save(db, r.id, { charge_error: DECLINED });
    return false;
  } finally {
    await db.from("porchlight_site_requests").update({ busy_at: null }).eq("id", r.id);
  }
}

// Charges accepted repeating visits whose date is close. Safe to call any time: each visit is charged once.
async function chargeDue(db: ReturnType<typeof svc>, series?: string) {
  let query = db.from("porchlight_site_requests").select("id").eq("status", "accepted").not("series_id", "is", null)
    .is("charge_error", null).lte("charge_after", new Date().toISOString()).gt("start_at", new Date().toISOString()).order("start_at").limit(20);
  if (series) query = query.eq("series_id", series);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  let paid = 0;
  for (const row of data ?? []) {
    try { if (await charge(db, await load(db, "id", row.id))) paid++; } catch (e) { console.error("due", row.id, (e as Error).message); }
  }
  return paid;
}

// Cancels every upcoming visit in a series. Only the first, and any with a refund, send an email.
async function cancelSeries(db: ReturnType<typeof svc>, r: any, by: "client" | "sitter") {
  const { data, error } = await db.from("porchlight_site_requests").select("id").eq("series_id", r.series_id)
    .in("status", ["pending", "accepted", "paid", ...(by === "client" ? ["requested"] : [])]).gt("start_at", new Date().toISOString()).order("start_at");
  if (error) throw new Error(error.message);
  let cancelled = 0;
  for (const row of data ?? []) {
    const visit = await load(db, "id", row.id);
    if (cancelled > 0 && visit.status !== "paid") await save(db, row.id, { quiet: true });
    await cancel(db, visit, by);
    cancelled++;
  }
  return { cancelled };
}

// A finished setup checkout: remember the method, send the request to the sitter, or retry a failed charge.
async function methodSaved(db: ReturnType<typeof svc>, r: any, sessionId: string) {
  const cs = await stripe(`checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=setup_intent`, undefined, r.stripe_account_id);
  const si = cs.setup_intent;
  if (cs.metadata?.site_request !== r.id || cs.mode !== "setup" || si?.status !== "succeeded") throw new Error("The payment method was not saved.");
  const method = typeof si.payment_method === "string" ? si.payment_method : si.payment_method.id;
  if (r.series_id && ["pending", "requested", "accepted"].includes(r.status)) {
    const { error } = await db.rpc("porchlight_site_series_card_saved", { p_request: r.id, p_method: method, p_customer: r.stripe_customer_id });
    if (error) throw new Error(error.message);
    await chargeDue(db, r.series_id);
    return;
  }
  if (r.status === "pending") {
    if (Date.parse(r.start_at) <= Date.now()) throw new Error("That time has passed. Please send a new request.");
    const { error } = await db.from("porchlight_site_requests").update({ stripe_payment_method_id: method, status: "requested" })
      .eq("id", r.id).eq("status", "pending");
    if (error) throw new Error(error.message);
  } else if (r.status === "requested") {
    await save(db, r.id, { stripe_payment_method_id: method });
  } else if (r.status === "accepted" && method !== r.stripe_payment_method_id) {
    await save(db, r.id, { stripe_payment_method_id: method, charge_error: null });
    await charge(db, await load(db, "id", r.id));
  }
}

async function cancel(db: ReturnType<typeof svc>, r: any, by: "client" | "sitter") {
  if (!["pending", "requested", "accepted", "paid"].includes(r.status)) throw new Error("This visit cannot be cancelled.");
  if (by === "client" && Date.parse(r.start_at) <= Date.now()) throw new Error("This visit has already started. Please contact your sitter.");
  if (r.status === "requested" && by === "sitter") throw new Error("Use Decline for a request you have not accepted.");
  await claim(db, r);
  try {
    let paid = r.status === "paid";
    let intent = r.stripe_payment_intent_id as string | null;
    // A charge can have succeeded or still be settling while the row says accepted.
    if (!paid) {
      const pi = await findPayment(r);
      if (pi?.status === "processing") throw new Error("The payment is still processing. Try again shortly.");
      if (pi) { paid = true; intent = pi.id; }
    }
    let refunded: number | null = null;
    if (paid) {
      const refund = refundFor(r, by);
      if (!refund) throw new Error("This visit has already started. Please contact your sitter.");
      if (refund.cents > 0) {
        const before = await stripe(`refunds?payment_intent=${intent}&limit=1`, undefined, r.stripe_account_id);
        if (!before.data.length) await stripe("refunds", refundParams(intent!, refund), r.stripe_account_id);
      }
      refunded = refund.cents;
    }
    // The email trigger reads the old status to say whether anything was charged.
    if (paid && r.status !== "paid") await save(db, r.id, { status: "paid", stripe_payment_intent_id: intent });
    await save(db, r.id, { status: "cancelled", cancelled_by: r.status === "pending" ? null : by, refund_cents: refunded });
    return { refund_cents: refunded };
  } finally {
    await db.from("porchlight_site_requests").update({ busy_at: null }).eq("id", r.id);
  }
}

async function webhook(db: ReturnType<typeof svc>, ev: any) {
  const o = ev.data?.object;
  const id = o?.metadata?.site_request;
  if (!id) return;
  const r = await load(db, "id", id);
  if (!r || !ev.account || ev.account !== r.stripe_account_id) return;
  if (ev.type === "checkout.session.completed" && o.mode === "setup") await methodSaved(db, r, o.id);
  if (ev.type === "payment_intent.succeeded" && r.status === "accepted" && intentMatches(o, r)) await markPaid(db, r, o.id);
  if (ev.type === "payment_intent.payment_failed" && r.status === "accepted") await save(db, r.id, { stripe_payment_intent_id: o.id, charge_error: DECLINED });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const db = svc();
  const sig = req.headers.get("stripe-signature");

  if (sig) {
    const raw = await req.text();
    const secret = Deno.env.get("STRIPE_SITES_WEBHOOK_SECRET");
    if (!secret) return json({ error: "not configured" }, 503);
    if (!(await signatureOk(sig, raw, secret))) return json({ error: "bad signature" }, 400);
    try {
      await webhook(db, JSON.parse(raw));
    } catch (e) {
      return json({ error: (e as Error).message }, 500); // Stripe retries
    }
    await flush(db).catch((e) => console.error(e.message));
    return json({ ok: true });
  }

  try {
    const body = await req.json();
    if (body.action === "flush") return json(await flush(db));
    // Visit report for whoever holds the private visit link. No payment keys needed.
    if (body.action === "report") {
      const r = await load(db, "pay_token", String(body.token));
      if (!r) return json({ error: "We could not find that visit." }, 404);
      const { data: rep, error } = await db.from("porchlight_site_reports").select("note,photo_paths,sent_at").eq("request_id", r.id).maybeSingle();
      if (error) throw new Error(error.message);
      if (!rep?.sent_at) return json({ report: null });
      const signed = rep.photo_paths.length ? (await db.storage.from("porchlight-site-visits").createSignedUrls(rep.photo_paths, 3600)).data ?? [] : [];
      return json({ report: { note: rep.note, sent_at: rep.sent_at, photos: signed.map((x) => x.signedUrl).filter(Boolean) } });
    }
    if (!keyAllowed(KEY, Deno.env.get("STRIPE_SITES_LIVE"))) return json({ error: "Card payments are not open yet." }, 503);
    if (body.action === "charge_due") { const paid = await chargeDue(db); await flush(db).catch((e) => console.error(e.message)); return json({ paid }); }

    if (body.action === "onboard" || body.action === "refresh") {
      const site = await mySite(req);
      if (!site) return json({ error: "Please sign in and create your site first." }, 401);
      let acct = site.stripe_account_id as string | null;
      if (body.action === "onboard") {
        if (!acct) {
          const params = accountParams(site.owner_email);
          acct = (await stripe("accounts", params).catch(() => {
            [...params.keys()].filter((k) => k.startsWith("capabilities")).forEach((k) => params.delete(k));
            return stripe("accounts", params);
          })).id;
          const up = await db.from("porchlight_sites").update({ stripe_account_id: acct }).eq("id", site.id);
          if (up.error) throw new Error(up.error.message);
        }
        const link = await stripe("account_links", new URLSearchParams({ account: acct!, type: "account_onboarding", refresh_url: SITE + "/my-site", return_url: SITE + "/my-site?stripe=back" }));
        return json({ url: link.url });
      }
      const ready = acct ? !!(await stripe("accounts/" + acct)).charges_enabled : false;
      await db.from("porchlight_sites").update({ charges_enabled: ready }).eq("id", site.id);
      return json({ charges_enabled: ready });
    }

    const done = async (o: unknown) => { await flush(db).catch((e) => console.error(e.message)); return json(o); };

    // Client actions: whoever holds the private link.
    if (body.action === "setup" || body.action === "saved") {
      const r = await load(db, "pay_token", String(body.token));
      if (!r) return json({ error: "We could not find that visit." }, 404);
      if (body.action === "saved") { await methodSaved(db, r, String(body.session)); return await done({ ok: true }); }
      const s = r.porchlight_sites;
      const needs = r.status === "pending" || r.status === "requested" || (r.status === "accepted" && (!r.stripe_payment_method_id || r.charge_error));
      if (!needs || !s?.charges_enabled || s.status !== "active" || Date.parse(r.start_at) <= Date.now()) return json({ error: "No payment method is needed for this visit." }, 400);
      let customer = r.stripe_customer_id as string | null;
      if (!customer) {
        customer = (await stripe("customers", new URLSearchParams({ email: r.client_email, name: r.client_name, phone: r.client_phone }), r.stripe_account_id, "customer-" + r.id)).id;
        await save(db, r.id, { stripe_customer_id: customer });
      }
      const page = `${SITE}/${s.slug}`;
      // Cash App may not be switched on for this sitter's Stripe account yet; cards still work.
      const session = await stripe("checkout/sessions", setupParams(r, customer!, page), r.stripe_account_id)
        .catch(() => stripe("checkout/sessions", setupParams(r, customer!, page, ["card"]), r.stripe_account_id));
      return json({ url: session.url });
    }

    if (body.action === "cancel" && body.token) {
      const r = await load(db, "pay_token", String(body.token));
      if (!r) return json({ error: "We could not find that visit." }, 404);
      return await done(body.all && r.series_id ? await cancelSeries(db, r, "client") : await cancel(db, r, "client"));
    }

    // Sitter actions: the signed-in owner of the page the visit belongs to.
    if (body.action === "accept" || body.action === "cancel") {
      const site = await mySite(req);
      if (!site) return json({ error: "Please sign in." }, 401);
      let r = await load(db, "id", String(body.request));
      if (!r || r.site_id !== site.id) return json({ error: "Request not found." }, 404);
      if (body.action === "cancel") return await done(body.all && r.series_id ? await cancelSeries(db, r, "sitter") : await cancel(db, r, "sitter"));
      if (r.series_id && r.status === "requested") {
        const user = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("authorization") ?? "" } } });
        const { data, error } = await user.rpc("porchlight_site_series_answer", { p_series: r.series_id, p_accept: true });
        if (error) return json({ error: error.message }, 400);
        return await done({ accepted: data, paid: await chargeDue(db, r.series_id) });
      }
      if (r.status === "requested") {
        const user = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("authorization") ?? "" } } });
        const { error } = await user.rpc("porchlight_site_set_status", { p_request: r.id, p_status: "accepted" });
        if (error) return json({ error: error.message }, 400);
        r = await load(db, "id", r.id);
      }
      if (r.status !== "accepted" && r.status !== "paid") return json({ error: "This request cannot be accepted." }, 400);
      return await done({ paid: await charge(db, r), later: !!r.charge_after && Date.parse(r.charge_after) > Date.now() });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
