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
select porchlight_site_save('{"slug":"janes-pets","business_name":"Jane","accept_terms":true}') as jane \gset
select porchlight_site_service_save('{"name":"Walk","price_cents":3000}') as walk \gset
select porchlight_site_client_save('{"name":"Ola","email":"ola@example.com","notes":"private sitter note"}') as cid \gset

set test.email = 'ola@example.com';
select porchlight_owner_save(json_build_object('client_id', :'cid', 'name', 'Ola', 'address', '1 Elm', 'house_notes', 'Side door', 'door_code', '4321')::jsonb);
select porchlight_owner_pet_save(json_build_object('client_id', :'cid', 'name', 'Rex', 'medications', 'one pill')::jsonb);
do $$ declare h jsonb := porchlight_owner_home(); begin
  assert h->0->'codes'->>'door_code' = '4321', 'owner sees own code';
  assert h->0->'pets'->0->>'name' = 'Rex';
  assert h::text not like '%private sitter note%', 'sitter notes hidden from owner';
end $$;
set test.email = 'eve@example.com';
do $$ begin assert porchlight_owner_home() = '[]'::jsonb, 'stranger sees nothing'; end $$;
select expect_error(format($q$select porchlight_owner_save('{"client_id":"%s","name":"x"}')$q$, :'cid'), 'not allowed');
select expect_error(format($q$select porchlight_owner_pet_save('{"client_id":"%s","name":"x"}')$q$, :'cid'), 'not allowed');
set test.email = '';
select expect_error(format($q$select porchlight_owner_save('{"client_id":"%s","name":"x"}')$q$, :'cid'), 'not allowed');

insert into porchlight_site_requests (site_id, service_id, service_name, price_cents, fee_cents, total_cents, start_at, end_at, client_name, client_email, client_phone, address, status)
 values (:'jane', :'walk', 'Walk', 3000, 300, 3300, now() + interval '1 hour', now() + interval '90 minutes', 'Ola', 'ola@example.com', '555', '1 Elm', 'accepted') returning id as rid \gset
set test.email = 'jane@example.com';
do $$ declare s jsonb := porchlight_site_schedule(); begin
  assert jsonb_array_length(s) = 1 and s->0->>'house_notes' = 'Side door' and (s->0->>'has_codes')::boolean;
  assert s::text not like '%4321%', 'schedule never carries codes';
  assert not (s->0->>'codes_open')::boolean, 'unpaid visit keeps codes locked';
end $$;
select expect_error(format($q$select porchlight_site_codes('%s')$q$, :'rid'), 'paid visit');
update porchlight_site_requests set status = 'paid' where id = :'rid';
select porchlight_site_codes(:'rid')->>'door_code' = '4321' as sitter_sees_in_window \gset
select count(*) = 1 as logged from porchlight_site_access_log \gset
\if :sitter_sees_in_window
\else
  select expect_error('select 1', 'sitter should see code');
\endif
\if :logged
\else
  select expect_error('select 1', 'view should be logged');
\endif
update porchlight_site_requests set start_at = now() + interval '5 hours', end_at = now() + interval '6 hours' where id = :'rid';
select expect_error(format($q$select porchlight_site_codes('%s')$q$, :'rid'), 'paid visit');
set test.email = 'eve@example.com';
select expect_error(format($q$select porchlight_site_codes('%s')$q$, :'rid'), 'paid visit');
set test.email = 'jane@example.com';
select porchlight_site_client_save(json_build_object('id', :'cid', 'name', 'Ola', 'email', 'jane-alt@example.com')::jsonb);
do $$ begin assert (select count(*) from porchlight_site_access) = 0, 'changing email wipes codes'; end $$;
do $$ begin
  assert not has_function_privilege('anon', 'porchlight_owner_home()', 'execute');
  assert not has_function_privilege('anon', 'porchlight_site_codes(uuid)', 'execute');
  assert not has_table_privilege('authenticated', 'porchlight_site_access', 'select');
end $$;
