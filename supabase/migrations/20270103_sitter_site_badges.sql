-- Badges for sitter pages. A sitter uploads proof or asks for a check; only staff can turn a badge on.
create table if not exists public.porchlight_site_documents (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.porchlight_sites (id) on delete cascade,
  kind text not null check (kind in ('insurance', 'bond')),
  path text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'replaced')),
  expires_on date,
  note text,
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by text,
  check (status <> 'approved' or expires_on is not null)
);
create index if not exists porchlight_site_documents_site_idx on public.porchlight_site_documents (site_id, kind);

create table if not exists public.porchlight_site_checks (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.porchlight_sites (id) on delete cascade,
  status text not null default 'requested' check (status in ('requested', 'passed', 'not_passed')),
  authorized_at timestamptz not null default now(),
  authorization_text text not null,
  passed_on date,
  reviewed_at timestamptz,
  reviewed_by text
);
create unique index if not exists porchlight_site_checks_open_idx on public.porchlight_site_checks (site_id) where status = 'requested';

do $$ declare t text; begin
  foreach t in array array['porchlight_site_documents','porchlight_site_checks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('porchlight-site-docs', 'porchlight-site-docs', false, 10485760, array['application/pdf','image/jpeg','image/png'])
on conflict (id) do nothing;

-- Owners may add and read their own files, never change or delete them. Staff may read all.
drop policy if exists "site owner adds own documents" on storage.objects;
create policy "site owner adds own documents" on storage.objects for insert to authenticated
  with check (bucket_id = 'porchlight-site-docs' and (storage.foldername(name))[1] = public.porchlight_my_site_id()::text);
drop policy if exists "site documents readable by owner and staff" on storage.objects;
create policy "site documents readable by owner and staff" on storage.objects for select to authenticated
  using (bucket_id = 'porchlight-site-docs' and (public.porchlight_is_staff() or (storage.foldername(name))[1] = public.porchlight_my_site_id()::text));

create or replace function public.porchlight_site_doc_submit(p_kind text, p_path text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id();
begin
  if sid is null then raise exception 'Create your page first.'; end if;
  if p_path is null or p_path not like sid::text || '/%' then raise exception 'That file could not be saved.'; end if;
  update public.porchlight_site_documents set status = 'replaced' where site_id = sid and kind = p_kind and status = 'pending';
  insert into public.porchlight_site_documents (site_id, kind, path) values (sid, p_kind, p_path);
end $$;

create or replace function public.porchlight_site_check_request(p_authorize boolean)
returns void language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id();
begin
  if sid is null then raise exception 'Create your page first.'; end if;
  if p_authorize is not true then raise exception 'Please check the authorization box.'; end if;
  if exists (select 1 from public.porchlight_site_checks where site_id = sid and status = 'requested') then
    raise exception 'You already have a request waiting.';
  end if;
  insert into public.porchlight_site_checks (site_id, authorization_text)
  values (sid, 'I have read the Background Check Disclosure and authorize Porchlight and its consumer reporting agency to obtain a background report about me.');
end $$;

-- The badges that are good today. Insurance and bond lapse on the certificate date; a check lasts 12 months.
create or replace function public.porchlight_site_badge_list(p_site uuid)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'insurance', (select max(expires_on) from public.porchlight_site_documents where site_id = p_site and kind = 'insurance' and status = 'approved' and expires_on >= current_date),
    'bond', (select max(expires_on) from public.porchlight_site_documents where site_id = p_site and kind = 'bond' and status = 'approved' and expires_on >= current_date),
    'background', (select max(passed_on) from public.porchlight_site_checks where site_id = p_site and status = 'passed' and passed_on > current_date - interval '12 months'))
$$;

create or replace function public.porchlight_site_badges(p_slug text)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select public.porchlight_site_badge_list(s.id) from public.porchlight_sites s
   where s.slug = lower(p_slug) and ((s.published and s.status = 'active') or s.id = public.porchlight_my_site_id())
$$;

create or replace function public.porchlight_site_badges_mine()
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('badges', public.porchlight_site_badge_list(public.porchlight_my_site_id()),
    'documents', coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'status', status, 'expires_on', expires_on, 'note', note) order by submitted_at desc)
       from public.porchlight_site_documents where site_id = public.porchlight_my_site_id() and status <> 'replaced'), '[]'::jsonb),
    'check_status', (select status from public.porchlight_site_checks where site_id = public.porchlight_my_site_id() order by authorized_at desc limit 1))
$$;

create or replace function public.porchlight_badge_queue()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.porchlight_is_staff() then raise exception 'Not allowed.'; end if;
  return jsonb_build_object(
    'documents', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'path', d.path, 'business', s.business_name, 'email', s.owner_email) order by d.submitted_at)
       from public.porchlight_site_documents d join public.porchlight_sites s on s.id = d.site_id where d.status = 'pending'), '[]'::jsonb),
    'checks', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'business', s.business_name, 'email', s.owner_email, 'asked', c.authorized_at) order by c.authorized_at)
       from public.porchlight_site_checks c join public.porchlight_sites s on s.id = c.site_id where c.status = 'requested'), '[]'::jsonb));
end $$;

create or replace function public.porchlight_badge_review_doc(p_id uuid, p_approve boolean, p_expires date, p_note text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.porchlight_is_staff() then raise exception 'Not allowed.'; end if;
  if p_approve and (p_expires is null or p_expires < current_date) then raise exception 'Enter the date the certificate runs out.'; end if;
  update public.porchlight_site_documents set status = case when p_approve then 'approved' else 'rejected' end,
    expires_on = case when p_approve then p_expires end, note = left(p_note, 300), reviewed_at = now(), reviewed_by = public.porchlight_my_email()
   where id = p_id and status = 'pending';
end $$;

create or replace function public.porchlight_badge_review_check(p_id uuid, p_passed boolean)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.porchlight_is_staff() then raise exception 'Not allowed.'; end if;
  update public.porchlight_site_checks set status = case when p_passed then 'passed' else 'not_passed' end,
    passed_on = case when p_passed then current_date end, reviewed_at = now(), reviewed_by = public.porchlight_my_email()
   where id = p_id and status = 'requested';
end $$;

do $$ declare f text; begin
  foreach f in array array['porchlight_site_doc_submit(text,text)','porchlight_site_check_request(boolean)','porchlight_site_badges_mine()',
      'porchlight_badge_queue()','porchlight_badge_review_doc(uuid,boolean,date,text)','porchlight_badge_review_check(uuid,boolean)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  revoke all on function public.porchlight_site_badge_list(uuid) from public, anon, authenticated;
  grant execute on function public.porchlight_site_badges(text) to anon, authenticated;
end $$;
