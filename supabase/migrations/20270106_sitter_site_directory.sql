-- Public list of live sitter pages (only what each page already shows), used for "sitters near you" and the sitemap.
create or replace function public.porchlight_site_directory()
returns table (slug text, business_name text, area text, zips text[])
language sql stable security definer set search_path to 'public' as $$
  select s.slug, s.business_name, s.area, s.zips from public.porchlight_sites s
  where s.published and s.status = 'active' order by s.created_at limit 2000
$$;
revoke all on function public.porchlight_site_directory() from public;
grant execute on function public.porchlight_site_directory() to anon, authenticated;
