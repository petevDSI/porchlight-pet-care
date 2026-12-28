-- Sitter sites: each sitter runs their own page at /<slug>. Separate from the marketplace tables.
-- No direct table access from the web: everything goes through the functions below.

create table if not exists public.porchlight_site_settings (
  id text primary key,
  fee_pct integer not null default 10 check (fee_pct between 0 and 30),
  signups_open boolean not null default false
);
insert into public.porchlight_site_settings (id) values ('main') on conflict do nothing;

create table if not exists public.porchlight_sites (
  id uuid primary key default gen_random_uuid(),
  owner_email text not null,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  business_name text not null,
  headline text, about text, area text, contact_email text, photo_path text,
  color text not null default '#14233B' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  published boolean not null default false,
  status text not null default 'active' check (status in ('active', 'suspended')),
  stripe_account_id text,
  charges_enabled boolean not null default false,
  terms_accepted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists porchlight_sites_owner_idx on public.porchlight_sites (lower(owner_email));

create table if not exists public.porchlight_site_services (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.porchlight_sites (id) on delete cascade,
  name text not null,
  description text,
  price_cents integer not null check (price_cents between 500 and 200000),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.porchlight_site_requests (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.porchlight_sites (id) on delete cascade,
  service_id uuid not null references public.porchlight_site_services (id),
  service_name text not null,
  price_cents integer not null,
  fee_cents integer not null,
  total_cents integer not null,
  start_at timestamptz not null,
  client_name text not null, client_email text not null, client_phone text not null,
  address text not null, pet_notes text,
  status text not null default 'requested' check (status in ('requested', 'accepted', 'declined', 'cancelled', 'paid', 'completed')),
  pay_token uuid not null unique default gen_random_uuid(),
  stripe_session_id text,
  paid_at timestamptz,
  consent_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists porchlight_site_requests_site_idx on public.porchlight_site_requests (site_id, created_at desc);

do $$ declare t text; begin
  foreach t in array array['porchlight_site_settings','porchlight_sites','porchlight_site_services','porchlight_site_requests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

create or replace function public.porchlight_my_site_id()
returns uuid language sql stable security definer set search_path to 'public' as $$
  select id from public.porchlight_sites
   where lower(owner_email) = public.porchlight_my_email() and public.porchlight_my_email() <> ''
$$;

-- What a visitor sees. Unpublished or suspended pages are visible only to their owner (preview).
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
        'price_cents', v.price_cents, 'total_cents', v.price_cents + round(v.price_cents * pct / 100.0)::int) order by v.created_at)
      from public.porchlight_site_services v where v.site_id = s.id and v.active), '[]'::jsonb));
end $$;

-- A client asks for a visit. Prices come from the database, never from the browser.
create or replace function public.porchlight_site_request(p jsonb)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare s public.porchlight_sites; v public.porchlight_site_services; pct int; fee int; t timestamptz; rid uuid;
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
  if t is null or t < now() or t > now() + interval '1 year' then raise exception 'Pick a date and time in the next year.'; end if;
  perform pg_advisory_xact_lock(hashtext('porchlight-site-' || s.id::text));
  if (select count(*) from public.porchlight_site_requests where site_id = s.id and client_email = em and status = 'requested') >= 5
     or (select count(*) from public.porchlight_site_requests where site_id = s.id and created_at > now() - interval '1 day') >= 50 then
    raise exception 'There are already several requests waiting. Please contact the sitter directly.';
  end if;
  select fee_pct into pct from public.porchlight_site_settings where id = 'main';
  fee := round(v.price_cents * pct / 100.0)::int;
  insert into public.porchlight_site_requests (site_id, service_id, service_name, price_cents, fee_cents, total_cents, start_at,
      client_name, client_email, client_phone, address, pet_notes)
    values (s.id, v.id, v.name, v.price_cents, fee, v.price_cents + fee, t, nm, em, ph, ad, notes)
    returning id into rid;
  return rid;
end $$;

-- What the payment page shows to whoever holds the private link.
create or replace function public.porchlight_site_pay_info(p_token uuid)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('business_name', s.business_name, 'slug', s.slug, 'service_name', r.service_name, 'start_at', r.start_at,
           'price_cents', r.price_cents, 'fee_cents', r.fee_cents, 'total_cents', r.total_cents, 'status', r.status,
           'can_pay', r.status = 'accepted' and s.charges_enabled and s.status = 'active')
    from public.porchlight_site_requests r join public.porchlight_sites s on s.id = r.site_id
   where r.pay_token = p_token
$$;

-- ---------------------------------------------------------------- the sitter's own dashboard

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
    'requests', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc)
               from (select * from public.porchlight_site_requests where site_id = sid order by created_at desc limit 200) r), '[]'::jsonb));
