/**
 * ARNOMA – admin-student-auth Edge Function
 *
 * The two admin tasks that need the service role key. They run here so the key never reaches a browser.
 *
 * Actions (POST JSON { action, student_id, ... }, admin JWT required):
 *   view_as_student       → { token_hash, email }   one-time sign-in token (Student-Portal-Admin.html)
 *   set_student_password  → { auth_user_id }        { password }; creates the login if missing (Student-Manager.html)
 *
 * Neither action works on an administrator's account.
 * SUPABASE_URL / SUPABASE_SECRET_KEYS are injected automatically by Supabase.
 *
 * Deploy (auth is enforced inside the function):
 *   supabase functions deploy admin-student-auth --no-verify-jwt --project-ref zlvnxvrzotamhpezqedr
 */

// deno-lint-ignore-file no-explicit-any

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.1';
import { supabaseSecretKey } from '../_shared/secret-key.ts';

const SB_URL = Deno.env.get('SUPABASE_URL') ?? Deno.env.get('DB_URL') ?? '';
const SB_SERVICE_KEY = supabaseSecretKey();
const sb = createClient(SB_URL, SB_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info',
};

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function requireAdmin(req: Request): Promise<string> {
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!jwt) throw new HttpError(401, 'Sign in required');
  const { data, error } = await sb.auth.getUser(jwt);
  if (error || !data?.user) throw new HttpError(401, 'Invalid session');
  const { data: admin, error: adminError } = await sb.from('admin_accounts').select('*').eq('auth_user_id', data.user.id).maybeSingle();
  if (adminError) throw adminError;
  if (!admin || admin.is_active === false) throw new HttpError(403, 'Administrators only');
  return data.user.id;
}

async function assertNotAdminAccount(authUserId: string) {
  const { data, error } = await sb.from('admin_accounts').select('auth_user_id').eq('auth_user_id', authUserId).limit(1);
  if (error) throw error;
  if (data?.length) throw new HttpError(403, 'This student is linked to an administrator account');
}

async function loadStudent(rawId: unknown) {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'student_id required');
  const { data, error } = await sb.from('students').select('id, name, email, auth_user_id').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, 'Student not found');
  return data;
}

async function findUserIdByEmail(email: string): Promise<string | null> {
  const perPage = 1000;
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const users = data?.users || [];
    const match = users.find((u: any) => (u.email || '').toLowerCase() === email);
    if (match) return match.id;
    if (users.length < perPage) break;
  }
  return null;
}

async function viewAsStudent(body: any) {
  const student = await loadStudent(body.student_id);
  if (!student.auth_user_id) throw new HttpError(409, 'Student has no login yet');
  await assertNotAdminAccount(student.auth_user_id);

  // The login's own email is used: the one on the student record may have been edited since.
  const { data: account, error: accountError } = await sb.auth.admin.getUserById(student.auth_user_id);
  if (accountError || !account?.user?.email) throw new HttpError(409, 'Student login not found');

  const { data, error } = await sb.auth.admin.generateLink({ type: 'magiclink', email: account.user.email });
  if (error) throw error;
  const tokenHash = data?.properties?.hashed_token;
  if (!tokenHash || data.user?.id !== student.auth_user_id) throw new Error('unexpected sign-in link result');
  return { token_hash: tokenHash, email: account.user.email };
}

async function setStudentPassword(body: any) {
  const password = String(body.password || '');
  if (password.length < 8 || password.length > 72) throw new HttpError(400, 'Password must be 8–72 characters');
  const student = await loadStudent(body.student_id);
  const email = String(student.email || '').trim().toLowerCase();
  const user_metadata = { full_name: student.name || 'Student', role: 'student' };

  let userId: string | null = student.auth_user_id;
  if (!userId) {
    if (!email) throw new HttpError(400, 'Student has no email saved');
    const { data, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true, user_metadata });
    if (!error && data?.user) return { auth_user_id: data.user.id };
    if (!/already|exists/i.test(`${(error as any)?.code || ''} ${error?.message || ''}`)) {
      throw new HttpError(422, `Could not create the login: ${error?.message || 'unknown error'}`);
    }
    userId = await findUserIdByEmail(email);
    if (!userId) throw new HttpError(409, 'Could not find the student login');
    // Taking over this login would change another student's password and open their profile
    const { data: owner, error: ownerError } = await sb.from('students').select('name').eq('auth_user_id', userId).neq('id', student.id).limit(1);
    if (ownerError) throw ownerError;
    if (owner?.length) throw new HttpError(409, `${owner[0].name} already logs in with this email. Save a different email for this student`);
  }

  await assertNotAdminAccount(userId);
  const { error } = await sb.auth.admin.updateUserById(userId, { password, email_confirm: true, user_metadata });
  if (error) throw new HttpError(422, `Could not set the password: ${error.message}`);
  return { auth_user_id: userId };
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const adminId = await requireAdmin(req);
    let body: any;
    try {
      body = await req.json();
    } catch {
      throw new HttpError(400, 'Invalid JSON');
    }

    let result: unknown;
    if (body?.action === 'view_as_student') result = await viewAsStudent(body);
    else if (body?.action === 'set_student_password') result = await setStudentPassword(body);
    else throw new HttpError(400, 'Unknown action');

    console.log(`${body.action}: student ${Number(body.student_id)} by admin ${adminId}`);
    return json(result);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error('admin-student-auth error:', String((e as Error)?.message || 'unknown').slice(0, 300));
    return json({ error: 'Internal error' }, 500);
  }
});
