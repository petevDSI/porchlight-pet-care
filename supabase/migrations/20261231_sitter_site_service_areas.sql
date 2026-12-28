-- Sitter sites: each sitter lists the ZIP codes they serve. An empty list means no limit.
alter table public.porchlight_sites add column if not exists zips text[] not null default '{}';

create or replace function public.porchlight_site_zips_save(p_zips text)
returns text[] language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); parts text[]; out_zips text[];
begin
  if sid is null then raise exception 'Create your site first.'; end if;
  parts := array_remove(regexp_split_to_array(coalesce(p_zips, ''), '[\s,;]+'), '');
  if exists (select 1 from unnest(parts) x where x !~ '^[0-9]{5}$') then raise exception 'Enter 5-digit ZIP codes, separated by commas.'; end if;
  select coalesce(array_agg(distinct x order by x), '{}') into out_zips from unnest(parts) x;
  if cardinality(out_zips) > 100 then raise exception 'You can list up to 100 ZIP codes.'; end if;
  update public.porchlight_sites set zips = out_zips, updated_at = now() where id = sid;
  return out_zips;
end $$;
revoke all on function public.porchlight_site_zips_save(text) from public, anon;
grant execute on function public.porchlight_site_zips_save(text) to authenticated;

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
  z text := left(trim(coalesce(p->>'zip', '')), 5);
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
  if cardinality(s.zips) > 0 and not (z = any (s.zips)) then
    raise exception 'That ZIP code is outside the area this sitter serves.';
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
    values (s.id, v.id, v.name, v.price_cents, fee, v.price_cents + fee, t, fin, nm, em, ph,
      case when z ~ '^[0-9]{5}$' and position(z in ad) = 0 then ad || ' ' || z else ad end, notes)
    returning id into rid;
  return rid;
end $$;
