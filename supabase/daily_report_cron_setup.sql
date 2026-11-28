-- ==============================================================================
-- NEXORA COLLECTION: Supabase Cron Setup for Daily Telegram Analytics Report
-- Runs every day at 12:05 AM IST (18:35 UTC) using pg_cron + pg_net + Vault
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

-- 3. Remove any existing job with the same name so this script is idempotent
SELECT cron.unschedule('nexora-daily-analytics-report')
WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'nexora-daily-analytics-report'
);

-- 4. Schedule Daily Report at 12:05 AM IST (18:35 UTC)
SELECT cron.schedule(
  'nexora-daily-analytics-report',
  '35 18 * * *',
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
