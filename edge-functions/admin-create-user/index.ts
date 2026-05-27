// ============================================================
//  Edge Function: admin-create-user
//  Deployed at: supabase/functions/admin-create-user/index.ts
//
//  Creates a new Supabase Auth user + profile row, OR updates
//  the profile/role of an existing user if the email is already
//  registered.
//
//  Called by: adminCreateUser() in script.js
//  Required env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
// ============================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  // ── CORS preflight ───────────────────────────────────────────
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    // ── 1. Verify calling user is an authenticated Admin ─────────
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Missing Authorization header.' }, 401)

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    )

    // Verify the JWT belongs to a real, active session
    const supabaseUser = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    )
    const { data: { user: caller }, error: callerErr } = await supabaseUser.auth.getUser()
    if (callerErr || !caller) return json({ error: 'Unauthorized.' }, 401)

    // Check the caller is an admin in profiles table
    const { data: callerProfile } = await supabaseAdmin
      .from('profiles')
      .select('role')
      .eq('id', caller.id)
      .single()
    if (!callerProfile || callerProfile.role !== 'admin') {
      return json({ error: 'Admin role required.' }, 403)
    }

    // ── 2. Parse and validate input ──────────────────────────────
    const body = await req.json().catch(() => ({}))
    const { email, password, full_name, role } = body as {
      email?: string
      password?: string
      full_name?: string
      role?: string
    }

    if (!email || !role) return json({ error: 'email and role are required.' }, 400)

    const VALID_ROLES = ['admin', 'editor', 'viewer']
    if (!VALID_ROLES.includes(role)) {
      return json({ error: `Invalid role "${role}". Must be admin, editor, or viewer.` }, 400)
    }

    // ── 3. Try to create the Auth user ───────────────────────────
    let userId: string
    let isExisting = false

    const createPayload: Record<string, unknown> = {
      email,
      email_confirm: true,                // skip confirmation email
      user_metadata: { full_name: full_name ?? '' },
    }
    if (password) createPayload.password = password

    const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser(
      createPayload as Parameters<typeof supabaseAdmin.auth.admin.createUser>[0],
    )

    if (createErr) {
      // ── 4. If the user already exists, look them up ─────────────
      const isAlreadyExists = /already registered|already exists|email.*exist|duplicate/i.test(
        createErr.message,
      )
      if (!isAlreadyExists) {
        console.error('[admin-create-user] createUser error:', createErr.message)
        return json({ error: createErr.message }, 400)
      }

      isExisting = true

      // List all auth users and find by email.
      // For large deployments add pagination; for a CRM panel this is fine.
      const { data: list, error: listErr } = await supabaseAdmin.auth.admin.listUsers({
        perPage: 1000,
        page: 1,
      })
      if (listErr) {
        console.error('[admin-create-user] listUsers error:', listErr.message)
        return json({ error: 'Could not look up existing user: ' + listErr.message }, 500)
      }

      const existing = list.users.find(
        (u) => u.email?.toLowerCase() === email.toLowerCase(),
      )
      if (!existing) {
        return json({ error: 'User exists in Auth but could not be found by email.' }, 500)
      }
      userId = existing.id
    } else {
      userId = created.user.id
    }

    // ── 5. Upsert the profile row ────────────────────────────────
    const { error: profileErr } = await supabaseAdmin
      .from('profiles')
      .upsert(
        {
          id:        userId,
          email,
          full_name: full_name ?? '',
          role,
          active:    true,
        },
        { onConflict: 'id' },
      )

    if (profileErr) {
      console.error('[admin-create-user] profile upsert error:', profileErr.message)
      return json({ error: 'User created but profile update failed: ' + profileErr.message }, 500)
    }

    // ── 6. Return success ────────────────────────────────────────
    const message = isExisting
      ? 'Existing user access updated'
      : 'User created successfully'

    console.info(`[admin-create-user] ${message} — email: ${email}, role: ${role}, id: ${userId}`)

    return json({ id: userId, email, role, message, existing: isExisting })

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[admin-create-user] Unhandled error:', msg)
    return json({ error: msg || 'Internal server error.' }, 500)
  }
})
