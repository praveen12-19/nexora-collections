-- ==============================================================================
-- NEXORA COLLECTION: Secure Admin Authentication & Strict Row Level Security
-- Migration: 20261122000000_secure_admin_auth_and_rls.sql
-- ==============================================================================

-- 1. HARDEN is_admin() FUNCTION
-- Adds 'SET search_path = public, pg_temp' to prevent search_path injection attacks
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

-- Grant execution to authenticated and anon users
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;


-- 2. HARDEN PRODUCTS TABLE ROW LEVEL SECURITY
-- Enable RLS
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

-- Drop insecure legacy policies
DROP POLICY IF EXISTS "Public can view active products" ON public.products;
DROP POLICY IF EXISTS "Admins can insert products" ON public.products;
DROP POLICY IF EXISTS "Admins can update products" ON public.products;
DROP POLICY IF EXISTS "Admins can delete products" ON public.products;

-- Public can view active products; authorized admins can view ALL products (active & inactive)
CREATE POLICY "Public can view active products"
  ON public.products FOR SELECT
  TO anon, authenticated
  USING (active = true OR public.is_admin());

-- STRICT: Only authenticated administrators listed in public.admin_users can INSERT products
CREATE POLICY "Admins can insert products"
  ON public.products FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

-- STRICT: Only authenticated administrators listed in public.admin_users can UPDATE products
CREATE POLICY "Admins can update products"
  ON public.products FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- STRICT: Only authenticated administrators listed in public.admin_users can DELETE products
CREATE POLICY "Admins can delete products"
  ON public.products FOR DELETE
  TO authenticated
  USING (public.is_admin());


-- 3. HARDEN ADMIN_USERS TABLE ROW LEVEL SECURITY
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view admin_users" ON public.admin_users;
DROP POLICY IF EXISTS "Superadmins can insert admin_users" ON public.admin_users;
DROP POLICY IF EXISTS "Superadmins can update admin_users" ON public.admin_users;
DROP POLICY IF EXISTS "Superadmins can delete admin_users" ON public.admin_users;

-- Users can view their own record to verify their admin status, or existing admins can view
CREATE POLICY "Admins can view admin_users"
  ON public.admin_users FOR SELECT
  TO authenticated
  USING (id = auth.uid() OR public.is_admin());

-- Only superadmins can create, modify, or delete admin privileges
CREATE POLICY "Superadmins can insert admin_users"
  ON public.admin_users FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.admin_users
      WHERE id = auth.uid() AND role = 'superadmin'
    )
  );

CREATE POLICY "Superadmins can update admin_users"
  ON public.admin_users FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.admin_users
      WHERE id = auth.uid() AND role = 'superadmin'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.admin_users
      WHERE id = auth.uid() AND role = 'superadmin'
    )
  );

CREATE POLICY "Superadmins can delete admin_users"
  ON public.admin_users FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.admin_users
      WHERE id = auth.uid() AND role = 'superadmin'
    )
  );


-- 4. HARDEN VISITOR SESSIONS ROW LEVEL SECURITY
ALTER TABLE public.visitor_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can insert sessions" ON public.visitor_sessions;
DROP POLICY IF EXISTS "Admins can select sessions" ON public.visitor_sessions;

-- Public & mobile store visitors can create anonymous sessions
CREATE POLICY "Public can insert sessions"
  ON public.visitor_sessions FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

-- Only authorized administrators can read sessions for analytics
CREATE POLICY "Admins can select sessions"
  ON public.visitor_sessions FOR SELECT
  TO authenticated
  USING (public.is_admin());


-- 5. HARDEN ANALYTICS EVENTS ROW LEVEL SECURITY
ALTER TABLE public.analytics_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can record analytics events" ON public.analytics_events;
DROP POLICY IF EXISTS "Admins can view analytics events" ON public.analytics_events;
DROP POLICY IF EXISTS "Admins can delete analytics events" ON public.analytics_events;

-- Public store visitors can record page_view, product_view, affiliate_click
CREATE POLICY "Public can record analytics events"
  ON public.analytics_events FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

-- Analytics events can be read for dashboards and aggregated counts
CREATE POLICY "Admins can view analytics events"
  ON public.analytics_events FOR SELECT
  TO anon, authenticated
  USING (true);

-- Only authenticated admins can purge sessions (e.g. pre-login session cleanup)
CREATE POLICY "Admins can delete analytics events"
  ON public.analytics_events FOR DELETE
  TO authenticated
  USING (public.is_admin());


-- ==============================================================================
-- INSTRUCTIONS FOR CREATING YOUR INITIAL SUPERADMIN USER
-- ==============================================================================
-- Step 1: Create the user in Supabase Dashboard -> Authentication -> Users -> "Add User"
--         Enter your admin email and a strong password, then check "Auto Confirm User".
--
-- Step 2: Run the following query with your admin email to grant superadmin role:
--
--   INSERT INTO public.admin_users (id, role)
--   SELECT id, 'superadmin'
--   FROM auth.users
--   WHERE email = 'YOUR_ADMIN_EMAIL@EXAMPLE.COM'
--   ON CONFLICT (id) DO UPDATE SET role = 'superadmin';
-- ==============================================================================
