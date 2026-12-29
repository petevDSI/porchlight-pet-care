-- Pet owners keep their own details on each sitter's client list: pets, house instructions and entry codes.
-- Sitters see codes only around a paid visit, one visit at a time, and every view is logged.
alter table public.porchlight_site_clients add column if not exists house_notes text;
alter table public.porchlight_sites drop constraint if exists porchlight_sites_slug_my_pets;
alter table public.porchlight_sites add constraint porchlight_sites_slug_my_pets check (slug <> 'my-pets');

create table if not exists public.porchlight_site_access (
  client_id uuid primary key references public.porchlight_site_clients (id) on delete cascade,
  owner_email text not null,
  lockbox_code text, door_code text, alarm_code text, wifi text,
  updated_at timestamptz not null default now()
);
create table if not exists public.porchlight_site_access_log (
  id bigint generated always as identity primary key,
  client_id uuid not null references public.porchlight_site_clients (id) on delete cascade,
  request_id uuid not null,
  viewed_at timestamptz not null default now()
);
do $$ declare t text; begin
  foreach t in array array['porchlight_site_access','porchlight_site_access_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- If the email on a client record changes, the saved codes go. A sitter cannot re-point a record at themselves and read them.
create or replace function public.porchlight_site_access_guard()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if lower(new.email) is distinct from lower(old.email) then delete from public.porchlight_site_access where client_id = new.id; end if;
  return new;
end $$;
drop trigger if exists porchlight_site_access_guard on public.porchlight_site_clients;
create trigger porchlight_site_access_guard after update of email on public.porchlight_site_clients
  for each row execute function public.porchlight_site_access_guard();

-- ---------------------------------------------------------------- pet owner
create or replace function public.porchlight_owner_home()
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'client_id', c.id, 'sitter', s.business_name, 'slug', s.slug, 'sitter_email', s.contact_email,
      'name', c.name, 'phone', c.phone, 'address', c.address, 'house_notes', c.house_notes,
      'codes', (select jsonb_build_object('lockbox_code', a.lockbox_code, 'door_code', a.door_code, 'alarm_code', a.alarm_code, 'wifi', a.wifi)
                  from public.porchlight_site_access a where a.client_id = c.id and a.owner_email = public.porchlight_my_email()),
      'pets', coalesce((select jsonb_agg(to_jsonb(p) - 'client_id' order by p.created_at) from public.porchlight_site_pets p where p.client_id = c.id), '[]'::jsonb),
      'visits', coalesce((select jsonb_agg(jsonb_build_object('service_name', r.service_name, 'start_at', r.start_at, 'status', r.status) order by r.start_at)
                  from public.porchlight_site_requests r where r.site_id = c.site_id and lower(r.client_email) = lower(c.email)
                   and r.status in ('requested', 'accepted', 'paid') and r.end_at > now()), '[]'::jsonb)
    ) order by lower(s.business_name)), '[]'::jsonb)
    from public.porchlight_site_clients c join public.porchlight_sites s on s.id = c.site_id
   where public.porchlight_my_email() <> '' and lower(c.email) = public.porchlight_my_email()
$$;

create or replace function public.porchlight_owner_client(p_id uuid)
returns uuid language plpgsql stable security definer set search_path to 'public' as $$
begin
  if public.porchlight_my_email() = '' or not exists (select 1 from public.porchlight_site_clients
       where id = p_id and lower(email) = public.porchlight_my_email()) then raise exception 'Not allowed.'; end if;
  return p_id;
end $$;

create or replace function public.porchlight_owner_save(p jsonb)
returns void language plpgsql security definer set search_path to 'public' as $$
declare cid uuid := public.porchlight_owner_client((p->>'client_id')::uuid);
  lb text := nullif(trim(p->>'lockbox_code'), ''); dr text := nullif(trim(p->>'door_code'), '');
  al text := nullif(trim(p->>'alarm_code'), ''); wf text := nullif(trim(p->>'wifi'), '');
begin
  if trim(coalesce(p->>'name', '')) = '' then raise exception 'Enter your name.'; end if;
  update public.porchlight_site_clients set name = left(trim(p->>'name'), 120), phone = left(p->>'phone', 40),
    address = left(p->>'address', 300), house_notes = left(p->>'house_notes', 3000) where id = cid;
  if coalesce(lb, dr, al, wf) is null then
    delete from public.porchlight_site_access where client_id = cid;
  else
    insert into public.porchlight_site_access (client_id, owner_email, lockbox_code, door_code, alarm_code, wifi)
      values (cid, public.porchlight_my_email(), left(lb, 100), left(dr, 100), left(al, 100), left(wf, 200))
      on conflict (client_id) do update set owner_email = excluded.owner_email, lockbox_code = excluded.lockbox_code,
        door_code = excluded.door_code, alarm_code = excluded.alarm_code, wifi = excluded.wifi, updated_at = now();
  end if;
end $$;

