-- Visit reports for sitter-page visits, and an email to the client when either kind of sitter sends a report.
create table if not exists public.porchlight_site_reports (
  request_id uuid primary key references public.porchlight_site_requests (id) on delete cascade,
  note text,
  photo_paths text[] not null default '{}',
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);
alter table public.porchlight_site_reports enable row level security;
revoke all on public.porchlight_site_reports from anon, authenticated;

create or replace function public.porchlight_site_report_get(p_request uuid)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select coalesce((select jsonb_build_object('note', x.note, 'photo_paths', x.photo_paths, 'sent_at', x.sent_at)
      from public.porchlight_site_reports x where x.request_id = r.id), jsonb_build_object('note', null, 'photo_paths', '[]'::jsonb, 'sent_at', null))
    from public.porchlight_site_requests r
   where r.id = p_request and r.site_id = public.porchlight_my_site_id()
$$;

-- The first "send" emails the client. Later saves update the same report without another email.
create or replace function public.porchlight_site_report_save(p jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare sid uuid := public.porchlight_my_site_id(); r public.porchlight_site_requests; s public.porchlight_sites;
  x public.porchlight_site_reports; nt text := nullif(trim(coalesce(p->>'note', '')), ''); paths text[]; sending boolean;
begin
  select * into r from public.porchlight_site_requests where id = (p->>'request_id')::uuid and site_id = sid for update;
  if r.id is null then raise exception 'Visit not found.'; end if;
  if r.status not in ('accepted', 'paid', 'completed') then raise exception 'Reports are for booked visits.'; end if;
  if now() < r.start_at - interval '2 hours' or now() > r.end_at + interval '7 days' then
    raise exception 'You can report on a visit from 2 hours before it until 7 days after it.';
  end if;
  paths := array(select jsonb_array_elements_text(coalesce(p->'photo_paths', '[]'::jsonb)));
  if length(coalesce(nt, '')) > 3000 then raise exception 'The note is too long.'; end if;
  if cardinality(paths) > 12 then raise exception 'A report can hold up to 12 photos.'; end if;
  if exists (select 1 from unnest(paths) u where u is null or length(u) > 200 or u not like sid::text || '/' || r.id::text || '/%') then
    raise exception 'That photo does not belong to this visit.';
  end if;
  sending := coalesce((p->>'send')::boolean, false);
  if sending and nt is null and cardinality(paths) = 0 then raise exception 'Add a note or a photo first.'; end if;
  insert into public.porchlight_site_reports (request_id, note, photo_paths) values (r.id, nt, paths)
    on conflict (request_id) do update set note = excluded.note, photo_paths = excluded.photo_paths, updated_at = now();
  select * into x from public.porchlight_site_reports where request_id = r.id;
  if sending and x.sent_at is null then
    select * into s from public.porchlight_sites where id = sid;
    update public.porchlight_site_reports set sent_at = now() where request_id = r.id returning * into x;
    insert into public.porchlight_site_emails (to_email, reply_to, subject, body) values
      (r.client_email, coalesce(s.contact_email, s.owner_email),
       'Visit report from ' || regexp_replace(s.business_name, '[\r\n]+', ' ', 'g'),
       'Your sitter sent a report for your ' || r.service_name || E'. See the note and photos here:\nhttps://porchlightpetcare.com/'
       || s.slug || '?pay=' || r.pay_token || E'\n\nKeep this link private.');
  end if;
  return jsonb_build_object('note', x.note, 'photo_paths', x.photo_paths, 'sent_at', x.sent_at);
end $$;

-- Porchlight team visits: email once, when the sitter first marks the visit done.
create or replace function public.porchlight_team_report_email()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare b public.porchlight_bookings; em text; who text;
begin
  if new.departed_at is null then return new; end if;
  if tg_op = 'UPDATE' and old.departed_at is not null then return new; end if;
  select * into b from public.porchlight_bookings where id = new.booking_id;
  select coalesce((select c.email from public.porchlight_clients c where c.id = b.client_id), b.client_email) into em;
  if coalesce(em, '') = '' then return new; end if;
  select coalesce(display_name, 'Your sitter') into who from public.porchlight_sitters where id = b.sitter_id;
  insert into public.porchlight_site_emails (to_email, subject, body) values
    (em, 'Your Porchlight visit report',
     regexp_replace(coalesce(who, 'Your sitter'), '[\r\n]+', ' ', 'g') || E' sent a report from your visit. Sign in to see the note and photos:\nhttps://porchlightpetcare.com/portal#/reports\n\nUse this email address. If you have not made a login yet, create one with it.');
  return new;
end $$;
drop trigger if exists porchlight_team_report_email on public.porchlight_visit_reports;
create trigger porchlight_team_report_email after insert or update on public.porchlight_visit_reports
  for each row execute function public.porchlight_team_report_email();

revoke all on function public.porchlight_team_report_email() from public, anon, authenticated;
do $$ declare f text; begin
  foreach f in array array['porchlight_site_report_get(uuid)','porchlight_site_report_save(jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
