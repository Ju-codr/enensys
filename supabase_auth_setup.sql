-- ============================================================
--  ENENSYS Global Partner Network – Auth & Roles Setup
--  PATCH v1.9  –  Run this in Supabase SQL Editor
-- ============================================================


-- ============================================================
-- 1. PROFILES TABLE
--    Linked 1-to-1 with auth.users via id (UUID).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.profiles (
  id          uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email       text        NOT NULL,
  full_name   text        NOT NULL DEFAULT '',
  role        text        NOT NULL DEFAULT 'viewer'
                          CHECK (role IN ('admin', 'editor', 'viewer')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Auto-update updated_at on row change
CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_profiles_updated_at ON public.profiles;
CREATE TRIGGER set_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();


-- ============================================================
-- 2. AUTO-CREATE PROFILE ON SIGN-UP
--    Fires when a new user registers via Supabase Auth.
--    Defaults role to 'viewer' – admin must promote manually.
-- ============================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, role)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', ''),
    'viewer'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();


-- ============================================================
-- 3. ROW LEVEL SECURITY – profiles table
-- ============================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Drop existing policies to avoid conflicts
DROP POLICY IF EXISTS "profiles: authenticated read own"    ON public.profiles;
DROP POLICY IF EXISTS "profiles: admin read all"            ON public.profiles;
DROP POLICY IF EXISTS "profiles: admin insert"              ON public.profiles;
DROP POLICY IF EXISTS "profiles: admin update"              ON public.profiles;
DROP POLICY IF EXISTS "profiles: admin delete"              ON public.profiles;

-- Any authenticated user can read their own profile
CREATE POLICY "profiles: authenticated read own"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

-- Admins can read all profiles
CREATE POLICY "profiles: admin read all"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p2
      WHERE p2.id = auth.uid() AND p2.role = 'admin'
    )
  );

-- Admins can insert new profiles
CREATE POLICY "profiles: admin insert"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles p2
      WHERE p2.id = auth.uid() AND p2.role = 'admin'
    )
  );

-- Admins can update any profile (for role changes)
CREATE POLICY "profiles: admin update"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p2
      WHERE p2.id = auth.uid() AND p2.role = 'admin'
    )
  );

-- Admins can delete profiles
CREATE POLICY "profiles: admin delete"
  ON public.profiles FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p2
      WHERE p2.id = auth.uid() AND p2.role = 'admin'
    )
  );


-- ============================================================
-- 4. ROW LEVEL SECURITY – business_partners table
--    Replace the current unrestricted policies.
-- ============================================================

ALTER TABLE public.business_partners ENABLE ROW LEVEL SECURITY;

-- Drop any existing open/unrestricted policies
DROP POLICY IF EXISTS "Allow public read"          ON public.business_partners;
DROP POLICY IF EXISTS "Allow public write"         ON public.business_partners;
DROP POLICY IF EXISTS "Allow all"                  ON public.business_partners;
DROP POLICY IF EXISTS "bp: authenticated read"     ON public.business_partners;
DROP POLICY IF EXISTS "bp: editor insert"          ON public.business_partners;
DROP POLICY IF EXISTS "bp: editor update"          ON public.business_partners;
DROP POLICY IF EXISTS "bp: admin delete"           ON public.business_partners;

-- All authenticated users can read
CREATE POLICY "bp: authenticated read"
  ON public.business_partners FOR SELECT
  TO authenticated
  USING (true);

-- Admins and Editors can insert
CREATE POLICY "bp: editor insert"
  ON public.business_partners FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'editor')
    )
  );

-- Admins and Editors can update
CREATE POLICY "bp: editor update"
  ON public.business_partners FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'editor')
    )
  );

-- Only Admins can delete
CREATE POLICY "bp: admin delete"
  ON public.business_partners FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role = 'admin'
    )
  );

-- Block all anonymous access (anon key cannot read or write)
-- (Policies above are TO authenticated only, so anon is excluded by default)


-- ============================================================
-- 5. PROMOTE YOUR FIRST ADMIN
--    Replace the email below with your real account email.
--    Run this AFTER the user has signed up at least once.
-- ============================================================

-- UPDATE public.profiles
-- SET role = 'admin'
-- WHERE email = 'justin@enensys.com';


-- ============================================================
-- 6. VERIFY SETUP
-- ============================================================

-- Check profiles table exists
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name = 'profiles';

-- Check policies on business_partners
SELECT policyname, cmd, roles
FROM pg_policies
WHERE tablename = 'business_partners'
ORDER BY policyname;

-- Check policies on profiles
SELECT policyname, cmd, roles
FROM pg_policies
WHERE tablename = 'profiles'
ORDER BY policyname;


-- ============================================================
-- PATCH v2.0 – Self Registration additions
-- ============================================================

-- The handle_new_user trigger (already defined above) automatically
-- creates a profiles row with role='viewer' on every sign-up.
-- No additional SQL needed for self-registration.

-- To allow users to upsert their own profile on sign-up
-- (needed if the trigger fires after the JS upsert attempt):
DROP POLICY IF EXISTS "profiles: self upsert on register" ON public.profiles;
CREATE POLICY "profiles: self upsert on register"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

-- Allow users to read their own profile (already exists from v1.9
-- but re-stated here for clarity):
-- The policy "profiles: authenticated read own" covers this.

-- ============================================================
-- EMAIL CONFIRMATION (optional)
-- ============================================================
-- By default Supabase requires email confirmation.
-- To disable it (easier testing), go to:
--   Supabase Dashboard -> Authentication -> Settings
--   -> "Enable email confirmations" -> OFF
--
-- For production, keep it ON. The JS handles both flows:
-- - Confirmation required: shows success message, user clicks link
-- - Confirmation off: signs in immediately after register

-- ============================================================
-- PROMOTE USERS TO EDITOR OR ADMIN
-- ============================================================

-- Promote to editor:
-- UPDATE public.profiles SET role = 'editor' WHERE email = 'colleague@enensys.com';

-- Promote to admin:
-- UPDATE public.profiles SET role = 'admin' WHERE email = 'justin@enensys.com';

-- View all users and their roles:
-- SELECT email, full_name, role, created_at FROM public.profiles ORDER BY created_at;

-- ============================================================
-- REDIRECT URL (for password reset emails)
-- ============================================================
-- In Supabase Dashboard -> Authentication -> URL Configuration:
-- Add your deployed URL to "Redirect URLs", e.g.:
--   https://your-dashboard.netlify.app/
--   http://localhost:8080/  (for local dev)
