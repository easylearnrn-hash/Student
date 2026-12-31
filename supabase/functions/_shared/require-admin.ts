import { supabaseSecretKey } from './secret-key.ts';

/** Bearer token of a request: a user's session token, or this project's secret key when another function calls. */
export function bearer(req: Request): string {
  return (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
}

export function isServerCall(token: string): boolean {
  const key = supabaseSecretKey();
  if (!key || token.length !== key.length) return false;
  let diff = 0;
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

/** True only for a signed-in user listed in admin_accounts. `sb` must use the secret key. */
// deno-lint-ignore no-explicit-any
export async function isAdminToken(sb: any, token: string): Promise<boolean> {
  if (!token) return false;
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) return false;
  const { data: admin, error: adminError } = await sb.from('admin_accounts').select('*').eq('auth_user_id', data.user.id).maybeSingle();
  if (adminError) throw adminError;
  return !!admin && admin.is_active !== false;
}
