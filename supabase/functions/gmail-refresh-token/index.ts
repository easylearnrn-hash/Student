/**
 * ARNOMA – gmail-refresh-token: gets a fresh Gmail access token (Payment-Records.html).
 * POST { userId } with an admin JWT → { access_token, expires_at }.
 *
 * Deploy: supabase functions deploy gmail-refresh-token --no-verify-jwt --project-ref zlvnxvrzotamhpezqedr
 */
import { googleToken, handler, HttpError, sb } from '../_shared/gmail.ts';

Deno.serve(handler(async ({ userId }) => {
  if (!userId) throw new HttpError(400, 'Missing userId');
  const { data, error } = await sb.from('gmail_credentials').select('refresh_token').eq('user_id', String(userId)).maybeSingle();
  if (error) throw error;
  if (!data?.refresh_token) throw new HttpError(404, 'No refresh token found');

  const token = await googleToken({ grant_type: 'refresh_token', refresh_token: data.refresh_token });
  const { error: saveError } = await sb.from('gmail_credentials')
    .update({ access_token: token.access_token, expires_at: token.expires_at, updated_at: new Date().toISOString() })
    .eq('user_id', String(userId));
  if (saveError) console.error('could not store the new access token:', saveError.message);
  return { access_token: token.access_token, expires_at: token.expires_at };
}));
