-- Sitter sites: each sitter's own logo, shown with their business name.
alter table public.porchlight_sites add column if not exists logo_path text;

create or replace function public.porchlight_site_set_logo(p_path text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id();
begin
  if sid is null then raise exception 'Create your site first.'; end if;
  if p_path is not null and (p_path not like sid::text || '/%' or length(p_path) > 200) then raise exception 'That photo is not in your folder.'; end if;
  update public.porchlight_sites set logo_path = p_path, updated_at = now() where id = sid;
end $$;
revoke all on function public.porchlight_site_set_logo(text) from public, anon;
grant execute on function public.porchlight_site_set_logo(text) to authenticated;

create or replace function public.porchlight_site_public(p_slug text)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare s public.porchlight_sites; pct int;
begin
  select * into s from public.porchlight_sites where slug = lower(p_slug);
  if s.id is null then return null; end if;
  if (not s.published or s.status <> 'active') and s.id is distinct from public.porchlight_my_site_id() then return null; end if;
  select fee_pct into pct from public.porchlight_site_settings where id = 'main';
  return jsonb_build_object('slug', s.slug, 'business_name', s.business_name, 'headline', s.headline, 'about', s.about,
    'area', s.area, 'zips', s.zips, 'contact_email', s.contact_email, 'photo_path', s.photo_path, 'logo_path', s.logo_path, 'color', s.color,
    'live', s.published and s.status = 'active', 'fee_pct', pct, 'fee_payer', s.fee_payer, 'can_book', s.charges_enabled,
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'description', v.description,
        'price_cents', v.price_cents, 'duration_minutes', v.duration_minutes, 'overnight', v.overnight,
        'total_cents', v.price_cents + public.porchlight_site_client_fee(v.price_cents, pct, s.fee_payer)) order by v.created_at)
      from public.porchlight_site_services v where v.site_id = s.id and v.active), '[]'::jsonb));
end $$;
