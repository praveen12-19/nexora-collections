-- ==============================================================================
-- NEXORA COLLECTION: Upgrade Automated Telegram Analytics Report to 6-Hour IST Intervals
-- Migration: 20261128100000_six_hour_analytics_reports.sql
-- ==============================================================================

-- 1. EXTEND EXISTING daily_analytics_reports TABLE FOR 6-HOUR INTERVAL DEDUPLICATION
ALTER TABLE public.daily_analytics_reports
  ADD COLUMN IF NOT EXISTS interval_key TEXT,
  ADD COLUMN IF NOT EXISTS interval_start TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS interval_end TIMESTAMPTZ;

-- Preserve any existing daily report records by assigning them a unique legacy key
UPDATE public.daily_analytics_reports
SET interval_key = report_date::text || '|daily'
WHERE interval_key IS NULL;

ALTER TABLE public.daily_analytics_reports
  ALTER COLUMN interval_key SET NOT NULL;

-- Replace per-day uniqueness with per-interval uniqueness so 4 reports/day can be stored safely
ALTER TABLE public.daily_analytics_reports
  DROP CONSTRAINT IF EXISTS daily_analytics_reports_report_date_key;

ALTER TABLE public.daily_analytics_reports
  DROP CONSTRAINT IF EXISTS daily_analytics_reports_interval_key_key;

ALTER TABLE public.daily_analytics_reports
  ADD CONSTRAINT daily_analytics_reports_interval_key_key UNIQUE (interval_key);

CREATE INDEX IF NOT EXISTS idx_daily_analytics_reports_interval_key
  ON public.daily_analytics_reports(interval_key);


-- 2. REPLACE PREVIOUS DAILY-ONLY RPCs WITH INTERVAL-AWARE RPCs (SERVICE ROLE ONLY)
DROP FUNCTION IF EXISTS public.get_daily_analytics_for_ist_date(DATE);
DROP FUNCTION IF EXISTS public.claim_daily_report(DATE);

-- Aggregates analytics strictly for [p_start_utc, p_end_utc)
-- Matches Admin Overview definitions:
--   total_visits     = COUNT(DISTINCT session_id)
--   unique_visitors  = COUNT(DISTINCT visitor_id)
--   product_views    = COUNT(*) FILTER (WHERE event_type = 'product_view')
--   affiliate_clicks = COUNT(*) FILTER (WHERE event_type = 'affiliate_click')
CREATE OR REPLACE FUNCTION public.get_analytics_for_ist_interval(
  p_start_utc TIMESTAMPTZ,
  p_end_utc TIMESTAMPTZ
)
RETURNS TABLE (
  total_visits BIGINT,
  unique_visitors BIGINT,
  product_views BIGINT,
  affiliate_clicks BIGINT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
  SELECT
    COUNT(DISTINCT e.session_id) AS total_visits,
    COUNT(DISTINCT e.visitor_id) AS unique_visitors,
    COUNT(*) FILTER (WHERE e.event_type = 'product_view') AS product_views,
    COUNT(*) FILTER (WHERE e.event_type = 'affiliate_click') AS affiliate_clicks
  FROM public.analytics_events e
  WHERE e.created_at >= p_start_utc
    AND e.created_at < p_end_utc;
$$;

REVOKE ALL ON FUNCTION public.get_analytics_for_ist_interval(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_analytics_for_ist_interval(TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;


-- Atomically claims a specific 6-hour IST interval (e.g. '2026-11-28|18-24') to prevent duplicate sends.
CREATE OR REPLACE FUNCTION public.claim_analytics_report_interval(
  p_report_date DATE,
  p_interval_key TEXT,
  p_interval_start TIMESTAMPTZ,
  p_interval_end TIMESTAMPTZ
)
RETURNS TABLE (
  claimed BOOLEAN,
  current_status TEXT,
  sent_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.daily_analytics_reports%ROWTYPE;
BEGIN
  -- Attempt fresh claim for this interval
  INSERT INTO public.daily_analytics_reports (
    report_date,
    interval_key,
    interval_start,
    interval_end,
    status,
    attempts
  )
  VALUES (
    p_report_date,
    p_interval_key,
    p_interval_start,
    p_interval_end,
    'pending',
    1
  )
  ON CONFLICT (interval_key) DO NOTHING
  RETURNING * INTO v_row;

  IF FOUND THEN
    RETURN QUERY SELECT true, v_row.status, v_row.sent_at;
    RETURN;
  END IF;

  -- Reclaim only if previous attempt failed or a pending lock is stale (> 5 minutes)
  UPDATE public.daily_analytics_reports
  SET
    status = 'pending',
    attempts = attempts + 1,
    error_message = NULL,
    updated_at = timezone('utc'::text, now())
  WHERE interval_key = p_interval_key
    AND (
      status = 'failed'
      OR (status = 'pending' AND updated_at < timezone('utc'::text, now()) - interval '5 minutes')
    )
  RETURNING * INTO v_row;

  IF FOUND THEN
    RETURN QUERY SELECT true, v_row.status, v_row.sent_at;
    RETURN;
  END IF;

  -- Already sent or actively in-flight
  SELECT * INTO v_row
  FROM public.daily_analytics_reports
  WHERE interval_key = p_interval_key;

  RETURN QUERY SELECT false, v_row.status, v_row.sent_at;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_analytics_report_interval(DATE, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_analytics_report_interval(DATE, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;
