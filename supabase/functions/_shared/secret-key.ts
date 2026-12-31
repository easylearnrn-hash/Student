/**
 * The key server functions use for full database access.
 * Supabase injects SUPABASE_SECRET_KEYS (JSON, keyed by name). The legacy service_role variables are only a
 * fallback and stop working once the legacy API keys are deactivated.
 */
export function supabaseSecretKey(): string {
  try {
    const key = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}').default;
    if (key) return key;
  } catch {
    console.error('SUPABASE_SECRET_KEYS is not valid JSON');
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('DB_SERVICE_ROLE_KEY') ?? '';
}
