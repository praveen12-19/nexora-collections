import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase, isSupabaseConfigured } from '../services/supabase';
import { AdminUser, AdminAuthState } from '../types/admin';
import { analyticsService } from '../services/analyticsService';

const ADMIN_DEVICE_KEY = 'nexora_admin_device';
const LEGACY_ADMIN_STORAGE_KEY = 'nexora_admin_user';

export function useAdminAuth() {
  const [state, setState] = useState<AdminAuthState>({
    user: null,
    isAuthenticated: false,
    isLoading: true,
    error: null,
  });

  const isMountedRef = useRef<boolean>(true);

  /**
   * Authorize user against public.admin_users table.
   * Authentication alone does NOT grant access; user MUST exist in admin_users.
   */
  const verifyAdminAuthorization = useCallback(
    async (userId: string, email: string): Promise<AdminUser | null> => {
      try {
        const { data: adminRecord, error: adminErr } = await supabase
          .from('admin_users')
          .select('id, role, created_at')
          .eq('id', userId)
          .maybeSingle();

        if (adminErr || !adminRecord) {
          return null;
        }

        return {
          id: userId,
          email: email || '',
          role: (adminRecord.role as 'admin' | 'superadmin') || 'admin',
          created_at: adminRecord.created_at,
        };
      } catch (err) {
        console.error('Error verifying admin authorization:', err);
        return null;
      }
    },
    []
  );

  // Initialize Supabase Auth session and subscribe to auth state changes
  useEffect(() => {
    isMountedRef.current = true;

    // Purge any legacy insecure LocalStorage credentials bypass
    try {
      localStorage.removeItem(LEGACY_ADMIN_STORAGE_KEY);
    } catch {
      // Ignore in restricted environments
    }

    if (!isSupabaseConfigured()) {
      setState({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        error: 'Supabase configuration is missing. Administrator authentication requires active Supabase credentials.',
      });
      return;
    }

    // 1. Check existing persistent Supabase Auth session
    async function initSession() {
      try {
        const {
          data: { session },
          error: sessionError,
        } = await supabase.auth.getSession();

        if (sessionError || !session?.user) {
          if (isMountedRef.current) {
            setState({
              user: null,
              isAuthenticated: false,
              isLoading: false,
              error: null,
            });
          }
          return;
        }

        // Verify authorization in admin_users table
        const adminUser = await verifyAdminAuthorization(
          session.user.id,
          session.user.email || ''
        );

        if (adminUser) {
          if (isMountedRef.current) {
            localStorage.setItem(ADMIN_DEVICE_KEY, 'true');
            setState({
              user: adminUser,
              isAuthenticated: true,
              isLoading: false,
              error: null,
            });
          }
        } else {
          // Authenticated with Supabase, but not authorized in admin_users
          console.warn('Authenticated user is not in admin_users; signing out');
          await supabase.auth.signOut();
          if (isMountedRef.current) {
            setState({
              user: null,
              isAuthenticated: false,
              isLoading: false,
              error: 'Access denied: Your account is not authorized as an administrator.',
            });
          }
        }
      } catch (err: any) {
        console.error('Session initialization error:', err);
        if (isMountedRef.current) {
          setState({
            user: null,
            isAuthenticated: false,
            isLoading: false,
            error: null,
          });
        }
      }
    }

    initSession();

    // 2. Real-time auth state listener
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!isMountedRef.current) return;

      if (event === 'SIGNED_OUT' || !session?.user) {
        setState({
          user: null,
          isAuthenticated: false,
          isLoading: false,
          error: null,
        });
        return;
      }

      if (
        event === 'SIGNED_IN' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'USER_UPDATED'
      ) {
        const adminUser = await verifyAdminAuthorization(
          session.user.id,
          session.user.email || ''
        );

        if (adminUser) {
          localStorage.setItem(ADMIN_DEVICE_KEY, 'true');
          setState({
            user: adminUser,
            isAuthenticated: true,
            isLoading: false,
            error: null,
          });
        } else {
          await supabase.auth.signOut();
          setState({
            user: null,
            isAuthenticated: false,
            isLoading: false,
            error: 'Access denied: Your account is not authorized as an administrator.',
          });
        }
      }
    });

    return () => {
      isMountedRef.current = false;
      subscription.unsubscribe();
    };
  }, [verifyAdminAuthorization]);

  /**
   * Authenticate administrator using genuine Supabase Auth
   */
  const login = useCallback(
    async (emailOrUsername: string, pass: string): Promise<boolean> => {
      setState((prev) => ({ ...prev, isLoading: true, error: null }));

      if (!isSupabaseConfigured()) {
        setState((prev) => ({
          ...prev,
          isLoading: false,
          error: 'Supabase is not configured. Please set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
        }));
        return false;
      }

      const email = emailOrUsername.trim();
      const password = pass;

      if (!email || !password) {
        setState((prev) => ({
          ...prev,
          isLoading: false,
          error: 'Please enter both your admin email and password.',
        }));
        return false;
      }

      try {
        // 1. Genuine Supabase Auth sign-in
        const { data: authData, error: authError } =
          await supabase.auth.signInWithPassword({
            email,
            password,
          });

        if (authError || !authData?.user) {
          const errorMessage =
            authError?.message === 'Invalid login credentials'
              ? 'Invalid admin email or password. Please verify and try again.'
              : authError?.message || 'Authentication failed. Please try again.';

          setState((prev) => ({
            ...prev,
            isLoading: false,
            error: errorMessage,
          }));
          return false;
        }

        // 2. Authorization check against public.admin_users
        const adminUser = await verifyAdminAuthorization(
          authData.user.id,
          authData.user.email || email
        );

        if (!adminUser) {
          // Non-admin user signed in: revoke session immediately
          await supabase.auth.signOut();
          setState((prev) => ({
            ...prev,
            isLoading: false,
            user: null,
            isAuthenticated: false,
            error:
              'Access denied: This account is authenticated but does not have administrator privileges.',
          }));
          return false;
        }

        // 3. Mark admin device and purge pre-login unauthenticated session from analytics
        localStorage.setItem(ADMIN_DEVICE_KEY, 'true');
        analyticsService.purgeCurrentSessionFromAnalytics().catch(() => {});

        setState({
          user: adminUser,
          isAuthenticated: true,
          isLoading: false,
          error: null,
        });

        return true;
      } catch (err: any) {
        console.error('Admin login error:', err);
        setState((prev) => ({
          ...prev,
          isLoading: false,
          error: err?.message || 'An unexpected error occurred during authentication.',
        }));
        return false;
      }
    },
    [verifyAdminAuthorization]
  );

  /**
   * Secure logout using genuine Supabase Auth
   */
  const logout = useCallback(async (): Promise<void> => {
    setState((prev) => ({ ...prev, isLoading: true }));
    try {
      if (isSupabaseConfigured()) {
        await supabase.auth.signOut();
      }
    } catch (err) {
      console.warn('Sign out error:', err);
    } finally {
      try {
        localStorage.removeItem(LEGACY_ADMIN_STORAGE_KEY);
      } catch {}

      setState({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        error: null,
      });
    }
  }, []);

  return {
    ...state,
    login,
    logout,
  };
}
