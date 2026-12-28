-- Public bucket for the photo on a sitter's page. Owners write only inside their own folder (<site id>/...).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('porchlight-site-photos', 'porchlight-site-photos', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = 2097152, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "site owner manages own photos" on storage.objects;
create policy "site owner manages own photos" on storage.objects
  for all to authenticated
  using (bucket_id = 'porchlight-site-photos' and (storage.foldername(name))[1] = public.porchlight_my_site_id()::text)
  with check (bucket_id = 'porchlight-site-photos' and (storage.foldername(name))[1] = public.porchlight_my_site_id()::text);
