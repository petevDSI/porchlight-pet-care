-- Repeating visits, and each sitter's client and pet records.
alter table public.porchlight_site_requests
  add column if not exists series_id uuid,
  add column if not exists proposed_by text not null default 'client' check (proposed_by in ('client', 'sitter')),
  add column if not exists charge_after timestamptz,
  add column if not exists quiet boolean not null default false;
create index if not exists porchlight_site_requests_series_idx on public.porchlight_site_requests (series_id) where series_id is not null;

create table if not exists public.porchlight_site_clients (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.porchlight_sites (id) on delete cascade,
  name text not null, email text not null default '', phone text, address text, notes text,
  created_at timestamptz not null default now()
);
create unique index if not exists porchlight_site_clients_email_idx on public.porchlight_site_clients (site_id, lower(email)) where email <> '';
create table if not exists public.porchlight_site_pets (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.porchlight_site_clients (id) on delete cascade,
  name text not null, species text, breed text, age text, feeding text, medications text, vet text, notes text,
  created_at timestamptz not null default now()
);
do $$ declare t text; begin
  foreach t in array array['porchlight_site_clients','porchlight_site_pets'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- A booking adds the client to the sitter's list. It never overwrites what the sitter has written.
create or replace function public.porchlight_site_remember_client()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.status <> 'pending' then
    insert into public.porchlight_site_clients (site_id, name, email, phone, address)
      values (new.site_id, new.client_name, lower(new.client_email), new.client_phone, new.address)
      on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists porchlight_site_remember_client on public.porchlight_site_requests;
create trigger porchlight_site_remember_client after insert or update of status on public.porchlight_site_requests
  for each row execute function public.porchlight_site_remember_client();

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
  if (select count(distinct coalesce(series_id, id)) from public.porchlight_site_requests where site_id = s.id and client_email = em and (status = 'requested' or (status = 'pending' and created_at > now() - interval '1 hour'))) >= 5
     or (select count(distinct coalesce(series_id, id)) from public.porchlight_site_requests where site_id = s.id and created_at > now() - interval '1 day') >= 50 then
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

create or replace function public.porchlight_site_queue_email()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare s public.porchlight_sites; biz text; whenx text; visit text; dash constant text := 'https://porchlightpetcare.com/my-site';
  reply text; what text; money text;
begin
  if tg_op = 'INSERT' and new.status = 'pending' then return new; end if;
  -- A repeating series gets one email for the request and the answer, not one per visit.
  if new.quiet or (new.series_id is not null and new.status in ('requested', 'declined')) then return new; end if;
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

-- The days a series falls on: chosen weekdays, every 1 or 2 weeks, up to 90 days out.
create or replace function public.porchlight_site_series_days(p_from date, p_until date, p_every int, p_days int[])
returns setof date language sql stable as $$
  select d::date from generate_series(p_from, least(p_until, current_date + 90), interval '1 day') d
   where extract(dow from d)::int = any (p_days)
     and ((d::date - (p_from - extract(dow from p_from)::int)) / 7) % greatest(p_every, 1) = 0
   order by 1 limit 40
$$;

-- A client asks for a repeating visit at the same time of day.
create or replace function public.porchlight_site_series_request(p jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare s public.porchlight_sites; first public.porchlight_site_requests; d date; t timestamptz; tok uuid; clock time; f date; u date;
  days int[]; every int; sid uuid := gen_random_uuid(); n int := 0; skipped jsonb := '[]'::jsonb;
begin
  select * into s from public.porchlight_sites where slug = lower(p->>'slug') and published and status = 'active';
  if s.id is null then raise exception 'This page is not taking requests.'; end if;
  clock := ((p->>'start_at')::timestamptz at time zone 'America/New_York')::time;
  f := ((p->>'start_at')::timestamptz at time zone 'America/New_York')::date;
  u := (p->>'until')::date; every := coalesce((p->>'every')::int, 1);
  days := array(select jsonb_array_elements_text(p->'days')::int);
  if u is null or u <= f or cardinality(days) = 0 or every not in (1, 2) then raise exception 'Choose the days and an end date.'; end if;
  for d in select * from public.porchlight_site_series_days(f, u, every, days) loop
    t := (d + clock) at time zone 'America/New_York';
    if not exists (select 1 from public.porchlight_site_open_times(s.id, (p->>'service_id')::uuid, d) o where o = t) then
      skipped := skipped || to_jsonb(d); continue;
    end if;
    if tok is null then
      tok := public.porchlight_site_request(p || jsonb_build_object('start_at', t));
      update public.porchlight_site_requests set series_id = sid where pay_token = tok returning * into first;
    else
      insert into public.porchlight_site_requests (site_id, service_id, service_name, price_cents, fee_cents, total_cents, start_at, end_at,
          client_name, client_email, client_phone, address, pet_notes, status, stripe_account_id, series_id)
        values (first.site_id, first.service_id, first.service_name, first.price_cents, first.fee_cents, first.total_cents,
          t, t + (first.end_at - first.start_at), first.client_name, first.client_email, first.client_phone, first.address, first.pet_notes,
          'pending', first.stripe_account_id, sid);
    end if;
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'None of those dates are open at that time.'; end if;
  return jsonb_build_object('token', tok, 'count', n, 'skipped', skipped);
end $$;

-- A sitter sets up visits for one of their clients. The client has to save a card before any are booked.
create or replace function public.porchlight_site_series_create(p jsonb)
returns int language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); s public.porchlight_sites; c public.porchlight_site_clients; v public.porchlight_site_services;
  pct int; fee int; d date; t timestamptz; fin timestamptz; clock time; f date; u date; days int[]; every int; ser uuid := gen_random_uuid(); n int := 0; tok uuid;
begin
  select * into s from public.porchlight_sites where id = sid and status = 'active';
  if s.id is null then raise exception 'Create your page first.'; end if;
  if not s.published or not s.charges_enabled then raise exception 'Publish your page and connect Stripe first, so your client can save a card.'; end if;
  select * into c from public.porchlight_site_clients where id = (p->>'client_id')::uuid and site_id = sid;
  select * into v from public.porchlight_site_services where id = (p->>'service_id')::uuid and site_id = sid and active;
  if c.id is null or v.id is null then raise exception 'Choose a client and a service.'; end if;
  if c.email = '' or coalesce(c.phone, '') = '' or coalesce(c.address, '') = '' then raise exception 'Add this client''s email, phone and address first.'; end if;
  f := (p->>'from')::date; u := (p->>'until')::date; clock := (p->>'time')::time; every := coalesce((p->>'every')::int, 1);
  days := array(select jsonb_array_elements_text(p->'days')::int);
  if f is null or u is null or clock is null or u < f or cardinality(days) = 0 or every not in (1, 2) then raise exception 'Choose the days, time and dates.'; end if;
  if (select count(distinct series_id) from public.porchlight_site_requests where site_id = sid and proposed_by = 'sitter' and created_at > now() - interval '1 day') >= 20 then
    raise exception 'That is the limit for today.';
  end if;
  select fee_pct into pct from public.porchlight_site_settings where id = 'main';
  fee := round(v.price_cents * pct / 100.0)::int;
  for d in select * from public.porchlight_site_series_days(f, u, every, days) loop
    t := (d + clock) at time zone 'America/New_York';
    fin := case when v.overnight then (d + 1 + time '08:00') at time zone 'America/New_York' else t + make_interval(mins => v.duration_minutes) end;
    if t <= now() + interval '2 hours' or exists (select 1 from public.porchlight_site_requests r where r.site_id = sid
         and r.status in ('accepted', 'paid', 'completed') and r.start_at < fin and r.end_at > t) then continue; end if;
    insert into public.porchlight_site_requests (site_id, service_id, service_name, price_cents, fee_cents, total_cents, start_at, end_at,
        client_name, client_email, client_phone, address, status, stripe_account_id, series_id, proposed_by)
      values (sid, v.id, v.name, v.price_cents, fee, v.price_cents + public.porchlight_site_client_fee(v.price_cents, pct, s.fee_payer), t, fin,
        c.name, c.email, c.phone, c.address, 'pending', s.stripe_account_id, ser, 'sitter')
      returning pay_token into tok;
    if n = 0 then
      insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values (c.email, coalesce(s.contact_email, s.owner_email),
        regexp_replace(s.business_name, '[\r\n]+', ' ', 'g') || ' set up visits for you',
        'Review the dates and save a card or Cash App to book them. Nothing is booked or charged until you do.' || E'\n\n'
        || 'https://porchlightpetcare.com/' || s.slug || '?pay=' || tok || E'\n\nKeep this link private.');
    end if;
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'None of those times are free.'; end if;
  return n;
end $$;

-- For the edge function only: one saved card covers every unpaid visit in the series.
create or replace function public.porchlight_site_series_card_saved(p_request uuid, p_method text, p_customer text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare r public.porchlight_site_requests; s public.porchlight_sites; n int; mine boolean;
begin
  select * into r from public.porchlight_site_requests where id = p_request;
  if r.series_id is null then return; end if;
  perform pg_advisory_xact_lock(hashtext('porchlight-site-' || r.site_id::text));
  select * into s from public.porchlight_sites where id = r.site_id;
  update public.porchlight_site_requests set stripe_payment_method_id = p_method, stripe_customer_id = p_customer, charge_error = null
   where series_id = r.series_id and status in ('requested', 'accepted');
  mine := r.proposed_by = 'sitter';
  update public.porchlight_site_requests q set stripe_payment_method_id = p_method, stripe_customer_id = p_customer, consent_at = now(),
     status = case when not mine then 'requested'
                   when exists (select 1 from public.porchlight_site_requests o where o.site_id = q.site_id and o.id <> q.id
                        and o.status in ('accepted', 'paid', 'completed') and o.start_at < q.end_at and o.end_at > q.start_at) then 'declined'
                   else 'accepted' end,
     charge_after = q.start_at - interval '72 hours'
   where q.series_id = r.series_id and q.status = 'pending' and q.start_at > now();
  get diagnostics n = row_count;
  if n > 0 then
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values
      (s.owner_email, r.client_email, case when mine then 'Card saved: ' else 'New repeating request: ' end || r.client_name,
       r.client_name || case when mine then ' saved a card for the ' else ' asked for ' end || n || ' visits (' || r.service_name || E').\n\nhttps://porchlightpetcare.com/my-site'),
      (r.client_email, coalesce(s.contact_email, s.owner_email), 'Your repeating visits', n || ' visits (' || r.service_name || ')'
       || case when mine then ' are booked.' else ' were sent to your sitter.' end
       || E' Each one is charged about 3 days before it, never all at once.\n\nView or cancel:\nhttps://porchlightpetcare.com/' || s.slug || '?pay=' || r.pay_token);
  end if;
end $$;

-- The sitter answers a whole series. Visits that now clash are declined.
create or replace function public.porchlight_site_series_answer(p_series uuid, p_accept boolean)
returns int language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); r public.porchlight_site_requests; s public.porchlight_sites; n int := 0; total int := 0; ok boolean;
begin
  if sid is null then raise exception 'Please sign in.'; end if;
  perform pg_advisory_xact_lock(hashtext('porchlight-site-' || sid::text));
  for r in select * from public.porchlight_site_requests where series_id = p_series and site_id = sid and status = 'requested' order by start_at loop
    total := total + 1;
    ok := p_accept and r.start_at > now() and not exists (select 1 from public.porchlight_site_requests o where o.site_id = sid and o.id <> r.id
            and o.status in ('accepted', 'paid', 'completed') and o.start_at < r.end_at and o.end_at > r.start_at);
    update public.porchlight_site_requests set status = case when ok then 'accepted' else 'declined' end, charge_after = r.start_at - interval '72 hours' where id = r.id;
    if ok then n := n + 1; end if;
  end loop;
  if total = 0 then raise exception 'There is nothing waiting in that series.'; end if;
  select * into s from public.porchlight_sites where id = sid;
  insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values (r.client_email, coalesce(s.contact_email, s.owner_email), 'Your repeating visits',
    case when n = 0 then 'Your sitter declined these visits. You have not been charged.'
         else 'Your sitter accepted ' || n || ' of ' || total || E' visits. Each is charged about 3 days before it.\n\nView or cancel:\nhttps://porchlightpetcare.com/' || s.slug || '?pay=' || r.pay_token end);
  return n;
end $$;

create or replace function public.porchlight_site_pay_info(p_token uuid)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('business_name', s.business_name, 'slug', s.slug, 'service_name', r.service_name, 'start_at', r.start_at,
           'price_cents', r.price_cents, 'fee_cents', r.total_cents - r.price_cents, 'total_cents', r.total_cents, 'status', r.status,
           'needs_card', r.status = 'pending' or (r.status = 'accepted' and (r.stripe_payment_method_id is null or r.charge_error is not null)),
           'can_cancel', r.status in ('pending', 'requested', 'accepted', 'paid') and r.start_at > now(),
           'refund_if_cancelled', case when r.status <> 'paid' then null when r.start_at >= now() + interval '48 hours' then r.price_cents else 0 end,
           'cancelled_by', r.cancelled_by, 'refund_cents', r.refund_cents, 'proposed_by', r.proposed_by,
           'charge_after', case when r.status = 'accepted' and r.charge_after > now() then r.charge_after end,
           'series', case when r.series_id is not null then (select jsonb_agg(jsonb_build_object('token', q.pay_token, 'start_at', q.start_at, 'status', q.status) order by q.start_at)
                        from public.porchlight_site_requests q where q.series_id = r.series_id) end)
    from public.porchlight_site_requests r join public.porchlight_sites s on s.id = r.site_id
   where r.pay_token = p_token
$$;

create or replace function public.porchlight_site_crm()
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(to_jsonb(c) - 'site_id' || jsonb_build_object(
      'pets', coalesce((select jsonb_agg(to_jsonb(p) - 'client_id' order by p.created_at) from public.porchlight_site_pets p where p.client_id = c.id), '[]'::jsonb),
      'visits', coalesce((select jsonb_agg(jsonb_build_object('service_name', v.service_name, 'start_at', v.start_at, 'status', v.status, 'pet_notes', v.pet_notes) order by v.start_at desc)
          from (select * from public.porchlight_site_requests r where r.site_id = c.site_id and c.email <> '' and lower(r.client_email) = lower(c.email)
                 and (r.status <> 'pending' or r.proposed_by = 'sitter') order by r.start_at desc limit 60) v), '[]'::jsonb)) order by lower(c.name)), '[]'::jsonb)
    from public.porchlight_site_clients c where c.site_id = public.porchlight_my_site_id()
