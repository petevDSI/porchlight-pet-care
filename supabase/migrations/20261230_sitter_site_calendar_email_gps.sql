-- Sitter sites: availability calendar, automatic emails (outbox) and GPS walk tracking. All times are Eastern.

alter table public.porchlight_site_services
  add column if not exists duration_minutes integer not null default 30 check (duration_minutes between 15 and 720),
  add column if not exists overnight boolean not null default false;   -- overnight = 6 pm to 8 am
alter table public.porchlight_site_requests add column if not exists end_at timestamptz;
update public.porchlight_site_requests set end_at = start_at + interval '30 minutes' where end_at is null;

create table if not exists public.porchlight_site_hours (
  site_id uuid not null references public.porchlight_sites (id) on delete cascade,
  dow integer not null check (dow between 0 and 6),   -- 0 = Sunday
  start_time time not null, end_time time not null check (end_time > start_time),
  primary key (site_id, dow)
);
create table if not exists public.porchlight_site_days_off (
  site_id uuid not null references public.porchlight_sites (id) on delete cascade,
  day date not null,
  primary key (site_id, day)
);
create table if not exists public.porchlight_site_emails (
  id bigint generated always as identity primary key,
  to_email text not null, reply_to text, subject text not null, body text not null,
  created_at timestamptz not null default now(),
  claimed_at timestamptz, sent_at timestamptz, attempts integer not null default 0
);
create table if not exists public.porchlight_site_walks (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.porchlight_site_requests (id) on delete cascade,
  started_at timestamptz not null default now(), ended_at timestamptz
);
create table if not exists public.porchlight_site_points (
  id bigint generated always as identity primary key,
  walk_id uuid not null references public.porchlight_site_walks (id) on delete cascade,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  at timestamptz not null default now()
);
create index if not exists porchlight_site_points_walk_idx on public.porchlight_site_points (walk_id, id);

do $$ declare t text; begin
  foreach t in array array['porchlight_site_hours','porchlight_site_days_off','porchlight_site_emails','porchlight_site_walks','porchlight_site_points'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- New sites start open every day 8 to 6; the sitter changes it on their page.
create or replace function public.porchlight_site_default_hours()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  insert into public.porchlight_site_hours select new.id, d, '08:00', '18:00' from generate_series(0, 6) d on conflict do nothing;
  return new;
end $$;
drop trigger if exists porchlight_site_default_hours on public.porchlight_sites;
create trigger porchlight_site_default_hours after insert on public.porchlight_sites
  for each row execute function public.porchlight_site_default_hours();
insert into public.porchlight_site_hours select s.id, d, '08:00', '18:00' from public.porchlight_sites s, generate_series(0, 6) d on conflict do nothing;

-- ---------------------------------------------------------------- availability

-- Open start times for one service on one day. Accepted and paid visits block the time.
create or replace function public.porchlight_site_open_times(p_site uuid, p_service uuid, p_day date)
returns setof timestamptz language sql stable security definer set search_path to 'public' as $$
  with v as (select * from public.porchlight_site_services where id = p_service and site_id = p_site and active),
  h as (select * from public.porchlight_site_hours where site_id = p_site and dow = extract(dow from p_day)::int
          and not exists (select 1 from public.porchlight_site_days_off o where o.site_id = p_site and o.day = p_day)),
  c as (
    select g at time zone 'America/New_York' as s,
           (g + make_interval(mins => v.duration_minutes)) at time zone 'America/New_York' as e
      from v, h, generate_series(p_day + h.start_time, p_day + h.end_time - make_interval(mins => v.duration_minutes), interval '30 minutes') g
     where not v.overnight and h.end_time - h.start_time >= make_interval(mins => v.duration_minutes)
    union all
    select (p_day + time '18:00') at time zone 'America/New_York', (p_day + 1 + time '08:00') at time zone 'America/New_York'
      from v, h where v.overnight)
  select c.s from c
   where c.s > now() + interval '2 hours' and p_day <= (now() at time zone 'America/New_York')::date + 90
     and not exists (select 1 from public.porchlight_site_requests r
            where r.site_id = p_site and r.status in ('accepted', 'paid', 'completed') and r.start_at < c.e and r.end_at > c.s)
   order by c.s
$$;

create or replace function public.porchlight_site_visible(p_slug text)
returns uuid language sql stable security definer set search_path to 'public' as $$
  select id from public.porchlight_sites
   where slug = lower(p_slug) and ((published and status = 'active') or id = public.porchlight_my_site_id())
$$;

create or replace function public.porchlight_site_open_days(p_slug text, p_service uuid, p_from date)
returns setof date language sql stable security definer set search_path to 'public' as $$
  select d::date from generate_series(p_from, p_from + 41, interval '1 day') d
   where exists (select 1 from public.porchlight_site_open_times(public.porchlight_site_visible(p_slug), p_service, d::date))
$$;

create or replace function public.porchlight_site_slots(p_slug text, p_service uuid, p_day date)
returns setof timestamptz language sql stable security definer set search_path to 'public' as $$
  select * from public.porchlight_site_open_times(public.porchlight_site_visible(p_slug), p_service, p_day)
$$;

create or replace function public.porchlight_site_hours_save(p jsonb)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); x jsonb;
begin
  if sid is null then raise exception 'Create your site first.'; end if;
  delete from public.porchlight_site_hours where site_id = sid;
  for x in select * from jsonb_array_elements(p) loop
    if (x->>'end')::time <= (x->>'start')::time then raise exception 'Closing time must be after opening time.'; end if;
    insert into public.porchlight_site_hours values (sid, (x->>'dow')::int, (x->>'start')::time, (x->>'end')::time);
  end loop;
