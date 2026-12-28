\set ON_ERROR_STOP 1
create or replace function public.expect_error(q text, pattern text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if sqlerrm ~* pattern then return; end if;
    raise exception 'wrong error for %: %', q, sqlerrm;
  end;
  raise exception 'expected error "%" from %', pattern, q;
end $$;

-- signups closed: a member of the public cannot create a site, staff can
set test.email = 'jane@example.com';
select expect_error($$select porchlight_site_save('{"slug":"janes-pets","business_name":"Jane","accept_terms":true}')$$, 'not open');
update porchlight_site_settings set signups_open = true;
select expect_error($$select porchlight_site_save('{"slug":"portal","business_name":"Jane","accept_terms":true}')$$, 'reserved');
select expect_error($$select porchlight_site_save('{"slug":"J ane","business_name":"Jane","accept_terms":true}')$$, 'page name');
select expect_error($$select porchlight_site_save('{"slug":"janes-pets","business_name":"Jane"}')$$, 'terms');
select porchlight_site_save('{"slug":"Janes-Pets","business_name":"Jane''s Pet Care","accept_terms":true}') as jane \gset
select porchlight_site_service_save('{"name":"Dog walk","price_cents":3000}') as walk \gset
select expect_error($$select porchlight_site_service_save('{"name":"Free","price_cents":0}')$$, 'between');

-- unpublished: owner previews, public sees nothing
do $$ begin assert porchlight_site_public('janes-pets') is not null; end $$;
set test.email = '';
do $$ begin assert porchlight_site_public('janes-pets') is null; end $$;
set test.email = 'jane@example.com';
select porchlight_site_save('{"slug":"janes-pets","business_name":"Jane''s Pet Care","published":true}');

-- fee is added on top, price comes from the database
update porchlight_sites set charges_enabled = true where slug = 'janes-pets';
set test.email = '';
do $$ declare j jsonb := porchlight_site_public('JANES-PETS'); begin
  assert (j->'services'->0->>'total_cents')::int = 3300, 'total should be 3300';
end $$;
select jsonb_build_object('slug','janes-pets','service_id',:'walk','start_at', (select porchlight_site_slots('janes-pets', :'walk', current_date + 3) limit 1),'name','Cal','email','Cal@x.com',
  'phone','1','address','1 Main','agreed',true,'price_cents',1) as req \gset
select porchlight_site_request(:'req'::jsonb) as tok \gset
select id as rid from porchlight_site_requests where pay_token = :'tok' \gset
-- nothing reaches the sitter until a payment method is saved
do $$ begin assert (select status from porchlight_site_requests) = 'pending'; assert (select count(*) from porchlight_site_emails) = 0; end $$;
update porchlight_site_requests set status = 'requested' where id = :'rid';
select set_config('test.rid', :'rid', false), set_config('test.req', :'req', false), set_config('test.walk', :'walk', false);
do $$ declare r porchlight_site_requests; begin
  select * into r from porchlight_site_requests;
  assert r.price_cents = 3000 and r.fee_cents = 300 and r.total_cents = 3300 and r.status = 'requested';
end $$;
select expect_error(format('select porchlight_site_request(%L)', current_setting('test.req')::jsonb || '{"agreed":false}'), 'agreement');
select expect_error(format('select porchlight_site_request(%L)', current_setting('test.req')::jsonb || '{"start_at":"2000-01-01"}'), 'no longer open');

-- another sitter cannot see or touch Jane's data
set test.email = 'mallory@example.com';
select porchlight_site_save('{"slug":"mallory","business_name":"M","accept_terms":true,"published":true}');
select expect_error(format('select porchlight_site_set_status(%L, ''accepted'')', current_setting('test.rid')), 'not found');
select expect_error(format('select porchlight_site_service_save(%L)', jsonb_build_object('id', current_setting('test.walk'), 'name','x','price_cents',500)), 'not found');
select expect_error($$select porchlight_site_save('{"slug":"janes-pets","business_name":"M"}')$$, 'taken');
do $$ begin assert jsonb_array_length(porchlight_site_mine()->'requests') = 0; end $$;
update porchlight_sites set charges_enabled = true where slug = 'mallory';
select expect_error(format('select porchlight_site_request(%L)', current_setting('test.req')::jsonb || '{"slug":"mallory"}'), 'choose a service');

-- status rules and the payment link
set test.email = 'jane@example.com';
select expect_error(format('select porchlight_site_set_status(%L, ''completed'')', current_setting('test.rid')), 'cannot');
select porchlight_site_set_status(:'rid', 'accepted');
select expect_error(format('select porchlight_site_set_status(%L, ''paid'')', current_setting('test.rid')), 'cannot');
do $$ declare t uuid; begin
  select pay_token into t from porchlight_site_requests;
  assert (porchlight_site_pay_info(t)->>'needs_card')::boolean, 'no method saved yet';
  update porchlight_site_requests set stripe_payment_method_id = 'pm_1';
  assert not (porchlight_site_pay_info(t)->>'needs_card')::boolean;
  assert not (porchlight_site_mine()->'site' ? 'stripe_account_id');
  assert not (porchlight_site_mine()->'requests'->0 ? 'pay_token'), 'sitter must not hold the client link';
  assert not has_table_privilege('anon', 'porchlight_sites', 'select');
  assert not has_table_privilege('authenticated', 'porchlight_site_requests', 'select');
  assert not has_function_privilege('anon', 'porchlight_site_mine()', 'execute');
  assert not has_function_privilege('anon', 'porchlight_site_fee_payer_save(text)', 'execute');
end $$;
-- a sitter cannot cancel around the refund step
select expect_error(format('select porchlight_site_set_status(%L, ''cancelled'')', current_setting('test.rid')), 'cannot');

-- availability: the accepted 8:00 visit is gone, the next opening is 8:30; days off close the day
do $$ declare w uuid := current_setting('test.walk')::uuid; d date := current_date + 3; begin
  assert (select to_char(min(x) at time zone 'America/New_York', 'HH24:MI') from porchlight_site_slots('janes-pets', w, d) x) = '08:30';
  assert d in (select porchlight_site_open_days('janes-pets', w, current_date));
  perform porchlight_site_day_off(d, true);
  assert not exists (select 1 from porchlight_site_slots('janes-pets', w, d));
  perform porchlight_site_day_off(d, false);
  perform porchlight_site_hours_save(jsonb_build_array(jsonb_build_object('dow', extract(dow from d)::int, 'start', '09:00', 'end', '10:00')));
  assert (select count(*) from porchlight_site_slots('janes-pets', w, d)) = 2;
  assert not exists (select 1 from porchlight_site_slots('janes-pets', w, d + 1));
  perform porchlight_site_hours_save((select jsonb_agg(jsonb_build_object('dow', g, 'start', '08:00', 'end', '18:00')) from generate_series(0,6) g));
end $$;
select porchlight_site_service_save('{"name":"Overnight","price_cents":7000,"overnight":true}') as night \gset
select set_config('test.night', :'night', false);
do $$ begin assert (select count(*) from porchlight_site_slots('janes-pets', current_setting('test.night')::uuid, current_date + 5)) = 1; end $$;
-- two requests for one time: only one can be accepted
select porchlight_site_slots('janes-pets', :'walk', current_date + 4) as t4 limit 1 \gset
select porchlight_site_request(:'req'::jsonb || jsonb_build_object('start_at', :'t4')) as a_tok \gset
update porchlight_site_requests set status = 'requested' where pay_token = :'a_tok';
select id as a from porchlight_site_requests where pay_token = :'a_tok' \gset
select porchlight_site_request(:'req'::jsonb || jsonb_build_object('start_at', :'t4', 'email', 'dee@x.com')) as b_tok \gset
update porchlight_site_requests set status = 'requested' where pay_token = :'b_tok';
select id as b from porchlight_site_requests where pay_token = :'b_tok' \gset
select porchlight_site_set_status(:'a', 'accepted');
select expect_error(format('select porchlight_site_set_status(%L, ''accepted'')', :'b'), 'already have');

-- emails: request -> sitter and client; accepted -> client with link
do $$ begin
  assert (select count(*) from porchlight_site_emails where subject like 'New visit request%') = 3;
  assert exists (select 1 from porchlight_site_emails where to_email = 'cal@x.com' and body like '%?pay=%');
  assert (select count(*) from porchlight_site_email_claim()) > 0;
  assert (select count(*) from porchlight_site_email_claim()) = 0, 'claimed mail is not handed out twice';
  assert not has_function_privilege('anon', 'porchlight_site_email_claim()', 'execute');
  assert not has_function_privilege('authenticated', 'porchlight_site_email_claim()', 'execute');
  assert not has_table_privilege('anon', 'porchlight_site_points', 'select');
end $$;

-- GPS: only the owner records; the private link sees it
select expect_error(format('select porchlight_site_walk_start(%L)', :'a'), 'day it happens');
update porchlight_site_requests set start_at = now(), end_at = now() + interval '30 minutes' where id = :'a';
select porchlight_site_walk_start(:'a') as w \gset
select porchlight_site_walk_point(:'w', 35.24, -81.03);
set test.email = 'mallory@example.com';
select expect_error(format('select porchlight_site_walk_point(%L, 1, 1)', :'w'), 'ended');
select expect_error(format('select porchlight_site_walk_start(%L)', :'a'), 'not found');
select porchlight_site_walk_end(:'w');
select set_config('test.a', :'a', false), set_config('test.w', :'w', false);
do $$ declare j jsonb; begin
  select porchlight_site_walk_view(pay_token) into j from porchlight_site_requests where id = current_setting('test.a')::uuid;
  assert (j->>'live')::boolean and jsonb_array_length(j->'points') = 1, 'others cannot end the walk';
end $$;
set test.email = 'jane@example.com';
do $$ begin assert porchlight_site_mine()->'open_walk'->>'id' = current_setting('test.w'); end $$;
select porchlight_site_walk_end(:'w');
select expect_error(format('select porchlight_site_walk_point(%L, 1, 1)', :'w'), 'ended');

-- service area: ZIP list limits who can book
select expect_error($$select porchlight_site_zips_save('2801')$$, '5-digit');
do $$ begin assert porchlight_site_zips_save('28012, 28120 28012') = array['28012','28120']; end $$;
select porchlight_site_slots('janes-pets', :'walk', current_date + 9) as t9 limit 1 \gset
select expect_error(format('select porchlight_site_request(%L)', :'req'::jsonb || jsonb_build_object('start_at', :'t9', 'email', 'z@x.com')), 'outside');
select expect_error(format('select porchlight_site_request(%L)', :'req'::jsonb || jsonb_build_object('start_at', :'t9', 'email', 'z@x.com', 'zip', '90210')), 'outside');
select porchlight_site_request(:'req'::jsonb || jsonb_build_object('start_at', :'t9', 'email', 'z@x.com', 'zip', '28012')) as z \gset
select set_config('test.z', :'z', false);
do $$ begin
  assert (select address from porchlight_site_requests where pay_token = current_setting('test.z')::uuid) = '1 Main 28012';
  assert porchlight_site_public('janes-pets')->'zips' = '["28012","28120"]'::jsonb;
  assert not has_function_privilege('anon', 'porchlight_site_zips_save(text)', 'execute');
end $$;
select porchlight_site_zips_save('');
\echo SITE TESTS PASSED

-- who pays the fee: Porchlight's fee stays the same, only the client's total moves
set test.email = 'jane@example.com';
do $$ declare w uuid := current_setting('test.walk')::uuid; p text; want int; tok uuid; slot timestamptz; r porchlight_site_requests; i int := 0; begin
  foreach p in array array['client','split','sitter'] loop
    i := i + 1;
    want := case p when 'client' then 3300 when 'split' then 3150 else 3000 end;
    perform porchlight_site_fee_payer_save(p);
    assert (porchlight_site_public('janes-pets')->'services'->0->>'total_cents')::int = want, p;
    select x into slot from porchlight_site_slots('janes-pets', w, current_date + 10 + i) x limit 1;
    tok := porchlight_site_request(current_setting('test.req')::jsonb || jsonb_build_object('start_at', slot, 'email', p || '@x.com'));
    select * into r from porchlight_site_requests where pay_token = tok;
    assert r.total_cents = want and r.fee_cents = 300 and r.status = 'pending', p;
  end loop;
  assert not exists (select 1 from jsonb_array_elements(porchlight_site_mine()->'requests') e where e->>'status' = 'pending');
  begin perform porchlight_site_fee_payer_save('nobody'); raise exception 'accepted a bad choice'; exception when others then assert sqlerrm like 'Choose%', sqlerrm; end;
end $$;

-- emails for a failed charge, a confirmation and a refunded cancellation
do $$ declare rid uuid; n int; begin
  select id into rid from porchlight_site_requests where status = 'accepted' limit 1;
  select count(*) into n from porchlight_site_emails;
  update porchlight_site_requests set charge_error = 'x' where id = rid;
  update porchlight_site_requests set charge_error = 'x' where id = rid;
  assert (select count(*) from porchlight_site_emails) = n + 1, 'one failure email';
  update porchlight_site_requests set status = 'paid', charge_error = null where id = rid;
  update porchlight_site_requests set status = 'cancelled', cancelled_by = 'client', refund_cents = 3000 where id = rid;
  assert (select count(*) from porchlight_site_emails) = n + 5;
  assert exists (select 1 from porchlight_site_emails where body like '%refund of $30.00%');
end $$;

-- a sitter who cannot take cards gets no requests
update porchlight_sites set charges_enabled = false where slug = 'janes-pets';
set test.email = '';
select expect_error(format('select porchlight_site_request(%L)', current_setting('test.req')::jsonb), 'not taking bookings');

-- logo: only from the sitter's own folder, and shown on the public page
set test.email = 'jane@example.com';
select expect_error('select porchlight_site_set_logo(''someone-else/x.png'')', 'not in your folder');
select porchlight_site_set_logo(porchlight_my_site_id()::text || '/logo.png');
do $$ begin assert porchlight_site_public('janes-pets')->>'logo_path' like '%/logo.png', 'logo shown'; end $$;
