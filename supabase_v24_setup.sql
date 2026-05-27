-- ============================================================
--  ENENSYS Business Partner Network
--  PATCH v2.4 — BP Change Logs Table
--  Run in Supabase SQL Editor
-- ============================================================


-- ============================================================
-- 1. bp_change_logs TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.bp_change_logs (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  bp_id       text,                      -- BP id (text or uuid)
  bp_name     text,                      -- company name for display
  user_id     uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  user_email  text,
  user_role   text,
  action      text        NOT NULL,      -- bp_created, field_updated, etc.
  field_name  text,                      -- human-readable field label
  old_value   text,
  new_value   text,
  metadata    jsonb       DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Indexes for fast lookups by BP and date
CREATE INDEX IF NOT EXISTS bp_logs_bp_id_idx     ON public.bp_change_logs (bp_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bp_logs_user_idx      ON public.bp_change_logs (user_id);
CREATE INDEX IF NOT EXISTS bp_logs_action_idx    ON public.bp_change_logs (action);
CREATE INDEX IF NOT EXISTS bp_logs_created_idx   ON public.bp_change_logs (created_at DESC);


-- ============================================================
-- 2. ROW LEVEL SECURITY — bp_change_logs
-- ============================================================

ALTER TABLE public.bp_change_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "bp_logs: insert authenticated"  ON public.bp_change_logs;
DROP POLICY IF EXISTS "bp_logs: admin read all"        ON public.bp_change_logs;
DROP POLICY IF EXISTS "bp_logs: editor/viewer read bp" ON public.bp_change_logs;

-- Any authenticated user can insert (logging their own actions)
CREATE POLICY "bp_logs: insert authenticated"
  ON public.bp_change_logs FOR INSERT
  TO authenticated
  WITH CHECK (true);

-- Admins can read all logs
CREATE POLICY "bp_logs: admin read all"
  ON public.bp_change_logs FOR SELECT
  TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.profiles p
            WHERE p.id = auth.uid() AND p.role = 'admin')
  );

-- Editors and viewers can read logs for BPs they can see
CREATE POLICY "bp_logs: editor/viewer read bp"
  ON public.bp_change_logs FOR SELECT
  TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.profiles p
            WHERE p.id = auth.uid() AND p.role IN ('editor', 'viewer'))
  );


-- ============================================================
-- 3. ENABLE REALTIME on bp_change_logs (for admin live feed)
-- ============================================================

-- In Supabase Dashboard → Database → Replication → Tables:
-- Enable replication for: bp_change_logs
-- (Or run the following if using supabase CLI)

-- ALTER PUBLICATION supabase_realtime ADD TABLE public.bp_change_logs;


-- ============================================================
-- 4. VERIFY
-- ============================================================

SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('bp_change_logs', 'auth_activity_logs', 'profiles', 'business_partners')
ORDER BY table_name;

-- Sample queries:

-- Latest changes to a specific BP:
-- SELECT field_name, old_value, new_value, user_email, created_at
-- FROM public.bp_change_logs
-- WHERE bp_id = 'YOUR-BP-ID'
-- ORDER BY created_at DESC LIMIT 20;

-- All belt changes:
-- SELECT bp_name, old_value, new_value, user_email, created_at
-- FROM public.bp_change_logs
-- WHERE field_name = 'Belt'
-- ORDER BY created_at DESC;

-- Activity by user:
-- SELECT user_email, action, bp_name, field_name, created_at
-- FROM public.bp_change_logs
-- WHERE user_email = 'user@enensys.com'
-- ORDER BY created_at DESC LIMIT 50;
