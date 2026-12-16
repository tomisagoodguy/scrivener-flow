/**
 * 爬蟲 / AI 抓取程式的 User-Agent。
 * 2026-12-12 起 Meta 的 AI 爬蟲（meta-externalagent）用會跑 JS 的瀏覽器逐頁爬 /investment/stock/[code]，
 * 每頁觸發多支 /api/investment/* 請求、各自再打數十次 Supabase，吃光 Disk IO 額度。
 * 只套用在投資路徑：/api/line 的 LINE Webhook UA 也含 "Bot"，不能全站擋。
 */
const CRAWLER_UA_PATTERN =
    /bot\b|bot\/|crawler|spider|crawl|externalagent|externalfetcher|anthropic-ai|cohere-ai/i;

export function isCrawlerUserAgent(userAgent: string | null): boolean {
    return !!userAgent && CRAWLER_UA_PATTERN.test(userAgent);
}
