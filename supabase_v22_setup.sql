-- ============================================================
--  ENENSYS Global Partner Network
--  PATCH v2.2 – Access Management & Security Audit Logs
--  Run this in Supabase SQL Editor (after v1.9 / v2.0 scripts)
-- ============================================================


-- ============================================================
-- 1. UPDATE profiles TABLE — add new v2.2 columns
-- ============================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS active              boolean     NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS must_change_password boolean    NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_login_at       timestamptz,
  ADD COLUMN IF NOT EXISTS created_by          uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by          uuid        REFERENCES auth.users(id) ON DELETE SET NULL;

-- Index for admin user list queries
CREATE INDEX IF NOT EXISTS profiles_role_idx    ON public.profiles (role);
CREATE INDEX IF NOT EXISTS profiles_active_idx  ON public.profiles (active);


-- ============================================================
-- 2. auth_activity_logs TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.auth_activity_logs (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  email       text,
  role        text,
  action      text        NOT NULL,
  ip_address  text,                    -- populated by Edge Function if deployed
  user_agent  text,
  metadata    jsonb       DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS logs_user_id_idx   ON public.auth_activity_logs (user_id);
CREATE INDEX IF NOT EXISTS logs_action_idx    ON public.auth_activity_logs (action);
CREATE INDEX IF NOT EXISTS logs_created_idx   ON public.auth_activity_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS logs_email_idx     ON public.auth_activity_logs (email);


-- ============================================================
-- 3. RLS — auth_activity_logs
-- ============================================================

ALTER TABLE public.auth_activity_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "logs: insert own"    ON public.auth_activity_logs;
DROP POLICY IF EXISTS "logs: admin read all" ON public.auth_activity_logs;

-- Any authenticated user can insert their own log entries
CREATE POLICY "logs: insert own"
  ON public.auth_activity_logs FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id OR user_id IS NULL);

-- Only admins can read logs
CREATE POLICY "logs: admin read all"
  ON public.auth_activity_logs FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role = 'admin'
    )
  );


-- ============================================================
-- 4. UPDATED RLS on profiles (v2.2 — admin can also update
--    the new active / must_change_password / role columns)
-- ============================================================

-- Drop old permissive insert policy that allowed self-register
DROP POLICY IF EXISTS "profiles: self upsert on register" ON public.profiles;

-- Re-create clean policies
DROP POLICY IF EXISTS "profiles: authenticated read own"    ON public.profiles;
DROP POLICY IF EXISTS "profiles: admin read all"            ON public.profiles;
DROP POLICY IF EXISTS "profiles: admin insert"              ON public.profiles;
DROP POLICY IF EXISTS "profiles: admin update"              ON public.profiles;
DROP POLICY IF EXISTS "profiles: admin delete"              ON public.profiles;

CREATE POLICY "profiles: read own"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

CREATE POLICY "profiles: admin read all"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.profiles p2
            WHERE p2.id = auth.uid() AND p2.role = 'admin')
  );

CREATE POLICY "profiles: admin insert"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.profiles p2
            WHERE p2.id = auth.uid() AND p2.role = 'admin')
  );

CREATE POLICY "profiles: admin update"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.profiles p2
            WHERE p2.id = auth.uid() AND p2.role = 'admin')
  );

CREATE POLICY "profiles: admin delete"
  ON public.profiles FOR DELETE
  TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.profiles p2
            WHERE p2.id = auth.uid() AND p2.role = 'admin')
  );

-- Allow users to update their own last_login_at and must_change_password
CREATE POLICY "profiles: self update own"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id);


-- ============================================================
-- 5. REMOVE PUBLIC SELF-REGISTRATION
--    Disable sign-ups in Supabase Dashboard:
--    Authentication → Settings → "Disable signup" → ON
--    (This is a dashboard setting, not SQL)
-- ============================================================


-- ============================================================
-- 6. EDGE FUNCTION — admin-create-user (optional but recommended)
--    Allows admin to create users without exposing service_role key
--    Deploy with: supabase functions deploy admin-create-user
--    File: supabase/functions/admin-create-user/index.ts
-- ============================================================

/*
  // supabase/functions/admin-create-user/index.ts
  import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

  Deno.serve(async (req) => {
    const authHeader = req.headers.get('Authorization')
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const anonKey     = Deno.env.get('SUPABASE_ANON_KEY')!

    // Verify caller is an admin
    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader! } }
    })
    const { data: { user } } = await callerClient.auth.getUser()
    if (!user) return new Response('Unauthorized', { status: 401 })

    const { data: profile } = await callerClient
      .from('profiles').select('role').eq('id', user.id).single()
    if (profile?.role !== 'admin')
      return new Response('Forbidden', { status: 403 })

    const { name, email, role, password } = await req.json()
    if (!email || !password) return new Response('Bad Request', { status: 400 })

    // Create user with service_role key (server-side only)
    const adminClient = createClient(supabaseUrl, serviceKey)
    const { data: newUser, error } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: name },
    })
    if (error) return new Response(error.message, { status: 400 })

    await adminClient.from('profiles').upsert({
      id: newUser.user.id,
      email,
      full_name: name,
      role,
      active: true,
      must_change_password: true,
      created_by: user.id,
    }, { onConflict: 'id' })

    return new Response(JSON.stringify({ id: newUser.user.id, email }), {
      headers: { 'Content-Type': 'application/json' }
    })
  })
*/


-- ============================================================
-- 7. FIRST ADMIN SETUP
-- ============================================================

-- After running this script, promote your admin account:
-- UPDATE public.profiles
-- SET role = 'admin', active = true, must_change_password = false
-- WHERE email = 'justin@enensys.com';

-- View all users:
-- SELECT id, email, full_name, role, active, must_change_password,
--        last_login_at, created_at
-- FROM public.profiles ORDER BY created_at;

-- View recent login activity:
-- SELECT email, role, action, user_agent, created_at
-- FROM public.auth_activity_logs
-- ORDER BY created_at DESC LIMIT 50;


-- ============================================================
-- 8. DISABLE PUBLIC SIGNUP (reminder)
-- ============================================================
-- In Supabase Dashboard:
--   Authentication → Providers → Email → "Confirm email" → your choice
--   Authentication → Settings → "Enable new user signups" → DISABLED
--
-- This prevents anyone from self-registering via the API.
-- Users can only be created by Admin via the Admin Panel.


-- ============================================================
-- PATCH v2.3 — Activity Logs additions
-- ============================================================

-- Ensure count() works efficiently for pagination
CREATE INDEX IF NOT EXISTS logs_composite_idx
  ON public.auth_activity_logs (action, email, created_at DESC);

-- Allow authenticated users to insert with null user_id
-- (needed for login_failed before session is established)
DROP POLICY IF EXISTS "logs: insert own"   ON public.auth_activity_logs;
DROP POLICY IF EXISTS "logs: anon insert"  ON public.auth_activity_logs;

CREATE POLICY "logs: insert own"
  ON public.auth_activity_logs FOR INSERT
  TO authenticated
  WITH CHECK (true);  -- user_id may be null for failed logins

-- Note: login_failed logs are sent from the frontend BEFORE
-- the Supabase session is created, so user_id will be null.
-- The email field is captured from the login form instead.

-- Quick query to see recent failures:
-- SELECT email, action, user_agent, created_at
-- FROM public.auth_activity_logs
-- WHERE action = 'login_failed'
-- ORDER BY created_at DESC LIMIT 20;
