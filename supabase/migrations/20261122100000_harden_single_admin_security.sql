-- ==============================================================================
-- NEXORA COLLECTION: Production Hardening for Single-Admin Security Architecture
-- Migration: 20261122100000_harden_single_admin_security.sql
-- ==============================================================================

-- 1. HARDEN ADMIN VERIFICATION FUNCTION
-- Avoids recursive RLS evaluation, sets fixed search_path, verifies single admin
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users
    WHERE id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;


-- 2. HARDEN ADMIN_USERS TABLE (SINGLE ADMIN ARCHITECTURE)
-- Preserve existing admin account, normalize role to 'admin', eliminate superadmin hierarchy
UPDATE public.admin_users SET role = 'admin' WHERE role = 'superadmin';

ALTER TABLE public.admin_users DROP CONSTRAINT IF EXISTS admin_users_role_check;
ALTER TABLE public.admin_users ADD CONSTRAINT admin_users_role_check CHECK (role = 'admin');

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;

-- Drop all historical policies on admin_users
DROP POLICY IF EXISTS "Admins can view admin_users" ON public.admin_users;
DROP POLICY IF EXISTS "Admins can view own admin_users record" ON public.admin_users;
DROP POLICY IF EXISTS "Superadmins can insert admin_users" ON public.admin_users;
DROP POLICY IF EXISTS "Superadmins can update admin_users" ON public.admin_users;
DROP POLICY IF EXISTS "Superadmins can delete admin_users" ON public.admin_users;
DROP POLICY IF EXISTS "Admin can view own record" ON public.admin_users;

-- Authenticated user can ONLY inspect their own row (zero recursion, no public access)
CREATE POLICY "Admin can view own record"
  ON public.admin_users FOR SELECT
  TO authenticated
  USING (id = auth.uid());

-- NO INSERT, UPDATE, or DELETE policies for anon or authenticated roles.
-- By default under PostgreSQL RLS, non-existence of policies completely blocks
-- public self-registration, user promotion, and privilege escalation via API.


-- 3. HARDEN PRODUCTS TABLE
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view active products" ON public.products;
DROP POLICY IF EXISTS "Admins can insert products" ON public.products;
DROP POLICY IF EXISTS "Admins can update products" ON public.products;
DROP POLICY IF EXISTS "Admins can delete products" ON public.products;
DROP POLICY IF EXISTS "Admin can insert products" ON public.products;
DROP POLICY IF EXISTS "Admin can update products" ON public.products;
DROP POLICY IF EXISTS "Admin can delete products" ON public.products;

-- Public can view active products; authorized admin can view all (active and inactive)
CREATE POLICY "Public can view active products"
  ON public.products FOR SELECT
  TO anon, authenticated
  USING (active = true OR public.is_admin());

-- Only authorized admin can insert, update, or delete products
CREATE POLICY "Admin can insert products"
  ON public.products FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY "Admin can update products"
  ON public.products FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "Admin can delete products"
  ON public.products FOR DELETE
  TO authenticated
  USING (public.is_admin());


-- 4. HARDEN VISITOR SESSIONS TABLE
ALTER TABLE public.visitor_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can insert sessions" ON public.visitor_sessions;
DROP POLICY IF EXISTS "Admins can select sessions" ON public.visitor_sessions;
DROP POLICY IF EXISTS "Admins can delete sessions" ON public.visitor_sessions;
DROP POLICY IF EXISTS "Admin can select sessions" ON public.visitor_sessions;
DROP POLICY IF EXISTS "Admin can delete sessions" ON public.visitor_sessions;

-- Public visitors can create their anonymous sessions
CREATE POLICY "Public can insert sessions"
  ON public.visitor_sessions FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

-- ONLY authorized admin can view session analytics (public cannot read other sessions)
CREATE POLICY "Admin can select sessions"
  ON public.visitor_sessions FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- ONLY authorized admin can delete/purge sessions
CREATE POLICY "Admin can delete sessions"
  ON public.visitor_sessions FOR DELETE
  TO authenticated
  USING (public.is_admin());


-- 5. HARDEN ANALYTICS EVENTS TABLE
ALTER TABLE public.analytics_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can record analytics events" ON public.analytics_events;
DROP POLICY IF EXISTS "Admins can view analytics events" ON public.analytics_events;
DROP POLICY IF EXISTS "Admins can delete analytics events" ON public.analytics_events;
DROP POLICY IF EXISTS "Admin can view analytics events" ON public.analytics_events;
DROP POLICY IF EXISTS "Admin can delete analytics events" ON public.analytics_events;

