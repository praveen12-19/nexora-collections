-- ==============================================================================
-- NEXORA COLLECTION: Supabase Cron Setup for 6-Hour Telegram Analytics Reports
-- Runs every 6 hours in IST (Asia/Kolkata):
--   - 6:00 AM IST  (00:30 UTC) -> covers 12:00 AM – 6:00 AM IST
--   - 12:00 PM IST (06:30 UTC) -> covers 6:00 AM – 12:00 PM IST
--   - 6:00 PM IST  (12:30 UTC) -> covers 12:00 PM – 6:00 PM IST
--   - 12:00 AM IST (18:30 UTC) -> covers 6:00 PM – 12:00 AM IST
--
-- BEFORE RUNNING THIS SCRIPT IN SUPABASE SQL EDITOR:
-- 1. Replace <YOUR_DAILY_REPORT_CRON_SECRET> with the SAME secret you set via:
--      supabase secrets set DAILY_REPORT_CRON_SECRET=<YOUR_DAILY_REPORT_CRON_SECRET>
-- 2. Replace <YOUR_SUPABASE_PROJECT_REF> with your Supabase project reference
--    (e.g. gvikpllgcfgqjaivzcgy).
-- ==============================================================================

-- 1. Enable required Supabase extensions
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- 2. Store Edge Function URL and Cron Secret safely in Supabase Vault
--    (Remove previous entries if re-running)
DELETE FROM vault.secrets
WHERE name IN ('nexora_daily_report_url', 'nexora_daily_report_cron_secret');

SELECT vault.create_secret(
  'https://<YOUR_SUPABASE_PROJECT_REF>.supabase.co/functions/v1/send-daily-analytics-report',
  'nexora_daily_report_url'
);

SELECT vault.create_secret(
  '<YOUR_DAILY_REPORT_CRON_SECRET>',
  'nexora_daily_report_cron_secret'
);

-- 3. Remove any existing job with the same name so the daily schedule is replaced cleanly
SELECT cron.unschedule('nexora-daily-analytics-report')
WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'nexora-daily-analytics-report'
);

-- 4. Schedule 6-Hour Reports at 6:00 AM, 12:00 PM, 6:00 PM, 12:00 AM IST
--    Cron runs in UTC: 00:30, 06:30, 12:30, 18:30 UTC
SELECT cron.schedule(
  'nexora-daily-analytics-report',
  '30 0,6,12,18 * * *',
  $$
  SELECT
    net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'nexora_daily_report_url'),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'nexora_daily_report_cron_secret')
      ),
      body := '{}'::jsonb
    ) AS request_id;
  $$
);