end $$;

create or replace function public.porchlight_site_save(p jsonb)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare
  sid uuid := public.porchlight_my_site_id(); me text := public.porchlight_my_email();
  new_slug text := lower(trim(coalesce(p->>'slug', ''))); nm text := trim(coalesce(p->>'business_name', ''));
  col text := coalesce(nullif(p->>'color', ''), '#14233B');
  reserved constant text[] := array['about','admin','api','area-map','areas','assets','become-a-pet-sitter','blog','help','index','intake',
    'legal','login','my-site','pay','portal','porchlight','quote','robots','services','signup','site','sitemap','sitter-application','support','testimonials'];
begin
  if me = '' then raise exception 'Please sign in.'; end if;
  if nm = '' or length(nm) > 80 then raise exception 'Enter your business name (80 characters at most).'; end if;
  if new_slug !~ '^[a-z0-9][a-z0-9-]{2,39}$' then raise exception 'Your page name needs 3 to 40 letters, numbers or dashes.'; end if;
  if new_slug = any (reserved) then raise exception 'That page name is reserved. Please choose another.'; end if;
  if exists (select 1 from public.porchlight_sites where slug = new_slug and id is distinct from sid) then
    raise exception 'That page name is taken.';
  end if;
  if col !~ '^#[0-9A-Fa-f]{6}$' then raise exception 'Choose a color.'; end if;
  if length(coalesce(p->>'headline', '')) > 140 or length(coalesce(p->>'about', '')) > 3000
     or length(coalesce(p->>'area', '')) > 200 or length(coalesce(p->>'contact_email', '')) > 200 then
    raise exception 'One of the fields is too long.';
  end if;
  if sid is null then
    if not (public.porchlight_is_staff() or (select signups_open from public.porchlight_site_settings where id = 'main')) then
      raise exception 'New sites are not open yet.';
    end if;
    if coalesce((p->>'accept_terms')::boolean, false) is not true then raise exception 'Please accept the terms.'; end if;
    insert into public.porchlight_sites (owner_email, slug, business_name, color) values (me, new_slug, nm, col) returning id into sid;
  end if;
  update public.porchlight_sites set slug = new_slug, business_name = nm, color = col,
      headline = nullif(trim(p->>'headline'), ''), about = nullif(trim(p->>'about'), ''), area = nullif(trim(p->>'area'), ''),
      contact_email = nullif(trim(p->>'contact_email'), ''),
      published = coalesce((p->>'published')::boolean, published), updated_at = now()
    where id = sid;
  return sid;
end $$;

create or replace function public.porchlight_site_set_photo(p_path text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id();
begin
  if sid is null then raise exception 'Create your site first.'; end if;
  if p_path is not null and (p_path not like sid::text || '/%' or length(p_path) > 200) then raise exception 'That photo is not in your folder.'; end if;
  update public.porchlight_sites set photo_path = p_path, updated_at = now() where id = sid;
end $$;

create or replace function public.porchlight_site_service_save(p jsonb)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); vid uuid := nullif(p->>'id', '')::uuid;
  nm text := trim(coalesce(p->>'name', '')); cents int := (p->>'price_cents')::int;
begin
  if sid is null then raise exception 'Create your site first.'; end if;
  if vid is not null and coalesce((p->>'remove')::boolean, false) then
    update public.porchlight_site_services set active = false where id = vid and site_id = sid;
    if not found then raise exception 'Service not found.'; end if;
    return vid;
  end if;
  if nm = '' or length(nm) > 80 or length(coalesce(p->>'description', '')) > 300 then raise exception 'Give the service a short name.'; end if;
  if cents is null or cents not between 500 and 200000 then raise exception 'Prices must be between $5 and $2,000.'; end if;
  if vid is null then
    if (select count(*) from public.porchlight_site_services where site_id = sid and active) >= 20 then raise exception 'You can list up to 20 services.'; end if;
    insert into public.porchlight_site_services (site_id, name, description, price_cents)
      values (sid, nm, nullif(trim(p->>'description'), ''), cents) returning id into vid;
  else
    update public.porchlight_site_services set name = nm, description = nullif(trim(p->>'description'), ''), price_cents = cents
      where id = vid and site_id = sid;
    if not found then raise exception 'Service not found.'; end if;
  end if;
  return vid;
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
  update public.porchlight_site_requests set status = p_status where id = p_request;
end $$;

do $$ declare f text; begin
  foreach f in array array['porchlight_my_site_id()','porchlight_site_mine()','porchlight_site_save(jsonb)','porchlight_site_set_photo(text)',
      'porchlight_site_service_save(jsonb)','porchlight_site_set_status(uuid,text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['porchlight_site_public(text)','porchlight_site_request(jsonb)','porchlight_site_pay_info(uuid)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
