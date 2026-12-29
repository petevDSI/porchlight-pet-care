-- Private bucket for sitter-page visit photos: <site id>/<visit id>/<file>. Only that sitter can read or write directly;
-- clients get short-lived links from the porchlight-sites function, using their private visit link.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('porchlight-site-visits', 'porchlight-site-visits', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "site owner manages own visit photos" on storage.objects;
create policy "site owner manages own visit photos" on storage.objects
  for all to authenticated
  using (bucket_id = 'porchlight-site-visits' and (storage.foldername(name))[1] = public.porchlight_my_site_id()::text)
  with check (bucket_id = 'porchlight-site-visits' and (storage.foldername(name))[1] = public.porchlight_my_site_id()::text);
