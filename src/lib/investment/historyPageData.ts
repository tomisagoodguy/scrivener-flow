/**
 * /investment/history 資料載入的防護：逾時重試、限制並行、build 時降級。
 *
 * 背景：此頁在 `next build` 時預渲染，查詢走 anon client（statement_timeout = 3 秒）。
 * etf_holdings_snapshot 缺 (etf_code, data_date) 索引，DB 忙時單一查詢可達 1 秒以上，
 * 2026-12-26 production build 因一次逾時整個失敗（與當次改動無關）。
 *
 * 本檔只放純邏輯、不 import 執行期套件，方便單元測試。
 */

/** 逾時後重試前的等待毫秒數（長度 = 最多重試次數） */
export const RETRY_DELAYS_MS: readonly number[] = [1000, 3000];

/** 查各 ETF 最新日期時的最大並行數（原本 19 支同時送出，DB 忙時互相拖慢） */
export const LATEST_DATE_CONCURRENCY = 4;

/** Postgres statement timeout（57014）的錯誤訊息片段 */
export function isStatementTimeout(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('statement timeout');
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 執行 fn；遇到 statement timeout 依 delaysMs 等待後重試，其他錯誤立即拋出。
 * 重試次數用完仍逾時，拋出最後一次的錯誤。
 */
export async function retryOnStatementTimeout<T>(
    fn: () => Promise<T>,
    delaysMs: readonly number[] = RETRY_DELAYS_MS,
    sleep: (ms: number) => Promise<void> = defaultSleep,
): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await fn();
        } catch (error) {
            if (attempt >= delaysMs.length || !isStatementTimeout(error)) throw error;
            await sleep(delaysMs[attempt]);
        }
    }
}

/** 以最多 limit 個同時進行的 fn 處理 items，結果依原順序回傳；任一失敗即拋錯。 */
export async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T) => Promise<R>,
): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < items.length) {
            const index = next++;
            results[index] = await fn(items[index]);
        }
    };
    const workers = Math.min(Math.max(1, Math.floor(limit)), items.length);
    await Promise.all(Array.from({ length: workers }, worker));
    return results;
}

export interface HistoryPageLoaders<H, O> {
    latestHoldings: () => Promise<H[]>;
    overlapTrend: () => Promise<O[]>;
    totalDates: () => Promise<number>;
}

export interface HistoryPageData<H, O> {
    latestHoldings: H[];
    overlapTrend: O[];
    totalDates: number;
    /** true = build 時資料庫查詢失敗，頁面以空資料先產出，等下次 revalidate 補上 */
    unavailable: boolean;
}

/**
 * 載入頁面資料。
 *
 * - 執行期（ISR revalidate）失敗：照常拋錯，Next.js 會繼續提供上一版成功的頁面。
 * - build 時失敗：回傳空資料與 unavailable = true，不讓一次資料庫逾時擋下整個部署。
 */
export async function loadHistoryPageData<H, O>(
    loaders: HistoryPageLoaders<H, O>,
    options: { isBuild: boolean; onFallback?: (error: unknown) => void },
): Promise<HistoryPageData<H, O>> {
    try {
        const [latestHoldings, overlapTrend, totalDates] = await Promise.all([
            loaders.latestHoldings(),
            loaders.overlapTrend(),
            loaders.totalDates(),
        ]);
        return { latestHoldings, overlapTrend, totalDates, unavailable: false };
    } catch (error) {
        if (!options.isBuild) throw error;
        options.onFallback?.(error);
        return { latestHoldings: [], overlapTrend: [], totalDates: 0, unavailable: true };
    }
}
