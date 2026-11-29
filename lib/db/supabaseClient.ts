import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Server-side only: uses the service role key to bypass RLS for writes.
// Returns null when env vars are unset so callers can skip DB writes and
// fall back to CSV-only output (e.g. local runs without Supabase configured).
export function createServiceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false },
  });
}
