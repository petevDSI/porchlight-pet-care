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
set test.email = '';
do $$ declare j jsonb := porchlight_site_public('JANES-PETS'); begin
  assert (j->'services'->0->>'total_cents')::int = 3300, 'total should be 3300';
end $$;
select jsonb_build_object('slug','janes-pets','service_id',:'walk','start_at', now() + interval '2 days','name','Cal','email','Cal@x.com',
  'phone','1','address','1 Main','agreed',true,'price_cents',1) as req \gset
select porchlight_site_request(:'req'::jsonb) as rid \gset
select set_config('test.rid', :'rid', false), set_config('test.req', :'req', false), set_config('test.walk', :'walk', false);
do $$ declare r porchlight_site_requests; begin
  select * into r from porchlight_site_requests;
  assert r.price_cents = 3000 and r.fee_cents = 300 and r.total_cents = 3300 and r.status = 'requested';
end $$;
select expect_error(format('select porchlight_site_request(%L)', current_setting('test.req')::jsonb || '{"agreed":false}'), 'agreement');
select expect_error(format('select porchlight_site_request(%L)', current_setting('test.req')::jsonb || '{"start_at":"2000-01-01"}'), 'date');

-- another sitter cannot see or touch Jane's data
set test.email = 'mallory@example.com';
select porchlight_site_save('{"slug":"mallory","business_name":"M","accept_terms":true,"published":true}');
select expect_error(format('select porchlight_site_set_status(%L, ''accepted'')', current_setting('test.rid')), 'not found');
select expect_error(format('select porchlight_site_service_save(%L)', jsonb_build_object('id', current_setting('test.walk'), 'name','x','price_cents',500)), 'not found');
select expect_error($$select porchlight_site_save('{"slug":"janes-pets","business_name":"M"}')$$, 'taken');
do $$ begin assert jsonb_array_length(porchlight_site_mine()->'requests') = 0; end $$;
select expect_error(format('select porchlight_site_request(%L)', current_setting('test.req')::jsonb || '{"slug":"mallory"}'), 'choose a service');

-- status rules and the payment link
set test.email = 'jane@example.com';
select expect_error(format('select porchlight_site_set_status(%L, ''completed'')', current_setting('test.rid')), 'cannot');
select porchlight_site_set_status(:'rid', 'accepted');
select expect_error(format('select porchlight_site_set_status(%L, ''paid'')', current_setting('test.rid')), 'cannot');
do $$ declare t uuid; begin
  select pay_token into t from porchlight_site_requests;
  assert (porchlight_site_pay_info(t)->>'can_pay')::boolean = false, 'no stripe yet';
  update porchlight_sites set charges_enabled = true where slug = 'janes-pets';
  assert (porchlight_site_pay_info(t)->>'can_pay')::boolean = true;
  assert not (porchlight_site_mine()->'site' ? 'stripe_account_id');
  assert not has_table_privilege('anon', 'porchlight_sites', 'select');
  assert not has_table_privilege('authenticated', 'porchlight_site_requests', 'select');
  assert not has_function_privilege('anon', 'porchlight_site_mine()', 'execute');
end $$;
\echo SITE TESTS PASSED
