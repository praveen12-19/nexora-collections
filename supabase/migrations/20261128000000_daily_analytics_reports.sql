-- ==============================================================================
-- NEXORA COLLECTION: Automated Daily Analytics Telegram Report
-- Migration: 20261128000000_daily_analytics_reports.sql
-- ==============================================================================

-- 1. DAILY ANALYTICS REPORTS LOG & DEDUPLICATION TABLE
-- Ensures at most one report record per IST calendar date and preserves audit/retry state.
CREATE TABLE IF NOT EXISTS public.daily_analytics_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_date DATE NOT NULL UNIQUE,
  total_visits BIGINT NOT NULL DEFAULT 0,
  unique_visitors BIGINT NOT NULL DEFAULT 0,
  product_views BIGINT NOT NULL DEFAULT 0,
  affiliate_clicks BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  telegram_message_id BIGINT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_daily_analytics_reports_date
  ON public.daily_analytics_reports(report_date DESC);

-- Enable RLS: only authenticated admin can inspect report history; writes occur via service_role
ALTER TABLE public.daily_analytics_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin can view daily analytics reports" ON public.daily_analytics_reports;
CREATE POLICY "Admin can view daily analytics reports"
  ON public.daily_analytics_reports FOR SELECT
  TO authenticated
  USING (public.is_admin());


-- 2. IST DAILY ANALYTICS AGGREGATION FUNCTION (SERVICE ROLE ONLY)
-- Computes metrics strictly for [00:00:00, 24:00:00) of p_report_date in Asia/Kolkata (IST).
-- Matches Admin Overview definitions:
--   total_visits     = COUNT(DISTINCT session_id)
--   unique_visitors  = COUNT(DISTINCT visitor_id)
--   product_views    = COUNT(*) FILTER (WHERE event_type = 'product_view')
--   affiliate_clicks = COUNT(*) FILTER (WHERE event_type = 'affiliate_click')
CREATE OR REPLACE FUNCTION public.get_daily_analytics_for_ist_date(p_report_date DATE)
RETURNS TABLE (
  report_date DATE,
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
  WITH bounds AS (
    SELECT
      (p_report_date::timestamp AT TIME ZONE 'Asia/Kolkata') AS start_utc,
      ((p_report_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS end_utc
  )
  SELECT
    p_report_date AS report_date,
    COUNT(DISTINCT e.session_id) AS total_visits,
    COUNT(DISTINCT e.visitor_id) AS unique_visitors,
    COUNT(*) FILTER (WHERE e.event_type = 'product_view') AS product_views,
    COUNT(*) FILTER (WHERE e.event_type = 'affiliate_click') AS affiliate_clicks
  FROM public.analytics_events e
  CROSS JOIN bounds b
  WHERE e.created_at >= b.start_utc
    AND e.created_at < b.end_utc;
$$;

REVOKE ALL ON FUNCTION public.get_daily_analytics_for_ist_date(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_daily_analytics_for_ist_date(DATE) TO service_role;


-- 3. ATOMIC DUPLICATE-REPORT CLAIM FUNCTION (SERVICE ROLE ONLY)
-- Prevents duplicate Telegram sends if cron/manual triggers overlap or retry.
-- Claims a date only if:
--   - no row exists yet for p_report_date, OR
--   - previous attempt has status = 'failed', OR
--   - a 'pending' lock is stale (> 5 minutes old).
CREATE OR REPLACE FUNCTION public.claim_daily_report(p_report_date DATE)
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
  -- Attempt fresh claim
  INSERT INTO public.daily_analytics_reports (report_date, status, attempts)
  VALUES (p_report_date, 'pending', 1)
  ON CONFLICT (report_date) DO NOTHING
  RETURNING * INTO v_row;

  IF FOUND THEN
    RETURN QUERY SELECT true, v_row.status, v_row.sent_at;
    RETURN;
  END IF;

  -- Reclaim only if failed or stale pending (> 5 minutes)
  UPDATE public.daily_analytics_reports
  SET
    status = 'pending',
    attempts = attempts + 1,
    error_message = NULL,
    updated_at = timezone('utc'::text, now())
  WHERE report_date = p_report_date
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
  WHERE report_date = p_report_date;

  RETURN QUERY SELECT false, v_row.status, v_row.sent_at;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_daily_report(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_daily_report(DATE) TO service_role;
