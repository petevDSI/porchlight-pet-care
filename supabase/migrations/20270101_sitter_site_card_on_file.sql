-- Sitter sites: card (or Cash App) on file before a request is sent, charged when the sitter accepts.
-- Cancellations: sitter = full refund; client 48h+ ahead = sitter's price back; under 48h = no refund.
-- fee_cents stays the whole Porchlight fee; total_cents is what the client pays; total - price is the client's share.

alter table public.porchlight_sites add column if not exists fee_payer text not null default 'client'
  check (fee_payer in ('client', 'split', 'sitter'));
alter table public.porchlight_site_requests
  add column if not exists stripe_account_id text,
  add column if not exists stripe_customer_id text,
  add column if not exists stripe_payment_method_id text,
  add column if not exists stripe_payment_intent_id text,
  add column if not exists busy_at timestamptz,
  add column if not exists charge_error text,
  add column if not exists cancelled_by text check (cancelled_by in ('client', 'sitter')),
  add column if not exists refund_cents integer,
  add column if not exists policy_version text not null default '2026-12-28';
alter table public.porchlight_site_requests drop constraint if exists porchlight_site_requests_status_check;
alter table public.porchlight_site_requests add constraint porchlight_site_requests_status_check
  check (status in ('pending', 'requested', 'accepted', 'declined', 'cancelled', 'paid', 'completed'));

create or replace function public.porchlight_site_client_fee(p_price int, p_pct int, p_payer text)
returns int language sql immutable as $$
  select case p_payer when 'sitter' then 0
                      when 'split' then round(round(p_price * p_pct / 100.0) / 2.0)::int
                      else round(p_price * p_pct / 100.0)::int end
$$;

create or replace function public.porchlight_site_fee_payer_save(p_payer text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id();
begin
  if sid is null then raise exception 'Create your site first.'; end if;
  if p_payer not in ('client', 'split', 'sitter') then raise exception 'Choose who pays the fee.'; end if;
  update public.porchlight_sites set fee_payer = p_payer, updated_at = now() where id = sid;
end $$;

create or replace function public.porchlight_site_public(p_slug text)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare s public.porchlight_sites; pct int;
begin
  select * into s from public.porchlight_sites where slug = lower(p_slug);
  if s.id is null then return null; end if;
  if (not s.published or s.status <> 'active') and s.id is distinct from public.porchlight_my_site_id() then return null; end if;
  select fee_pct into pct from public.porchlight_site_settings where id = 'main';
  return jsonb_build_object('slug', s.slug, 'business_name', s.business_name, 'headline', s.headline, 'about', s.about,
    'area', s.area, 'zips', s.zips, 'contact_email', s.contact_email, 'photo_path', s.photo_path, 'color', s.color,
    'live', s.published and s.status = 'active', 'fee_pct', pct, 'fee_payer', s.fee_payer, 'can_book', s.charges_enabled,
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'description', v.description,
        'price_cents', v.price_cents, 'duration_minutes', v.duration_minutes, 'overnight', v.overnight,
        'total_cents', v.price_cents + public.porchlight_site_client_fee(v.price_cents, pct, s.fee_payer)) order by v.created_at)
      from public.porchlight_site_services v where v.site_id = s.id and v.active), '[]'::jsonb));
end $$;

-- Saved as 'pending' until the client saves a payment method. Returns the private link token.
create or replace function public.porchlight_site_request(p jsonb)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare s public.porchlight_sites; v public.porchlight_site_services; pct int; fee int; t timestamptz; fin timestamptz; rid uuid;
  nm text := trim(coalesce(p->>'name', '')); em text := lower(trim(coalesce(p->>'email', '')));
  ph text := trim(coalesce(p->>'phone', '')); ad text := trim(coalesce(p->>'address', ''));
  z text := left(trim(coalesce(p->>'zip', '')), 5);
  notes text := nullif(trim(coalesce(p->>'pet_notes', '')), '');
