/**
 * Supabase service client（無 cookie 依賴）
 * 專用於 Server Actions / unstable_cache 內部
 * 使用 anon key（公開資料表不需要 service role key）
 */
import { createClient } from '@supabase/supabase-js';
import type { createClient as createServerSideClient } from './server';
import type { Database } from '@/types/supabase';

let _client: ReturnType<typeof createClient<Database>> | null = null;

export function getServiceClient() {
  if (!_client) {
    _client = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        auth: { persistSession: false },
      }
    );
  }
  return _client;
}

// 無型別限制的 anon client，用於 unstable_cache 內查詢 ETF / 市場資料表
let _publicClient: ReturnType<typeof createClient> | null = null;

export function getPublicClient() {
  if (!_publicClient) {
    _publicClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false } }
    );
  }
  return _publicClient;
}

let _adminClient: ReturnType<typeof createClient<Database>> | null = null;

// bypass RLS，僅限 Server 端使用
export function getAdminClient() {
  if (!_adminClient) {
    _adminClient = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false } }
    );
  }
  return _adminClient;
}

/**
 * 與 `lib/supabase/server.ts` 的 createClient() 型別相同、但不讀 cookies 的 anon client。
 * 只給「公開讀取」（RLS `USING (true)`）的投資資料表用：頁面不碰 cookies 才能被 ISR 快取，
 * 不會每次請求都重新渲染（Vercel Fluid Active CPU 用量）。
 * 需要使用者身分（watch_list、bare_k_snapshots 等）或 `TO authenticated` 的表，仍要用 server client。
 */
export type AnonReadClient = Awaited<ReturnType<typeof createServerSideClient>>;

export function getAnonReadClient(): AnonReadClient {
  // 同一個 supabase-js SupabaseClient 實例，只是換成與 server client 一致的寬鬆 schema 型別
  return getPublicClient() as unknown as AnonReadClient;
}
