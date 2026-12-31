/**
 * ARNOMA – gmail-oauth-callback: turns Google's one-time code into tokens (Payment-Records.html → Connect Gmail).
 * POST { code, redirect_uri, userId } with an admin JWT → { access_token, expires_at }. The refresh token is only stored.
 *
 * Deploy: supabase functions deploy gmail-oauth-callback --no-verify-jwt --project-ref zlvnxvrzotamhpezqedr
 */
import { googleToken, handler, HttpError, sb } from '../_shared/gmail.ts';

Deno.serve(handler(async ({ code, redirect_uri, userId }) => {
  if (!code || !redirect_uri || !userId) throw new HttpError(400, 'Missing code, redirect_uri or userId');
  const token = await googleToken({ grant_type: 'authorization_code', code: String(code), redirect_uri: String(redirect_uri) });

  const row: Record<string, unknown> = {
    user_id: String(userId),
    access_token: token.access_token,
    expires_at: token.expires_at,
    token_type: token.token_type ?? 'Bearer',
    scope: token.scope ?? null,
    updated_at: new Date().toISOString(),
  };
  if (token.refresh_token) row.refresh_token = token.refresh_token; // Google may omit it; keep the stored one then
  const { error } = await sb.from('gmail_credentials').upsert(row, { onConflict: 'user_id' });
  if (error) throw error;
  return { access_token: token.access_token, expires_at: token.expires_at };
}));