begin
  select * into s from public.porchlight_sites where slug = lower(p->>'slug') and published and status = 'active';
  if s.id is null then raise exception 'This page is not taking requests.'; end if;
  if not s.charges_enabled then raise exception 'This sitter is not taking bookings yet.'; end if;
  select * into v from public.porchlight_site_services where id = (p->>'service_id')::uuid and site_id = s.id and active;
  if v.id is null then raise exception 'Please choose a service.'; end if;
  if coalesce((p->>'agreed')::boolean, false) is not true then raise exception 'Please check the agreement box.'; end if;
  if nm = '' or ph = '' or ad = '' or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Name, email, phone and address are required.'; end if;
  if length(nm) > 120 or length(em) > 200 or length(ph) > 40 or length(ad) > 300 or length(coalesce(notes, '')) > 2000 then
    raise exception 'One of the fields is too long.';
  end if;
  if cardinality(s.zips) > 0 and not (z = any (s.zips)) then
    raise exception 'That ZIP code is outside the area this sitter serves.';
  end if;
  t := (p->>'start_at')::timestamptz;
  perform pg_advisory_xact_lock(hashtext('porchlight-site-' || s.id::text));
  if (select count(*) from public.porchlight_site_requests where site_id = s.id and client_email = em and (status = 'requested' or (status = 'pending' and created_at > now() - interval '1 hour'))) >= 5
     or (select count(*) from public.porchlight_site_requests where site_id = s.id and created_at > now() - interval '1 day') >= 50 then
    raise exception 'There are already several requests waiting. Please contact the sitter directly.';
  end if;
  if t is null or not exists (select 1 from public.porchlight_site_open_times(s.id, v.id, (t at time zone 'America/New_York')::date) o where o = t) then
    raise exception 'That time is no longer open. Please pick another.';
  end if;
  fin := case when v.overnight then ((t at time zone 'America/New_York')::date + 1 + time '08:00') at time zone 'America/New_York'
              else t + make_interval(mins => v.duration_minutes) end;
  select fee_pct into pct from public.porchlight_site_settings where id = 'main';
  fee := round(v.price_cents * pct / 100.0)::int;
  insert into public.porchlight_site_requests (site_id, service_id, service_name, price_cents, fee_cents, total_cents, start_at, end_at,
      client_name, client_email, client_phone, address, pet_notes, status, stripe_account_id)
    values (s.id, v.id, v.name, v.price_cents, fee, v.price_cents + public.porchlight_site_client_fee(v.price_cents, pct, s.fee_payer), t, fin, nm, em, ph,
      case when z ~ '^[0-9]{5}$' and position(z in ad) = 0 then ad || ' ' || z else ad end, notes, 'pending', s.stripe_account_id)
    returning pay_token into rid;
  return rid;
end $$;

create or replace function public.porchlight_site_pay_info(p_token uuid)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('business_name', s.business_name, 'slug', s.slug, 'service_name', r.service_name, 'start_at', r.start_at,
           'price_cents', r.price_cents, 'fee_cents', r.total_cents - r.price_cents, 'total_cents', r.total_cents, 'status', r.status,
           'needs_card', r.status = 'pending' or (r.status = 'accepted' and (r.stripe_payment_method_id is null or r.charge_error is not null)),
           'can_cancel', r.status in ('pending', 'requested', 'accepted', 'paid') and r.start_at > now(),
           'refund_if_cancelled', case when r.status <> 'paid' then null when r.start_at >= now() + interval '48 hours' then r.price_cents else 0 end,
           'cancelled_by', r.cancelled_by, 'refund_cents', r.refund_cents)
    from public.porchlight_site_requests r join public.porchlight_sites s on s.id = r.site_id
   where r.pay_token = p_token
$$;

create or replace function public.porchlight_site_mine()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); st public.porchlight_site_settings;
begin
  if public.porchlight_my_email() = '' then raise exception 'Please sign in.'; end if;
  select * into st from public.porchlight_site_settings where id = 'main';
  return jsonb_build_object('fee_pct', st.fee_pct, 'can_create', st.signups_open or public.porchlight_is_staff(),
    'site', (select to_jsonb(s) - 'stripe_account_id' || jsonb_build_object('has_stripe', s.stripe_account_id is not null)
               from public.porchlight_sites s where s.id = sid),
    'services', coalesce((select jsonb_agg(to_jsonb(v) order by v.created_at)
               from public.porchlight_site_services v where v.site_id = sid and v.active), '[]'::jsonb),
    'hours', coalesce((select jsonb_agg(jsonb_build_object('dow', dow, 'start', to_char(start_time, 'HH24:MI'), 'end', to_char(end_time, 'HH24:MI')) order by dow)
               from public.porchlight_site_hours where site_id = sid), '[]'::jsonb),
    'days_off', coalesce((select jsonb_agg(day order by day) from public.porchlight_site_days_off where site_id = sid and day >= current_date - 31), '[]'::jsonb),
    'open_walk', (select jsonb_build_object('id', w.id, 'request_id', w.request_id) from public.porchlight_site_walks w
               join public.porchlight_site_requests r on r.id = w.request_id
               where r.site_id = sid and w.ended_at is null and w.started_at > now() - interval '12 hours' order by w.started_at desc limit 1),
    'requests', coalesce((select jsonb_agg(to_jsonb(r) - 'pay_token' - 'stripe_account_id' - 'stripe_customer_id' - 'stripe_payment_method_id' - 'stripe_payment_intent_id' - 'stripe_session_id' order by r.created_at desc)
               from (select * from public.porchlight_site_requests where site_id = sid and status <> 'pending' and not (status = 'cancelled' and cancelled_by is null) order by created_at desc limit 200) r), '[]'::jsonb));
end $$;