$$;

create or replace function public.porchlight_site_client_save(p jsonb)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); cid uuid := nullif(p->>'id', '')::uuid;
  nm text := trim(coalesce(p->>'name', '')); em text := lower(trim(coalesce(p->>'email', '')));
begin
  if sid is null then raise exception 'Create your page first.'; end if;
  if nm = '' then raise exception 'Enter the client''s name.'; end if;
  if em <> '' and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Check the email address.'; end if;
  if exists (select 1 from public.porchlight_site_clients where site_id = sid and em <> '' and lower(email) = em and id is distinct from cid) then
    raise exception 'You already have a client with that email.';
  end if;
  if cid is null then
    if (select count(*) from public.porchlight_site_clients where site_id = sid) >= 1000 then raise exception 'Client list is full.'; end if;
    insert into public.porchlight_site_clients (site_id, name, email, phone, address, notes)
      values (sid, left(nm, 120), left(em, 200), left(p->>'phone', 40), left(p->>'address', 300), left(p->>'notes', 3000)) returning id into cid;
  else
    update public.porchlight_site_clients set name = left(nm, 120), email = left(em, 200), phone = left(p->>'phone', 40),
      address = left(p->>'address', 300), notes = left(p->>'notes', 3000) where id = cid and site_id = sid;
  end if;
  return cid;
