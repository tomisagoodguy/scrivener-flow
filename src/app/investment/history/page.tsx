export const revalidate = 3600;

import { unstable_cache } from 'next/cache';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { getPublicClient } from '@/lib/supabase/service';
import { ETF_REGISTRY, ETF_CODES } from '@/lib/investment/etfRegistry';
import { ArrowLeftIcon, HistoryIcon } from 'lucide-react';
import Link from 'next/link';
import { HistoryTabs } from '@/components/features/investment/HistoryTabs';
import { aggregateOverlapTrend, fetchOverlapRows } from '@/lib/investment/overlapTrend';
import { fetchWeightHistory } from '@/lib/investment/weightHistoryData';
import {
    LATEST_DATE_CONCURRENCY,
    loadHistoryPageData,
    mapWithConcurrency,
    retryOnStatementTimeout,
} from '@/lib/investment/historyPageData';

// ── 資料層 ────────────────────────────────────────────────────────────────────

const WINDOW_DAYS = 90;
/** 市場交易日基準股（台積電每個交易日都有收盤價） */
const TRADING_DAY_REFERENCE_STOCK = '2330';
const WEIGHT_COLUMNS = 'etf_code, stock_code, stock_name, data_date, weight, rank';

function windowStart(): string {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - WINDOW_DAYS);
    return cutoff.toISOString().slice(0, 10);
}

/** 每支 ETF 最新一天的持股（合計約千列）；90 天歷史改由頁籤按需載入。 */
const fetchLatestHoldings = unstable_cache(
    async (): Promise<WeightHistoryRow[]> => {
        const supabase = getPublicClient();
        // 限制並行並在逾時時重試：19 支同時查詢會在 DB 忙時互相拖慢，超過 anon 的 3 秒上限
        const latestDates = await mapWithConcurrency(ETF_CODES, LATEST_DATE_CONCURRENCY, etfCode =>
            retryOnStatementTimeout(async () => {
                const { data, error } = await supabase
                    .from('etf_holdings_snapshot')
                    .select('data_date')
                    .eq('etf_code', etfCode)
                    .order('data_date', { ascending: false })
                    .limit(1);
                if (error) throw new Error(`etf_holdings_snapshot: ${error.message}`);
                const latest = (data as { data_date: string }[] | null)?.[0];
                return { etfCode, date: latest?.data_date ?? null };
            }),
        );

        // 同一最新日的 ETF 合併成一次查詢（gte 最新日 = 只讀最新日）
        const etfsByDate = new Map<string, string[]>();
        for (const { etfCode, date } of latestDates) {
            if (!date) continue;
            etfsByDate.set(date, [...(etfsByDate.get(date) ?? []), etfCode]);
        }
        const groups = await Promise.all(
            [...etfsByDate].map(([date, etfCodes]) =>
                retryOnStatementTimeout(() =>
                    fetchWeightHistory<WeightHistoryRow>(supabase, { etfCodes, fromDate: date }, WEIGHT_COLUMNS),
                ),
            ),
        );
        return groups.flat();
    },
    ['weight-history-latest-v2'],
    { revalidate: 3600 },
);

/** 近 90 天市場交易日數（以基準股收盤價筆數計） */
const fetchTradingDayCount = unstable_cache(
    async (): Promise<number> =>
        retryOnStatementTimeout(async () => {
            const { count, error } = await getPublicClient()
                .from('stock_prices_daily')
                .select('data_date', { count: 'exact', head: true })
                .eq('stock_code', TRADING_DAY_REFERENCE_STOCK)
                .gte('data_date', windowStart());
            if (error) throw new Error(`stock_prices_daily: ${error.message}`);
            return count ?? 0;
        }),
    ['trading-day-count-v1'],
    { revalidate: 3600 },
);

/** 跨 ETF 共識比例趨勢：以 7 天視窗讀完 etf_stock_overlap 近 90 天後聚合（見 overlapTrend.ts） */
const fetchOverlapTrend = unstable_cache(
    async () =>
        aggregateOverlapTrend(
            await retryOnStatementTimeout(() => fetchOverlapRows(getPublicClient(), windowStart())),
        ),
    ['overlap-trend-v2'],
    { revalidate: 3600 },
);

// ── 頁面 ──────────────────────────────────────────────────────────────────────

export default async function InvestmentHistoryPage() {
    // build 時查詢失敗不擋部署：先以空資料產出，revalidate（1 小時）時補上；執行期失敗則沿用上一版頁面
    const { latestHoldings, overlapTrend, totalDates, unavailable } = await loadHistoryPageData(
        {
            latestHoldings: fetchLatestHoldings,
            overlapTrend: fetchOverlapTrend,
            totalDates: fetchTradingDayCount,
        },
        {
            isBuild: process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD,
            onFallback: error => console.warn('[investment/history] build 時資料載入失敗，先以空資料產出：', error),
        },
    );

    // 股票清單：依最新一日持有 ETF 家數降序，同數依代碼升冪
    const holders = new Map<string, { name: string; etfs: Set<string> }>();
    for (const row of latestHoldings) {
        const entry = holders.get(row.stock_code) ?? { name: row.stock_name, etfs: new Set<string>() };
        entry.etfs.add(row.etf_code);
        holders.set(row.stock_code, entry);
    }
    const stockList = Array.from(holders.entries())
        .sort((a, b) => b[1].etfs.size - a[1].etfs.size || a[0].localeCompare(b[0]))
        .map(([code, v]) => ({ code, name: v.name }));

    return (
        <div className="container mx-auto py-8 space-y-8">
            {/* Header */}
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                <div>
                    <div className="mb-2">
                        <Link
                            href="/investment"
                            className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-indigo-400 transition-colors"
                        >
                            <ArrowLeftIcon className="w-4 h-4" />
                            返回選股池
                        </Link>
                    </div>
                    <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-3">
                        <HistoryIcon className="w-8 h-8 text-indigo-500" />
                        ETF 持倉歷史統計
                    </h1>
                    <p className="text-slate-500 dark:text-slate-400 mt-1">
                        {ETF_REGISTRY.length} 支主動式 ETF · 近 90 天 · {totalDates} 個交易日
                    </p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                    {ETF_REGISTRY.map(etf => (
                        <span
                            key={etf.code}
                            className="text-xs px-2 py-1 rounded-full font-medium"
                            style={{ backgroundColor: etf.color + '20', color: etf.color, border: `1px solid ${etf.color}60` }}
                        >
                            {etf.shortCode}
                        </span>
                    ))}
                </div>
            </div>

            {unavailable && (
                <p className="text-sm rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                    持倉資料暫時無法載入，頁面會在一小時內自動更新。
                </p>
            )}

            <HistoryTabs
                latestHoldings={latestHoldings}
                overlapTrend={overlapTrend}
                stockList={stockList}
                etfRegistry={ETF_REGISTRY}
            />
        </div>
    );
}

export interface WeightHistoryRow {
    etf_code: string;
    stock_code: string;
    stock_name: string;
    data_date: string;
    weight: number;
    rank: number;
}
