import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// サーバー側専用。書き込みのため、RLS を通らない service_role 鍵を使う。
// 環境変数が未設定の場合は null を返し、呼び出し側は取り込みをせず CSV の出力だけで動けるようにする
// （Supabase を設定していないローカル環境など）。
export function createServiceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false },
  });
}