end $$;

create or replace function public.porchlight_site_day_off(p_day date, p_off boolean)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id();
begin
  if sid is null then raise exception 'Create your site first.'; end if;
  if p_off then insert into public.porchlight_site_days_off values (sid, p_day) on conflict do nothing;
  else delete from public.porchlight_site_days_off where site_id = sid and day = p_day; end if;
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
    'area', s.area, 'contact_email', s.contact_email, 'photo_path', s.photo_path, 'color', s.color,
    'live', s.published and s.status = 'active', 'fee_pct', pct,
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'description', v.description,
        'price_cents', v.price_cents, 'duration_minutes', v.duration_minutes, 'overnight', v.overnight, 'total_cents', v.price_cents + round(v.price_cents * pct / 100.0)::int) order by v.created_at)
      from public.porchlight_site_services v where v.site_id = s.id and v.active), '[]'::jsonb));
end $$;

create or replace function public.porchlight_site_request(p jsonb)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare s public.porchlight_sites; v public.porchlight_site_services; pct int; fee int; t timestamptz; fin timestamptz; rid uuid;
  nm text := trim(coalesce(p->>'name', '')); em text := lower(trim(coalesce(p->>'email', '')));
  ph text := trim(coalesce(p->>'phone', '')); ad text := trim(coalesce(p->>'address', ''));
  notes text := nullif(trim(coalesce(p->>'pet_notes', '')), '');
begin
  select * into s from public.porchlight_sites where slug = lower(p->>'slug') and published and status = 'active';
  if s.id is null then raise exception 'This page is not taking requests.'; end if;
  select * into v from public.porchlight_site_services where id = (p->>'service_id')::uuid and site_id = s.id and active;
  if v.id is null then raise exception 'Please choose a service.'; end if;
  if coalesce((p->>'agreed')::boolean, false) is not true then raise exception 'Please check the agreement box.'; end if;
  if nm = '' or ph = '' or ad = '' or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Name, email, phone and address are required.'; end if;
  if length(nm) > 120 or length(em) > 200 or length(ph) > 40 or length(ad) > 300 or length(coalesce(notes, '')) > 2000 then
    raise exception 'One of the fields is too long.';
  end if;
  t := (p->>'start_at')::timestamptz;
  perform pg_advisory_xact_lock(hashtext('porchlight-site-' || s.id::text));
  if (select count(*) from public.porchlight_site_requests where site_id = s.id and client_email = em and status = 'requested') >= 5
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
      client_name, client_email, client_phone, address, pet_notes)
    values (s.id, v.id, v.name, v.price_cents, fee, v.price_cents + fee, t, fin, nm, em, ph, ad, notes)
    returning id into rid;
  return rid;
end $$;

create or replace function public.porchlight_site_set_status(p_request uuid, p_status text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); cur text;
begin
  select status into cur from public.porchlight_site_requests where id = p_request and site_id = sid for update;
  if cur is null then raise exception 'Request not found.'; end if;
  if not ((cur = 'requested' and p_status in ('accepted', 'declined'))
       or (cur = 'accepted' and p_status = 'cancelled')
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

create or replace function public.porchlight_site_service_save(p jsonb)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); vid uuid := nullif(p->>'id', '')::uuid;
  nm text := trim(coalesce(p->>'name', '')); cents int := (p->>'price_cents')::int;
  mins int := coalesce((p->>'duration_minutes')::int, 30); night boolean := coalesce((p->>'overnight')::boolean, false);
