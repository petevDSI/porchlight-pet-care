// Payments for sitter sites. Deploy with verify_jwt = false (Stripe webhooks carry no JWT; signed-in actions are checked here).
// Secrets: STRIPE_SITES_SECRET_KEY (test key), STRIPE_SITES_WEBHOOK_SECRET (Connect webhook, "events on connected accounts",
// checkout.session.completed), SITE_URL. Email: RESEND_API_KEY, optional MAIL_FROM. Live keys are refused unless STRIPE_SITES_LIVE=yes.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { accountParams, emailPayload, checkoutParams, keyAllowed, paymentMatches, signatureOk } from "./lib.ts";

const SITE = Deno.env.get("SITE_URL") ?? "https://porchlightpetcare.com";
const KEY = Deno.env.get("STRIPE_SITES_SECRET_KEY");
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const svc = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function stripe(path: string, params?: URLSearchParams, account?: string) {
  const headers: Record<string, string> = { Authorization: "Bearer " + KEY };
  if (params) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (account) headers["Stripe-Account"] = account;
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
    const ev = JSON.parse(raw);
    const id = ev.data?.object?.metadata?.site_request;
    if (ev.type !== "checkout.session.completed" || !id) return json({ ok: true });
    const { data: row, error } = await db.from("porchlight_site_requests").select("id,total_cents,status,porchlight_sites(stripe_account_id)").eq("id", id).maybeSingle();
    if (error) return json({ error: error.message }, 500); // Stripe retries
    if (!row || !paymentMatches(ev, row, (row as any).porchlight_sites?.stripe_account_id)) return json({ ok: true, ignored: true });
    const up = await db.from("porchlight_site_requests").update({ status: "paid", paid_at: new Date().toISOString(), stripe_session_id: ev.data.object.id })
      .eq("id", id).in("status", ["accepted", "cancelled"]);
    if (up.error) return json({ error: up.error.message }, 500);
    await flush(db).catch((e) => console.error(e.message));
    return json({ ok: true });
  }

  try {
    const body = await req.json();
    if (body.action === "flush") return json(await flush(db));
    if (!keyAllowed(KEY, Deno.env.get("STRIPE_SITES_LIVE"))) return json({ error: "Card payments are not open yet." }, 503);

    if (body.action === "onboard" || body.action === "refresh") {
      const site = await mySite(req);
      if (!site) return json({ error: "Please sign in and create your site first." }, 401);
      let acct = site.stripe_account_id as string | null;
      if (body.action === "onboard") {
        if (!acct) {
          acct = (await stripe("accounts", accountParams(site.owner_email))).id;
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

    if (body.action === "checkout") {
      const { data: r } = await db.from("porchlight_site_requests").select("*,porchlight_sites(slug,business_name,stripe_account_id,charges_enabled,status)")
        .eq("pay_token", String(body.token)).maybeSingle();
      const s = (r as any)?.porchlight_sites;
      if (!r || r.status !== "accepted" || !s?.charges_enabled || s.status !== "active") return json({ error: "This request is not ready for payment." }, 400);
      // Reuse an open checkout so two tabs cannot pay twice.
      if (r.stripe_session_id) {
        const old = await stripe("checkout/sessions/" + r.stripe_session_id, undefined, s.stripe_account_id);
        if (old.status === "open") return json({ url: old.url });
        if (old.status === "complete") return json({ error: "This has already been paid." }, 400);
      }
      const session = await stripe("checkout/sessions", checkoutParams(r, s.business_name, `${SITE}/${s.slug}`), s.stripe_account_id);
      const up = await db.from("porchlight_site_requests").update({ stripe_session_id: session.id }).eq("id", r.id);
      if (up.error) throw new Error(up.error.message);
      return json({ url: session.url });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
