/** Shared by gmail-oauth-callback and gmail-refresh-token: administrators only, tokens stay in gmail_credentials. */

// deno-lint-ignore-file no-explicit-any

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.1';
import { supabaseSecretKey } from './secret-key.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info',
};

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', supabaseSecretKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function requireAdmin(req: Request) {
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!jwt) throw new HttpError(401, 'Sign in required');
  const { data, error } = await sb.auth.getUser(jwt);
  if (error || !data?.user) throw new HttpError(401, 'Invalid session');
  const { data: admin, error: adminError } = await sb.from('admin_accounts').select('*').eq('auth_user_id', data.user.id).maybeSingle();
  if (adminError) throw adminError;
  if (!admin || admin.is_active === false) throw new HttpError(403, 'Administrators only');
}

/** Exchanges a code or refresh token at Google. */
export async function googleToken(params: Record<string, string>) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: Deno.env.get('GMAIL_CLIENT_ID') ?? '',
      client_secret: Deno.env.get('GMAIL_CLIENT_SECRET') ?? '',
      ...params,
    }),
  });
  const token = await res.json().catch(() => ({}));
  if (!res.ok || !token.access_token) {
    console.error('Google token error:', res.status, token.error);
    throw new HttpError(502, `Google refused the request: ${token.error_description || token.error || res.status}`);
  }
  return { ...token, expires_at: new Date(Date.now() + Number(token.expires_in || 3600) * 1000).toISOString() };
}

export function handler(run: (body: any) => Promise<{ access_token: string; expires_at: string }>) {
  return async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    try {
      await requireAdmin(req);
      const body = await req.json().catch(() => {
        throw new HttpError(400, 'Invalid JSON');
      });
      return json(await run(body ?? {}));
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error('gmail function error:', String((e as Error)?.message || 'unknown').slice(0, 300));
      return json({ error: 'Internal error' }, 500);
    }
  };
}