begin
  if sid is null then raise exception 'Create your site first.'; end if;
  if vid is not null and coalesce((p->>'remove')::boolean, false) then
    update public.porchlight_site_services set active = false where id = vid and site_id = sid;
    if not found then raise exception 'Service not found.'; end if;
    return vid;
  end if;
  if nm = '' or length(nm) > 80 or length(coalesce(p->>'description', '')) > 300 then raise exception 'Give the service a short name.'; end if;
  if cents is null or cents not between 500 and 200000 then raise exception 'Prices must be between $5 and $2,000.'; end if;
  if mins not between 15 and 720 then raise exception 'Visit length must be 15 minutes to 12 hours.'; end if;
  if vid is null then
    if (select count(*) from public.porchlight_site_services where site_id = sid and active) >= 20 then raise exception 'You can list up to 20 services.'; end if;
    insert into public.porchlight_site_services (site_id, name, description, price_cents, duration_minutes, overnight)
      values (sid, nm, nullif(trim(p->>'description'), ''), cents, mins, night) returning id into vid;
  else
    update public.porchlight_site_services set name = nm, description = nullif(trim(p->>'description'), ''), price_cents = cents, duration_minutes = mins, overnight = night
      where id = vid and site_id = sid;
    if not found then raise exception 'Service not found.'; end if;
  end if;
  return vid;
end $$;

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
    'requests', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc)
               from (select * from public.porchlight_site_requests where site_id = sid order by created_at desc limit 200) r), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- automatic emails

create or replace function public.porchlight_site_queue_email()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare s public.porchlight_sites; biz text; whenx text; visit text; dash constant text := 'https://porchlightpetcare.com/my-site'; reply text;
begin
  if tg_op = 'UPDATE' and new.status = old.status then return new; end if;
  select * into s from public.porchlight_sites where id = new.site_id;
  biz := regexp_replace(s.business_name, '[\r\n]+', ' ', 'g');
  whenx := to_char(new.start_at at time zone 'America/New_York', 'FMDay, FMMonth FMDD "at" FMHH12:MI AM') || ' Eastern';
  visit := 'https://porchlightpetcare.com/' || s.slug || '?pay=' || new.pay_token;
  reply := coalesce(s.contact_email, s.owner_email);
  if tg_op = 'INSERT' then
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values
      (s.owner_email, new.client_email, 'New visit request: ' || new.service_name,
       new.client_name || ' asked for ' || new.service_name || ' on ' || whenx || E'.\n\nPhone: ' || new.client_phone || E'\nAccept or decline: ' || dash),
      (new.client_email, reply, 'Your request to ' || biz,
       'We sent your request for ' || new.service_name || ' on ' || whenx || ' to ' || biz || E'. Nothing is charged yet. You will get another email when the sitter answers.');
  elsif new.status = 'accepted' then
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values (new.client_email, reply, biz || ' accepted your request',
      new.service_name || ' on ' || whenx || E' is accepted.\n\nSee your visit and pay here:\n' || visit || E'\n\nKeep this link private.');
  elsif new.status in ('declined', 'cancelled') then
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values (new.client_email, reply, 'Your visit with ' || biz,
      'Your ' || new.service_name || ' on ' || whenx || ' was ' || new.status || E'. You have not been charged.');
  elsif new.status = 'paid' then
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values
      (new.client_email, reply, 'Payment received: ' || biz, 'Thank you. ' || new.service_name || ' on ' || whenx || E' is paid.\n\nYour visit page:\n' || visit),
      (s.owner_email, new.client_email, 'Paid: ' || new.client_name, new.client_name || ' paid for ' || new.service_name || ' on ' || whenx || E'.\n\n' || dash);
  end if;
  return new;
end $$;
drop trigger if exists porchlight_site_queue_email on public.porchlight_site_requests;
create trigger porchlight_site_queue_email after insert or update of status on public.porchlight_site_requests
  for each row execute function public.porchlight_site_queue_email();

