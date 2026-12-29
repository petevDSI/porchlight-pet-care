\set ON_ERROR_STOP 1
create or replace function public.expect_error(q text, pattern text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if sqlerrm ~* pattern then return; end if;
    raise exception 'wrong error for %: %', q, sqlerrm;
  end;
  raise exception 'expected error "%" from %', pattern, q;
end $$;
update porchlight_site_settings set signups_open = true;
set test.email = 'jane@example.com';
select porchlight_site_save('{"slug":"janes-pets","business_name":"Jane Pet Care","accept_terms":true}') as site \gset
select porchlight_site_service_save('{"name":"Dog walk","price_cents":3000}') as walk \gset
insert into porchlight_site_requests (site_id, service_id, service_name, price_cents, fee_cents, total_cents, start_at, end_at, client_name, client_email, client_phone, address, status)
  values (:'site', :'walk', 'Dog walk', 3000, 300, 3300, now() - interval '1 hour', now() - interval '30 minutes', 'Cal', 'cal@x.com', '1', '1 Main', 'paid')
  returning id as rid \gset
delete from porchlight_site_emails;
select set_config('test.rid', :'rid', false), set_config('test.site', :'site', false);
select expect_error(format('select porchlight_site_report_save(%L)', jsonb_build_object('request_id', :'rid', 'send', true)), 'note or a photo');
select expect_error(format('select porchlight_site_report_save(%L)', jsonb_build_object('request_id', :'rid', 'photo_paths', jsonb_build_array('other/x.jpg'))), 'does not belong');
select porchlight_site_report_save(jsonb_build_object('request_id', :'rid', 'note', 'Great walk'));
do $$ begin assert (select count(*) from porchlight_site_emails) = 0, 'saving must not email'; end $$;
select porchlight_site_report_save(jsonb_build_object('request_id', :'rid', 'note', 'Great walk', 'send', true,
  'photo_paths', jsonb_build_array(:'site' || '/' || :'rid' || '/a.jpg')));
select porchlight_site_report_save(jsonb_build_object('request_id', :'rid', 'note', 'Edited', 'send', true));
do $$ begin
  assert (select count(*) from porchlight_site_emails where to_email = 'cal@x.com' and body like '%janes-pets?pay=%') = 1, 'exactly one client email';
  assert (select count(*) from porchlight_site_emails) = 1;
  assert porchlight_site_report_get(current_setting('test.rid')::uuid)->>'note' = 'Edited';
end $$;
-- someone else's login
set test.email = 'mallory@example.com';
do $$ begin assert porchlight_site_report_get(current_setting('test.rid')::uuid) is null; end $$;
select expect_error(format('select porchlight_site_report_save(%L)', jsonb_build_object('request_id', current_setting('test.rid'), 'note', 'x')), 'not found');
-- unbooked visits cannot be reported
set test.email = 'jane@example.com';
update porchlight_site_requests set status = 'declined' where id = current_setting('test.rid')::uuid;
select expect_error(format('select porchlight_site_report_save(%L)', jsonb_build_object('request_id', current_setting('test.rid'), 'note', 'x')), 'booked');

-- team visits: one email, when first marked done
delete from porchlight_site_emails;
insert into porchlight_sitters (id, display_name) values ('00000000-0000-0000-0000-000000000001', 'Kraig H.');
insert into porchlight_bookings (id, client_email, sitter_id) values ('00000000-0000-0000-0000-000000000002', 'amy@x.com', '00000000-0000-0000-0000-000000000001');
insert into porchlight_visit_reports (booking_id) values ('00000000-0000-0000-0000-000000000002');
do $$ begin assert (select count(*) from porchlight_site_emails) = 0, 'a draft must not email'; end $$;
update porchlight_visit_reports set departed_at = now();
update porchlight_visit_reports set departed_at = now() + interval '1 minute';
do $$ begin assert (select count(*) from porchlight_site_emails where to_email = 'amy@x.com' and body like 'Kraig H.%portal#/reports%') = 1, 'exactly one team email'; end $$;