-- Public visitors can insert legitimate analytics events
CREATE POLICY "Public can record analytics events"
  ON public.analytics_events FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    event_type IN ('page_view', 'product_view', 'product_click', 'affiliate_click')
  );

-- ONLY authorized admin can read analytics events (BLOCKS ALL PUBLIC & NON-ADMIN ACCESS)
CREATE POLICY "Admin can view analytics events"
  ON public.analytics_events FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- ONLY authorized admin can purge analytics events
CREATE POLICY "Admin can delete analytics events"
  ON public.analytics_events FOR DELETE
  TO authenticated
  USING (public.is_admin());


-- 6. HARDEN ANALYTICS RPC FUNCTIONS (EXPLICIT ADMIN GUARDS)
-- Drop existing functions first to prevent PostgreSQL 42P13 return type conflict
DROP FUNCTION IF EXISTS public.get_analytics_summary(TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.get_analytics_summary();

CREATE OR REPLACE FUNCTION public.get_analytics_summary(
  p_start_time TIMESTAMPTZ DEFAULT '-infinity'::TIMESTAMPTZ,
  p_end_time TIMESTAMPTZ DEFAULT 'infinity'::TIMESTAMPTZ
)
RETURNS TABLE (
  total_visits BIGINT,
  unique_visitors BIGINT,
  total_product_views BIGINT,
  total_product_clicks BIGINT,
  total_affiliate_clicks BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
BEGIN
  -- Explicit admin authorization check prevents direct RPC bypass
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: Administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    (SELECT COUNT(DISTINCT session_id) FROM public.analytics_events WHERE created_at >= p_start_time AND created_at <= p_end_time) AS total_visits,
    (SELECT COUNT(DISTINCT visitor_id) FROM public.analytics_events WHERE created_at >= p_start_time AND created_at <= p_end_time) AS unique_visitors,
    (SELECT COUNT(*) FROM public.analytics_events WHERE event_type = 'product_view' AND created_at >= p_start_time AND created_at <= p_end_time) AS total_product_views,
    (SELECT COUNT(*) FROM public.analytics_events WHERE event_type = 'product_click' AND created_at >= p_start_time AND created_at <= p_end_time) AS total_product_clicks,
    (SELECT COUNT(*) FROM public.analytics_events WHERE event_type = 'affiliate_click' AND created_at >= p_start_time AND created_at <= p_end_time) AS total_affiliate_clicks;
END;
$$;

REVOKE ALL ON FUNCTION public.get_analytics_summary(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_analytics_summary(TIMESTAMPTZ, TIMESTAMPTZ) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_summary(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;


-- Drop existing function first to prevent PostgreSQL 42P13 return type conflict
DROP FUNCTION IF EXISTS public.get_product_performance(TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.get_product_performance();

CREATE OR REPLACE FUNCTION public.get_product_performance(
  p_start_time TIMESTAMPTZ DEFAULT '-infinity'::TIMESTAMPTZ,
  p_end_time TIMESTAMPTZ DEFAULT 'infinity'::TIMESTAMPTZ
)
RETURNS TABLE (
  product_id TEXT,
  product_name TEXT,
  category TEXT,
  gender TEXT,
  price NUMERIC,
  images JSONB,
  total_views BIGINT,
  unique_visitors BIGINT,
  product_clicks BIGINT,
  affiliate_clicks BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
BEGIN
  -- Explicit admin authorization check prevents direct RPC bypass
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: Administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    p.id::text AS product_id,
    p.name AS product_name,
    p.category,
    p.gender,
    p.price,
    p.images,
    COALESCE(stats.views, 0) AS total_views,
    COALESCE(stats.unique_visitors, 0) AS unique_visitors,
    COALESCE(stats.p_clicks, 0) AS product_clicks,
    COALESCE(stats.a_clicks, 0) AS affiliate_clicks
  FROM public.products p
  LEFT JOIN (
    SELECT
      analytics_events.product_id,
      COUNT(*) FILTER (WHERE event_type = 'product_view') AS views,
      COUNT(DISTINCT visitor_id) AS unique_visitors,
      COUNT(*) FILTER (WHERE event_type = 'product_click') AS p_clicks,
      COUNT(*) FILTER (WHERE event_type = 'affiliate_click') AS a_clicks
    FROM public.analytics_events
    WHERE created_at >= p_start_time AND created_at <= p_end_time
    GROUP BY analytics_events.product_id
  ) stats ON p.id::text = stats.product_id
  ORDER BY affiliate_clicks DESC, total_views DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_product_performance(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_product_performance(TIMESTAMPTZ, TIMESTAMPTZ) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_product_performance(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;