-- For the edge function only: take unsent mail so two callers never send the same one.
create or replace function public.porchlight_site_email_claim()
returns setof public.porchlight_site_emails language sql security definer set search_path to 'public' as $$
  delete from public.porchlight_site_points where at < now() - interval '30 days';
  delete from public.porchlight_site_emails where created_at < now() - interval '30 days';
  update public.porchlight_site_emails set claimed_at = now(), attempts = attempts + 1
   where id in (select id from public.porchlight_site_emails
                 where sent_at is null and attempts < 3 and created_at > now() - interval '1 day'
                   and (claimed_at is null or claimed_at < now() - interval '5 minutes')
                 order by id limit 20 for update skip locked)
  returning *
$$;

-- ---------------------------------------------------------------- GPS walk tracking

create or replace function public.porchlight_site_walk_start(p_request uuid)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); r public.porchlight_site_requests; s public.porchlight_sites; wid uuid; first boolean;
begin
  select * into r from public.porchlight_site_requests where id = p_request and site_id = sid;
  if r.id is null then raise exception 'Request not found.'; end if;
  if r.status not in ('accepted', 'paid') then raise exception 'Accept the visit before tracking it.'; end if;
  if r.start_at > now() + interval '1 day' or r.end_at < now() - interval '1 day' then raise exception 'You can track a visit on the day it happens.'; end if;
  delete from public.porchlight_site_points where at < now() - interval '30 days';
  update public.porchlight_site_walks w set ended_at = now() from public.porchlight_site_requests q
   where q.id = w.request_id and q.site_id = sid and w.ended_at is null;
  first := not exists (select 1 from public.porchlight_site_walks where request_id = r.id);
  insert into public.porchlight_site_walks (request_id) values (r.id) returning id into wid;
  if first then
    select * into s from public.porchlight_sites where id = sid;
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values (r.client_email, coalesce(s.contact_email, s.owner_email),
      'Your visit has started', regexp_replace(s.business_name, '[\r\n]+', ' ', 'g') || E' started GPS tracking. Watch here:\nhttps://porchlightpetcare.com/'
      || s.slug || '?pay=' || r.pay_token || E'\n\nKeep this link private.');
  end if;
  return wid;
end $$;

create or replace function public.porchlight_site_walk_point(p_walk uuid, p_lat double precision, p_lng double precision)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not exists (select 1 from public.porchlight_site_walks w join public.porchlight_site_requests r on r.id = w.request_id
       where w.id = p_walk and r.site_id = public.porchlight_my_site_id() and w.ended_at is null and w.started_at > now() - interval '12 hours') then
    raise exception 'This walk has ended.';
  end if;
  if exists (select 1 from public.porchlight_site_points where walk_id = p_walk and at > now() - interval '5 seconds')
     or (select count(*) from public.porchlight_site_points where walk_id = p_walk) >= 5000 then return; end if;
  insert into public.porchlight_site_points (walk_id, lat, lng) values (p_walk, p_lat, p_lng);
end $$;

create or replace function public.porchlight_site_walk_end(p_walk uuid)
returns void language sql security definer set search_path to 'public' as $$
  update public.porchlight_site_walks w set ended_at = now() from public.porchlight_site_requests r
   where w.id = p_walk and r.id = w.request_id and r.site_id = public.porchlight_my_site_id() and w.ended_at is null
$$;

-- The client's private link shows the latest walk for their visit.
create or replace function public.porchlight_site_walk_view(p_token uuid)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('started_at', w.started_at, 'ended_at', w.ended_at,
           'live', w.ended_at is null and w.started_at > now() - interval '12 hours',
           'points', coalesce((select jsonb_agg(jsonb_build_array(p.lat, p.lng) order by p.id)
                       from public.porchlight_site_points p where p.walk_id = w.id and p.at > now() - interval '30 days'), '[]'::jsonb))
    from public.porchlight_site_walks w join public.porchlight_site_requests r on r.id = w.request_id
   where r.pay_token = p_token order by w.started_at desc limit 1
$$;

do $$ declare f text; begin
  foreach f in array array['porchlight_site_hours_save(jsonb)','porchlight_site_day_off(date,boolean)','porchlight_site_walk_start(uuid)',
      'porchlight_site_walk_point(uuid,double precision,double precision)','porchlight_site_walk_end(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['porchlight_site_open_days(text,uuid,date)','porchlight_site_slots(text,uuid,date)','porchlight_site_walk_view(uuid)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
  foreach f in array array['porchlight_site_open_times(uuid,uuid,date)','porchlight_site_visible(text)','porchlight_site_default_hours()',
      'porchlight_site_queue_email()','porchlight_site_email_claim()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.porchlight_site_email_claim() to service_role;
  end if;
end $$;
