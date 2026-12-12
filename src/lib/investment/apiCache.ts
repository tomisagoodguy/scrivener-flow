/**
 * 投資 API 的 CDN 快取標頭。資料每天更新一次、與使用者無關，
 * 讓 Vercel CDN 快取一小時（過期後一天內先回舊資料、背景更新），
 * 同一支股票的重複請求就不會再跑函式、再打 Supabase。
 * 回應不可帶 Set-Cookie，所以這些 route 一律用不讀 cookies 的 anon client。
 */
export const INVESTMENT_API_CACHE_CONTROL = 'public, s-maxage=3600, stale-while-revalidate=86400';

export const INVESTMENT_API_CACHE_HEADERS = { 'Cache-Control': INVESTMENT_API_CACHE_CONTROL } as const;