end $$;

create or replace function public.porchlight_site_client_delete(p_id uuid)
returns void language sql security definer set search_path to 'public' as $$
  delete from public.porchlight_site_clients where id = p_id and site_id = public.porchlight_my_site_id()
$$;

create or replace function public.porchlight_site_pet_save(p jsonb)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); pid uuid := nullif(p->>'id', '')::uuid; cid uuid := (p->>'client_id')::uuid;
  nm text := trim(coalesce(p->>'name', ''));
begin
  if not exists (select 1 from public.porchlight_site_clients where id = cid and site_id = sid) then raise exception 'Client not found.'; end if;
  if coalesce((p->>'remove')::boolean, false) then delete from public.porchlight_site_pets where id = pid and client_id = cid; return; end if;
  if nm = '' then raise exception 'Enter the pet''s name.'; end if;
  if pid is null then
    if (select count(*) from public.porchlight_site_pets where client_id = cid) >= 30 then raise exception 'That is the most pets for one client.'; end if;
    insert into public.porchlight_site_pets (client_id, name) values (cid, left(nm, 80)) returning id into pid;
  end if;
  update public.porchlight_site_pets set name = left(nm, 80), species = left(p->>'species', 60), breed = left(p->>'breed', 80), age = left(p->>'age', 40),
    feeding = left(p->>'feeding', 1000), medications = left(p->>'medications', 1000), vet = left(p->>'vet', 300), notes = left(p->>'notes', 1000)
   where id = pid and client_id = cid;
end $$;

do $$ declare f text; begin
  foreach f in array array['porchlight_site_series_create(jsonb)','porchlight_site_series_answer(uuid,boolean)','porchlight_site_crm()',
      'porchlight_site_client_save(jsonb)','porchlight_site_client_delete(uuid)','porchlight_site_pet_save(jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  revoke all on function public.porchlight_site_series_card_saved(uuid,text,text) from public, anon, authenticated;
  grant execute on function public.porchlight_site_series_card_saved(uuid,text,text) to service_role;
  grant execute on function public.porchlight_site_series_request(jsonb) to anon, authenticated;
end $$;