create or replace function public.porchlight_owner_pet_save(p jsonb)
returns void language plpgsql security definer set search_path to 'public' as $$
declare cid uuid := public.porchlight_owner_client((p->>'client_id')::uuid); pid uuid := nullif(p->>'id', '')::uuid;
  nm text := trim(coalesce(p->>'name', ''));
begin
  if coalesce((p->>'remove')::boolean, false) then delete from public.porchlight_site_pets where id = pid and client_id = cid; return; end if;
  if nm = '' then raise exception 'Enter your pet''s name.'; end if;
  if pid is null then
    if (select count(*) from public.porchlight_site_pets where client_id = cid) >= 30 then raise exception 'That is the most pets for one household.'; end if;
    insert into public.porchlight_site_pets (client_id, name) values (cid, left(nm, 80)) returning id into pid;
  end if;
  update public.porchlight_site_pets set name = left(nm, 80), species = left(p->>'species', 60), breed = left(p->>'breed', 80), age = left(p->>'age', 40),
    feeding = left(p->>'feeding', 1000), medications = left(p->>'medications', 1000), vet = left(p->>'vet', 300), notes = left(p->>'notes', 1000)
   where id = pid and client_id = cid;
end $$;

-- ---------------------------------------------------------------- sitter
-- The next two weeks of booked visits with everything needed at the door, except the codes themselves.
create or replace function public.porchlight_site_schedule()
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'start_at', r.start_at, 'end_at', r.end_at, 'status', r.status, 'service_name', r.service_name,
      'client_name', r.client_name, 'phone', coalesce(nullif(c.phone, ''), r.client_phone), 'address', coalesce(nullif(c.address, ''), r.address),
      'request_notes', r.pet_notes, 'house_notes', c.house_notes, 'private_notes', c.notes,
      'pets', coalesce((select jsonb_agg(to_jsonb(p) - 'client_id' - 'id' - 'created_at' order by p.created_at) from public.porchlight_site_pets p where p.client_id = c.id), '[]'::jsonb),
      'has_codes', exists (select 1 from public.porchlight_site_access a where a.client_id = c.id and a.owner_email = lower(c.email)),
      'codes_from', r.start_at - public.porchlight_code_window(),
      'codes_open', r.status in ('paid', 'completed') and now() between r.start_at - public.porchlight_code_window() and r.end_at + public.porchlight_code_window()
    ) order by r.start_at), '[]'::jsonb)
    from public.porchlight_site_requests r
    left join public.porchlight_site_clients c on c.site_id = r.site_id and lower(c.email) = lower(r.client_email)
   where r.site_id = public.porchlight_my_site_id() and r.status in ('accepted', 'paid', 'completed')
     and r.end_at > now() - interval '12 hours' and r.start_at < now() + interval '14 days'
$$;

create or replace function public.porchlight_site_codes(p_request uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r public.porchlight_site_requests; a public.porchlight_site_access; w interval := public.porchlight_code_window();
begin
  select * into r from public.porchlight_site_requests where id = p_request and site_id = public.porchlight_my_site_id();
  if r.id is null or r.status not in ('paid', 'completed') or now() not between r.start_at - w and r.end_at + w then
    raise exception 'Codes show from 2 hours before a paid visit until 2 hours after it.';
  end if;
  select x.* into a from public.porchlight_site_access x join public.porchlight_site_clients c on c.id = x.client_id
   where c.site_id = r.site_id and lower(c.email) = lower(r.client_email) and x.owner_email = lower(c.email);
  if a.client_id is null then return '{}'::jsonb; end if;
  insert into public.porchlight_site_access_log (client_id, request_id) values (a.client_id, r.id);
  return jsonb_build_object('lockbox_code', a.lockbox_code, 'door_code', a.door_code, 'alarm_code', a.alarm_code, 'wifi', a.wifi);
end $$;

-- ---------------------------------------------------------------- retention: codes go 30 days after the last visit
create or replace function public.porchlight_site_purge_codes()
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  delete from public.porchlight_site_access a using public.porchlight_site_clients c
   where c.id = a.client_id and coalesce((select max(r.end_at) from public.porchlight_site_requests r
           where r.site_id = c.site_id and lower(r.client_email) = lower(c.email) and r.status in ('requested', 'accepted', 'paid', 'completed')),
         a.updated_at) < now() - interval '30 days';
  get diagnostics n = row_count;
  delete from public.porchlight_site_access_log where viewed_at < now() - interval '90 days';
  return n;
end $$;
revoke all on function public.porchlight_site_purge_codes() from public, anon, authenticated;
revoke all on function public.porchlight_owner_client(uuid) from public, anon, authenticated;
revoke all on function public.porchlight_site_access_guard() from public, anon, authenticated;
do $$ declare f text; begin
  foreach f in array array['porchlight_owner_home()','porchlight_owner_save(jsonb)','porchlight_owner_pet_save(jsonb)',
      'porchlight_site_schedule()','porchlight_site_codes(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('porchlight-site-purge-codes', '35 3 * * *', 'select public.porchlight_site_purge_codes()');
  end if;
end $$;
