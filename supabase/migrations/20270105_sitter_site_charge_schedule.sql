-- Every hour, ask the payment function to charge repeating visits that are due (about 3 days ahead).
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('porchlight-site-charge-due', '7 * * * *', $job$
  select net.http_post(url := 'https://vnwifihyyivxjsdvxlsv.supabase.co/functions/v1/porchlight-sites',
    headers := '{"Content-Type":"application/json"}'::jsonb, body := '{"action":"charge_due"}'::jsonb)
$job$);