-- Accepting charges the card (edge function); cancelling may refund (edge function). Only the rest happens here.
create or replace function public.porchlight_site_set_status(p_request uuid, p_status text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); cur text;
begin
  select status into cur from public.porchlight_site_requests where id = p_request and site_id = sid for update;
  if cur is null then raise exception 'Request not found.'; end if;
  if not ((cur = 'requested' and p_status in ('accepted', 'declined'))
       or (cur = 'paid' and p_status = 'completed')) then
    raise exception 'A % request cannot be marked %.', cur, p_status;
  end if;
  if p_status = 'accepted' then
    perform pg_advisory_xact_lock(hashtext('porchlight-site-' || sid::text));
    if exists (select 1 from public.porchlight_site_requests r, public.porchlight_site_requests me
         where me.id = p_request and r.site_id = sid and r.id <> me.id and r.status in ('accepted', 'paid', 'completed')
           and r.start_at < me.end_at and r.end_at > me.start_at) then
      raise exception 'You already have a visit booked at that time.';
    end if;
  end if;
  update public.porchlight_site_requests set status = p_status where id = p_request;
end $$;

create or replace function public.porchlight_site_queue_email()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare s public.porchlight_sites; biz text; whenx text; visit text; dash constant text := 'https://porchlightpetcare.com/my-site';
  reply text; what text; money text;
begin
  if tg_op = 'INSERT' and new.status = 'pending' then return new; end if;
  if tg_op = 'UPDATE' and new.status = old.status and new.charge_error is not distinct from old.charge_error then return new; end if;
  select * into s from public.porchlight_sites where id = new.site_id;
  biz := regexp_replace(s.business_name, '[\r\n]+', ' ', 'g');
  whenx := to_char(new.start_at at time zone 'America/New_York', 'FMDay, FMMonth FMDD "at" FMHH12:MI AM') || ' Eastern';
  visit := 'https://porchlightpetcare.com/' || s.slug || '?pay=' || new.pay_token;
  reply := coalesce(s.contact_email, s.owner_email);
  what := new.service_name || ' on ' || whenx;
  money := '$' || to_char(new.total_cents / 100.0, 'FM999990.00');
  if new.status = 'requested' and (tg_op = 'INSERT' or old.status = 'pending') then
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values
      (s.owner_email, new.client_email, 'New visit request: ' || new.service_name,
       new.client_name || ' asked for ' || what || E'.\n\nPhone: ' || new.client_phone || E'\nAccept or decline: ' || dash),
      (new.client_email, reply, 'Your request to ' || biz,
       'We sent your request for ' || what || ' to ' || biz || '. Your payment method is saved and will be charged ' || money
       || E' only if the sitter accepts.\n\nView or cancel:\n' || visit || E'\n\nKeep this link private.');
  elsif new.status = 'accepted' and new.charge_error is not null then
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values (new.client_email, reply, 'Action needed: your payment for ' || biz,
      'The charge of ' || money || ' for ' || what || E' did not go through, so your visit is not confirmed yet.\n\nUpdate your payment method:\n' || visit);
  elsif tg_op = 'UPDATE' and new.status = old.status then return new;
  elsif new.status = 'paid' then
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values
      (new.client_email, reply, 'Booking confirmed: ' || biz, what || ' is confirmed and ' || money || ' was charged.'
        || E'\n\nCancel 48 hours or more before the visit to get the sitter''s price back (the service fee is kept). Later cancellations are not refunded.\n\nView or cancel:\n' || visit),
      (s.owner_email, new.client_email, 'Booked and paid: ' || new.client_name, new.client_name || ' paid for ' || what || E'.\n\n' || dash);
  elsif new.status = 'declined' then
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values (new.client_email, reply, 'Your visit with ' || biz,
      'Your ' || what || E' was declined. You have not been charged.');
  elsif new.status = 'cancelled' and old.status <> 'pending' then
    money := case when old.status <> 'paid' then 'You were not charged.'
                  when coalesce(new.refund_cents, 0) = 0 then 'No refund applies.'
                  else 'A refund of $' || to_char(new.refund_cents / 100.0, 'FM999990.00') || ' is on its way.' end;
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values
      (new.client_email, reply, 'Cancelled: your visit with ' || biz, what || ' was cancelled. ' || money),
      (s.owner_email, new.client_email, 'Cancelled: ' || new.client_name, what || ' was cancelled by the ' || coalesce(new.cancelled_by, 'sitter') || E'.\n\n' || dash);
  end if;
  return new;
end $$;
drop trigger if exists porchlight_site_queue_email on public.porchlight_site_requests;
create trigger porchlight_site_queue_email after insert or update of status, charge_error on public.porchlight_site_requests
  for each row execute function public.porchlight_site_queue_email();

revoke all on function public.porchlight_site_fee_payer_save(text) from public, anon;
grant execute on function public.porchlight_site_fee_payer_save(text) to authenticated;
